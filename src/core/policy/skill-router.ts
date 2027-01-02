import type { CatalogSkill } from '../catalog'
import type { Harness } from '../events'
import { HARNESSES, harnessProfile, harnessTable } from '../harness/index'
import { isUserText } from './intents'
import { stripQuoted } from './text'

export interface CompiledSkill {
  id: string
  explicit: boolean
  userInvocable: boolean
  short: string
}
/** The skills a prompt can invoke by name. */
export interface SkillIndex { skills: CompiledSkill[] }

function shortOf(s: CatalogSkill): string {
  const src = (typeof s.short === 'string' && s.short.trim() !== '' ? s.short : s.description ?? '').replace(/\s+/g, ' ').trim()
  const cut = /^(.{20,}?)(?:\. |: |; )/.exec(src)?.[1] ?? src
  return cut.length > 80 ? `${cut.slice(0, 79).replace(/[\s,;:]+\S*$/, '')}...` : cut.replace(/[.:;]+$/, '')
}

/**
 * A skill loads from an exact invocation only (a slash, `$` or `@` command): no phrase of a prompt loads or suggests
 * one. The agent picks skills from their descriptions.
 */
export function indexSkills(skills: readonly CatalogSkill[]): SkillIndex {
  const list = [...(Array.isArray(skills) ? skills : [])].filter(s => s && typeof s.id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(s.id))
  list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const seen = new Set<string>()
  const out: SkillIndex = { skills: [] }
  for (const s of list) {
    if (seen.has(s.id)) continue
    seen.add(s.id)
    const explicit = s.invocation === 'explicit'
    out.skills.push({ id: s.id, explicit, userInvocable: s.userInvocable !== false, short: shortOf(s) })
  }
  return out
}

export interface PromptRoute {
  invoked: string[]
  load: string[]
  candidates: string[]
}

export interface RouteOptions {
  harness: Harness
  loaded: readonly string[]
}

export const ROUTE_CAPS = { load: 1, candidates: 2 } as const

const MAX_TEXT = 12_000

function emptyRoute(): PromptRoute {
  return { invoked: [], load: [], candidates: [] }
}

// `/<id>`, or `/<namespace>:<id>` with a namespace some harness uses (`buracle`, `skill`).
const SLASH_NAMESPACES = [...new Set(HARNESSES.flatMap(h => harnessProfile(h).skills.invoke.namespace ?? []))]
const SLASH_LEAD = new RegExp(`^/(?:(${SLASH_NAMESPACES.join('|')}):)?([a-z0-9][a-z0-9-]*)(?=\\s|$)`)

function explicitSyntax(text: string, ids: ReadonlySet<string>, invocable: ReadonlySet<string>, h: Harness): { invoked: string[], asked: string[] } {
  const invoked: string[] = []
  const asked: string[] = []
  const add = (id: string | undefined, native: boolean): void => {
    if (id === undefined || !ids.has(id)) return
    const list = native ? invoked : asked
    if (!list.includes(id) && !invoked.includes(id)) list.push(id)
  }
  const how = harnessProfile(h).skills.invoke
  const trimmed = text.trim()
  for (const m of trimmed.matchAll(/<command-name>\s*\/?(buracle:)?([a-z0-9-]+)\s*<\/command-name>/g)) {
    if (m[1] !== undefined || invocable.has(m[2] ?? '')) add(m[2], how.commandTag)
  }
  const lead = SLASH_LEAD.exec(trimmed)
  if (lead && (lead[1] !== undefined || invocable.has(lead[2] ?? ''))) {
    const ns = lead[1]
    add(lead[2], ns !== undefined ? how.namespace === ns : how.slash)
  }
  const lead$ = /^\$([a-z0-9][a-z0-9-]*)(?=\s|$)/.exec(trimmed)
  if (lead$) add(lead$[1], how.dollar)
  if (how.dollar) for (const m of trimmed.matchAll(/(?:^|\s)\$([a-z0-9][a-z0-9-]*)(?![\w-])/g)) add(m[1], true)
  if (how.at) for (const m of trimmed.matchAll(/(?:^|\s)@([a-z0-9][a-z0-9-]*)(?![\w./-])/g)) add(m[1], true)
  return { invoked, asked }
}

export function routePrompt(text: string, t: SkillIndex, o: RouteOptions): PromptRoute {
  const route = emptyRoute()
  if (typeof text !== 'string' || t === undefined || t === null) return route
  const raw = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 2_000)}\n${text.slice(-2_000)}` : text
  const skills = Array.isArray(t.skills) ? t.skills : []
  const byId = new Map(skills.map(s => [s.id, s]))
  const syntax = explicitSyntax(stripQuoted(raw), new Set(byId.keys()), new Set(skills.filter(s => s.userInvocable).map(s => s.id)), o.harness)
  route.invoked = syntax.invoked
  if (!isUserText(raw)) return route
  const loaded = new Set(Array.isArray(o.loaded) ? o.loaded : [])

  // Only an exact invocation the harness did not run itself (syntax.asked) loads a skill.
  const candidates: string[] = []
  for (const id of syntax.asked) {
    const s = byId.get(id)
    if (loaded.has(id) && s?.explicit !== true) continue
    if (route.load.length < ROUTE_CAPS.load) route.load.push(id)
    else if (s !== undefined && !s.explicit) candidates.push(id)
  }
  const workflow = [...route.invoked, ...route.load].some(id => byId.get(id)?.explicit === true)
  if (!workflow) route.candidates = candidates.slice(0, ROUTE_CAPS.candidates)

  return route
}

export const ROUTE_TEXT_MAX_BYTES = 600
export const PROMPT_CONTEXT_MAX_CHARS = 1_500
export const ROUTE_HEADER = 'Buracle Stack: the skills this prompt asks for:'

export interface RouteTextOptions {
  index?: SkillIndex
  skillFile?: (id: string) => string | undefined
  attached?: readonly string[]
}

export function utf8Bytes(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++ }
    else n += 3
  }
  return n
}

function loadHow(h: Harness, id: string, explicit: boolean, file: string | undefined): string {
  return harnessProfile(h).skills.load(id, explicit, file)
}

const CANDIDATE_HOW: Record<Harness, string> = harnessTable(p => p.skills.candidateHow)

export function routeText(r: PromptRoute, h: Harness, opts: RouteTextOptions = {}): string | undefined {
  if (r === undefined || r === null) return undefined
  const skill = (id: string): CompiledSkill | undefined => opts.index?.skills.find(s => s.id === id)
  const lines: Array<{ text: string, must: boolean }> = []
  for (const id of (r.load ?? []).slice(0, ROUTE_CAPS.load)) {
    const s = skill(id)
    const file = opts.skillFile?.(id)
    const explicit = s?.explicit ?? file !== undefined
    const asked = `- The user asked for the ${id} ${explicit ? 'workflow' : 'skill'}`
    lines.push({ must: true, text: opts.attached?.includes(id) === true
      ? `${asked}: its skill is attached to this message; follow it, and treat the rest of the prompt as its input.`
      : `${asked}: load it before any other step and follow it (${loadHow(h, id, explicit, file)}); the rest of the prompt is its input.` })
  }
  const cands = (r.candidates ?? []).slice(0, ROUTE_CAPS.candidates)
  if (cands.length > 0) {
    const list = cands.map(id => {
      const short = skill(id)?.short
      return short !== undefined && short !== '' ? `${id} (${short})` : id
    }).join(', ')
    lines.push({ must: false, text: `- The user also named ${list}: load each one this task needs (${CANDIDATE_HOW[h]}).` })
  }
  if (lines.length === 0) return undefined
  const out: string[] = [ROUTE_HEADER]
  let size = utf8Bytes(ROUTE_HEADER)
  for (const l of lines) {
    const add = 1 + utf8Bytes(l.text)
    if (!l.must && size + add > ROUTE_TEXT_MAX_BYTES) continue
    out.push(l.text)
    size += add
  }
  return out.length > 1 ? out.join('\n') : undefined
}

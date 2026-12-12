import type { CatalogSkill } from '../catalog'
import type { Harness, ToolCall } from '../events'
import { HARNESSES, harnessProfile, harnessTable } from '../harness/index'
import { isUserText } from './intents'
import { matchPathRules, projectRelative, type PathRuleIndex } from './path-rules'
import type { RoutingCategory, RoutingPolicy } from './routing'
import { parseRouteRef } from './routing'
import { fold, stripQuoted } from './text'
import { protectGlobToRegExp } from './write-guard'

export interface Triggers {
  ask?: string[]
  topic?: string[]
  not?: string[]
  deps?: string[]
  /** Domain skills: globs of the project files that are this skill's work. */
  paths?: string[]
  /** Domain skills: globs that veto `paths` for a file (a test file is testing work first). */
  skipPaths?: string[]
  /** Domain skills: packages whose import in an edit's new text is this skill's work. */
  imports?: string[]
}

export interface SkillTriggerTable { skills: Record<string, Triggers>; categories: Record<string, Triggers>; domains: Record<string, Triggers> }

const TRIGGER_FIELDS = ['ask', 'topic', 'not', 'deps'] as const
type TriggerField = typeof TRIGGER_FIELDS[number]
const LANG = /^[a-z]{2}$/
const DOMAIN_FIELDS = ['topic', 'not', 'paths', 'skip_paths', 'imports'] as const
// `name`, `name*`, `@scope/name`, `@scope/name*` or `@scope/*`.
const IMPORT_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*\*?$|^@[a-z0-9][a-z0-9._-]*\/\*$/

function isObj(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === 'object' && !Array.isArray(x)
}

function phraseList(x: unknown, at: string, errors: string[]): string[] {
  const out: string[] = []
  const take = (list: unknown, where: string): void => {
    if (!Array.isArray(list)) { errors.push(`${where}: expected a list of phrases`); return }
    list.forEach((p, i) => {
      if (typeof p !== 'string' || p.trim() === '') { errors.push(`${where}[${i}]: expected a non-empty string`); return }
      const problem = phraseProblem(p)
      if (problem !== undefined) errors.push(`${where}[${i}]: ${problem}`)
      else out.push(p.trim())
    })
  }
  if (isObj(x)) {
    for (const [lang, list] of Object.entries(x)) {
      if (!LANG.test(lang)) errors.push(`${at}.${lang}: expected a two-letter language code`)
      else take(list, `${at}.${lang}`)
    }
  } else take(x, at)
  return out
}

function phraseProblem(p: string): string | undefined {
  const t = p.trim()
  if (t.startsWith('re:')) {
    try { new RegExp(t.slice(3).trim()) } catch { return `invalid regular expression ${JSON.stringify(t)}` }
    return t.slice(3).trim() === '' ? 'empty regular expression' : undefined
  }
  if (/[A-Z]/.test(t)) return `write phrases in lower case (${JSON.stringify(t)})`
  if (/\*(?=[^\s,;:!?])/.test(t)) return `* may only end a word (${JSON.stringify(t)})`
  return undefined
}

function triggersOf(x: unknown, at: string, errors: string[], allowed: readonly TriggerField[]): Triggers {
  const out: Triggers = {}
  if (!isObj(x)) { errors.push(`${at}: expected a mapping of ${allowed.join(', ')}`); return out }
  for (const k of Object.keys(x)) if (!(allowed as readonly string[]).includes(k)) errors.push(`${at}.${k}: unknown key`)
  for (const k of allowed) {
    if (x[k] === undefined) continue
    const list = phraseList(x[k], `${at}.${k}`, errors)
    if (list.length > 0) out[k] = list
  }
  return out
}

function plainList(x: unknown, at: string, errors: string[], ok: (s: string) => string | undefined): string[] {
  if (!Array.isArray(x)) { errors.push(`${at}: expected a list`); return [] }
  const out: string[] = []
  x.forEach((v, i) => {
    const s = typeof v === 'string' ? v.trim() : ''
    const problem = s === '' ? 'expected a non-empty string' : ok(s)
    if (problem !== undefined) errors.push(`${at}[${i}]: ${problem}`)
    else if (!out.includes(s)) out.push(s)
  })
  return out
}

const globProblem = (g: string): string | undefined => (protectGlobToRegExp(g) === null ? `invalid glob ${JSON.stringify(g)}` : g.startsWith('/') || g.startsWith('~') ? `write a project-relative glob (${JSON.stringify(g)})` : undefined)
const importProblem = (p: string): string | undefined => (IMPORT_NAME.test(p) ? undefined : `expected a package name, optionally ending in * (${JSON.stringify(p)})`)

function domainOf(x: unknown, at: string, errors: string[]): Triggers {
  const out: Triggers = {}
  if (!isObj(x)) { errors.push(`${at}: expected a mapping of ${DOMAIN_FIELDS.join(', ')}`); return out }
  for (const k of Object.keys(x)) if (!(DOMAIN_FIELDS as readonly string[]).includes(k)) errors.push(`${at}.${k}: unknown key`)
  for (const k of ['topic', 'not'] as const) {
    if (x[k] === undefined) continue
    const list = phraseList(x[k], `${at}.${k}`, errors)
    if (list.length > 0) out[k] = list
  }
  const paths = x['paths'] !== undefined ? plainList(x['paths'], `${at}.paths`, errors, globProblem) : []
  if (paths.length > 0) out.paths = paths
  const skip = x['skip_paths'] !== undefined ? plainList(x['skip_paths'], `${at}.skip_paths`, errors, globProblem) : []
  if (skip.length > 0) out.skipPaths = skip
  const imports = x['imports'] !== undefined ? plainList(x['imports'], `${at}.imports`, errors, importProblem) : []
  if (imports.length > 0) out.imports = imports
  if (out.topic === undefined && out.paths === undefined && out.imports === undefined) errors.push(`${at}: needs topic, paths or imports`)
  return out
}

export function parseSkillTriggers(x: unknown): { table: SkillTriggerTable, errors: string[] } {
  const errors: string[] = []
  const table: SkillTriggerTable = { skills: {}, categories: {}, domains: {} }
  if (!isObj(x)) return { table, errors: ['(root): expected a mapping with version, categories and domains'] }
  for (const k of Object.keys(x)) if (!['version', 'skills', 'categories', 'domains'].includes(k)) errors.push(`(root).${k}: unknown key`)
  if (x['version'] !== 1) errors.push('version: expected 1')
  for (const [section, allowed] of [['skills', ['ask', 'topic', 'not']], ['categories', ['topic', 'not', 'deps']]] as const) {
    const raw = x[section]
    if (raw === undefined) continue
    if (!isObj(raw)) { errors.push(`${section}: expected a mapping of id -> triggers`); continue }
    for (const [id, t] of Object.entries(raw)) {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) { errors.push(`${section}.${id}: expected a kebab-case id`); continue }
      table[section][id] = triggersOf(t, `${section}.${id}`, errors, allowed)
    }
  }
  const domains = x['domains']
  if (domains !== undefined) {
    if (!isObj(domains)) errors.push('domains: expected a mapping of skill id -> triggers')
    else {
      for (const [id, t] of Object.entries(domains)) {
        if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) { errors.push(`domains.${id}: expected a kebab-case id`); continue }
        table.domains[id] = domainOf(t, `domains.${id}`, errors)
      }
    }
  }
  return { table, errors }
}

export function validateSkillTriggers(x: unknown, known: { skills?: ReadonlyArray<{ id: string, invocation?: string, userInvocable?: boolean }>, categories?: readonly string[] } = {}): string[] {
  const { table, errors } = parseSkillTriggers(x)
  // Skill phrases are read by nothing since PRD follow-up 2026-11-06: say so instead of ignoring them.
  for (const id of Object.keys(table.skills)) errors.push(`skills.${id}: skill phrase triggers were removed; a skill loads from an exact invocation only`)
  const skills = known.skills
  if (skills !== undefined) {
    const byId = new Map(skills.map(s => [s.id, s]))
    for (const id of Object.keys(table.skills)) {
      const s = byId.get(id)
      if (s === undefined) errors.push(`skills.${id}: no canonical skill has this id`)
      else if (s.invocation === 'explicit' && table.skills[id]?.topic !== undefined) errors.push(`skills.${id}.topic: ${id} is explicit-only, so topics never load it (use ask)`)
    }
    for (const id of Object.keys(table.domains)) {
      const s = byId.get(id)
      if (s === undefined) errors.push(`domains.${id}: no canonical skill has this id`)
      else if (s.invocation === 'explicit') errors.push(`domains.${id}: ${id} is explicit-only, so it is never named as a domain skill`)
    }
  }
  if (known.categories !== undefined) {
    for (const id of Object.keys(table.categories)) if (!known.categories.includes(id)) errors.push(`categories.${id}: no routing category has this id`)
  }
  return errors
}

const B0 = "(?<![a-z0-9_'-])"
const B1 = "(?![a-z0-9_'-])"
const SEP = '[\\s,;:!?]+'
const TR_SUFFIX = "(?:'(?:y?[iu]|n[iu]|s[iu]|s?[iu]n[iu]|l[ae]r[iu](?:n[iu])?))?"

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
}

function phraseSource(phrase: string): string | undefined {
  const t = phrase.trim()
  if (t.startsWith('re:')) {
    const src = t.slice(3).trim()
    if (src === '') return undefined
    try { new RegExp(src) } catch { return undefined }
    return `(?:${src})`
  }
  const words = fold(t).split(/[\s,;:!?]+/).filter(w => w !== '')
  if (words.length === 0) return undefined
  const parts = words.map(w => {
    const stem = w.endsWith('*')
    const body = escapeRe(stem ? w.slice(0, -1) : w)
    return stem ? `${body}[a-z0-9_']*` : `${body}${TR_SUFFIX}`
  })
  return `${B0}${parts.join(SEP)}${B1}`
}

function compileList(phrases: readonly string[] | undefined): RegExp | undefined {
  if (phrases === undefined || phrases.length === 0) return undefined
  const sources = [...new Set(phrases.map(phraseSource).filter((s): s is string => s !== undefined))]
  if (sources.length === 0) return undefined
  sources.sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0))
  try { return new RegExp(sources.join('|')) } catch { return undefined }
}

/** How a domain skill is recognized: prompt topics, the project files of its work, and packages its code imports. */
export interface CompiledDomain {
  topic?: RegExp
  not?: RegExp
  paths?: PathRuleIndex
  skip?: PathRuleIndex
  imports?: RegExp
}

export interface CompiledSkill {
  id: string
  explicit: boolean
  userInvocable: boolean
  short: string
  ask?: RegExp
  topic?: RegExp
  not?: RegExp
  domain?: CompiledDomain
}
export interface CompiledCategory {
  id: string
  servers: string[]
  topic?: RegExp
  not?: RegExp
  deps?: RegExp
}
export interface CompiledTriggers { skills: CompiledSkill[]; categories: CompiledCategory[] }

function shortOf(s: CatalogSkill): string {
  const src = (typeof s.short === 'string' && s.short.trim() !== '' ? s.short : s.description ?? '').replace(/\s+/g, ' ').trim()
  const cut = /^(.{20,}?)(?:\. |: |; )/.exec(src)?.[1] ?? src
  return cut.length > 80 ? `${cut.slice(0, 79).replace(/[\s,;:]+\S*$/, '')}...` : cut.replace(/[.:;]+$/, '')
}

function preferServers(cat: RoutingCategory): string[] {
  const out: string[] = []
  for (const raw of Array.isArray(cat.prefer) ? cat.prefer : []) {
    const ref = parseRouteRef(raw)
    if (ref?.kind === 'mcp' && !out.includes(ref.server)) out.push(ref.server)
  }
  return out
}

function importsSource(names: readonly string[] | undefined): RegExp | undefined {
  if (names === undefined || names.length === 0) return undefined
  const alts = [...new Set(names)].map(n => (n.endsWith('*') ? `${escapeRe(n.slice(0, -1))}[\\w./-]*` : escapeRe(n)))
  const pkg = `(?:${alts.join('|')})`
  // An ES import or re-export, a require() or dynamic import(), and a Python import or from-import of the package or a submodule.
  const js = `\\bfrom\\s*['"]${pkg}(?:/[^'"]*)?['"]|\\b(?:require|import)\\s*\\(\\s*['"]${pkg}(?:/[^'"]*)?['"]|^\\s*import\\s+['"]${pkg}(?:/[^'"]*)?['"]`
  const py = `^\\s*(?:from\\s+${pkg}(?:\\.[\\w.]+)?\\s+import\\b|import\\s+${pkg}(?:\\.[\\w.]+)?\\b)`
  try { return new RegExp(`${js}|${py}`, 'm') } catch { return undefined }
}

/** A domain skill's compiled triggers; undefined for a skill that has none or that only the user starts. */
export function compileDomain(s: Pick<CatalogSkill, 'triggers' | 'invocation'>): CompiledDomain | undefined {
  const t = s.triggers
  if (t === undefined || s.invocation === 'explicit') return undefined
  const d: CompiledDomain = {}
  const topic = compileList(t.topic)
  if (topic) d.topic = topic
  const not = compileList(t.not)
  if (not) d.not = not
  if (Array.isArray(t.paths) && t.paths.length > 0) d.paths = { id: 'paths', globs: t.paths }
  if (Array.isArray(t.skipPaths) && t.skipPaths.length > 0) d.skip = { id: 'skip', globs: t.skipPaths }
  const imports = importsSource(t.imports)
  if (imports) d.imports = imports
  return d.topic !== undefined || d.paths !== undefined || d.imports !== undefined ? d : undefined
}

export function compileTriggers(skills: readonly CatalogSkill[], policy: RoutingPolicy): CompiledTriggers {
  const list = [...(Array.isArray(skills) ? skills : [])].filter(s => s && typeof s.id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(s.id))
  list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const seen = new Set<string>()
  const out: CompiledTriggers = { skills: [], categories: [] }
  for (const s of list) {
    if (seen.has(s.id)) continue
    seen.add(s.id)
    const explicit = s.invocation === 'explicit'
    // A skill loads from an exact invocation only (a slash, `$` or `@` command): phrases in the
    // prompt no longer load or suggest a skill (PRD follow-up 2026-11-06), so no ask, topic or not
    // pattern is compiled. The agent picks skills from their descriptions under its rules. A domain
    // skill is the one exception, and only names itself: a few high-precision topics, the project
    // files of its work and the packages its code imports (`domains:` in skill-triggers.yaml).
    const entry: CompiledSkill = { id: s.id, explicit, userInvocable: s.userInvocable !== false, short: shortOf(s) }
    const domain = compileDomain(s)
    if (domain !== undefined) entry.domain = domain
    out.skills.push(entry)
  }
  for (const cat of Array.isArray(policy?.categories) ? policy.categories : []) {
    const t = cat.triggers
    if (t === undefined) continue
    const entry: CompiledCategory = { id: cat.id, servers: preferServers(cat) }
    const topic = compileList(t.topic)
    if (topic) entry.topic = topic
    const not = compileList(t.not)
    if (not) entry.not = not
    const deps = compileList(t.deps)
    if (deps) entry.deps = deps
    if (entry.topic !== undefined || entry.deps !== undefined) out.categories.push(entry)
  }
  return out
}

export interface PromptRoute {
  invoked: string[]
  load: string[]
  candidates: string[]
  categories: string[]
  libs?: string[]
  /** Domain skills the prompt calls for, named once per session (H22). */
  domain?: string[]
}

/** The session's state for naming domain skills: the ones it was already told about. */
export interface DomainState { named: readonly string[] }

export interface RouteOptions {
  harness: Harness
  loaded: readonly string[]
  available: readonly string[]
  deps?: readonly string[]
  /** Name domain skills; absent when `skills.autoload` is off or the caller does not track them. */
  domain?: DomainState
}

export const ROUTE_CAPS = { load: 1, candidates: 2, categories: 2, domain: 2 } as const

const DOMAIN_KEY = 'skill:'

/** The usage ledger's `shown` key that records a domain skill named in this session. */
export function domainKey(id: string): string {
  return `${DOMAIN_KEY}${id}`
}

/** The session's domain-skill state from its usage ledger, or undefined when `skills.autoload` is off. */
export function domainState(ledger: { shown?: Readonly<Record<string, unknown>> } | undefined, autoload: boolean | undefined): DomainState | undefined {
  if (autoload === false) return undefined
  const shown = ledger?.shown !== null && typeof ledger?.shown === 'object' ? ledger.shown : {}
  return { named: Object.keys(shown).filter(k => k.startsWith(DOMAIN_KEY)).map(k => k.slice(DOMAIN_KEY.length)) }
}

/** The domain skills a prompt's routing note named, when that note is among the parts handed to the model. */
export function deliveredDomain(route: Pick<PromptRoute, 'domain'> | undefined, note: string | undefined, delivered: readonly string[]): string[] {
  const ids = Array.isArray(route?.domain) ? route.domain : []
  if (ids.length === 0 || note === undefined || note.trim() === '') return []
  return delivered.some(p => p.includes(note.trim())) ? [...ids] : []
}

/** The domain skills of several routes delivered together, in order, within the cap. */
export function mergeDomain(routes: ReadonlyArray<Pick<PromptRoute, 'domain'>>): string[] | undefined {
  const ids = [...new Set(routes.flatMap(r => (Array.isArray(r.domain) ? r.domain : [])))].slice(0, ROUTE_CAPS.domain)
  return ids.length > 0 ? ids : undefined
}

const PATH_TOKEN = /(?:^|[\s`'"(<[])((?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]{1,12}|[\w@.-]+(?:\/[\w@.-]+)+\/?)(?=$|[\s`'")>\],;:!?]|\.(?:\s|$))/g

/** Project-path-like words of a prompt (not URLs, not fenced code), for the domain path globs. */
export function promptPaths(text: string): string[] {
  const out: string[] = []
  const body = text.replace(/(^|\n)\s*(```|~~~)[\s\S]*?(\n\s*\2|$)/g, '$1 ')
  for (const m of body.matchAll(PATH_TOKEN)) {
    const p = (m[1] ?? '').replace(/\/+$/, '')
    if (p === '' || p.length > 200 || /^\d+(?:\.\d+)+$/.test(p) || body.slice(Math.max(0, (m.index ?? 0) - 8), (m.index ?? 0) + 1).includes('://')) continue
    if (!out.includes(p)) out.push(p)
    if (out.length >= 20) break
  }
  return out
}

function skipped(d: CompiledDomain, rel: string): boolean {
  return d.skip !== undefined && matchPathRules(rel, [d.skip]).length > 0
}

function fileMatches(d: CompiledDomain, rel: string): boolean {
  return d.paths !== undefined && matchPathRules(rel, [d.paths]).length > 0 && !skipped(d, rel)
}

/** Domain skills whose prompt topics or project paths the prompt names, earliest first. */
function promptDomains(f: string, raw: string, skills: readonly CompiledSkill[], skip: ReadonlySet<string>): string[] {
  const hits: Array<{ id: string, at: number }> = []
  const paths = promptPaths(raw)
  for (const s of skills) {
    const d = s.domain
    if (d === undefined || skip.has(s.id)) continue
    if (d.not?.test(f) === true) continue
    let at = d.topic?.exec(f)?.index ?? -1
    if (at < 0 && d.paths !== undefined) {
      const p = paths.find(x => fileMatches(d, x))
      if (p !== undefined) at = Math.max(0, fold(raw).indexOf(fold(p)))
    }
    if (at >= 0) hits.push({ id: s.id, at })
  }
  hits.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
  return hits.slice(0, ROUTE_CAPS.domain).map(h => h.id)
}

/** The parts of a tool call the domain file signal reads. */
export interface DomainCallOptions {
  /** The project root and the call's folder, to make paths project-relative. */
  base: { root?: string, cwd?: string, caseInsensitive?: boolean }
  loaded: readonly string[]
  state: DomainState
  /** The files read so far in this turn, this call's included. */
  reads: readonly string[]
}

// The keys of the hosts' write and edit tools whose value is the new text itself, the lists of several such edits, and
// the keys that hold a patch; the same keys `src/adapters/shared/write-content.ts` reads.
const NEW_TEXT_KEYS = ['content', 'new_string', 'newString', 'new_str', 'new_text', 'newText', 'CodeContent', 'ReplacementContent']
const EDIT_LIST_KEYS = ['edits', 'ReplacementChunks']
const PATCH_KEYS = ['patchText', 'patch', 'input', 'diff']
const PATCH_LOOK = /\*\*\* (?:Begin Patch|Add File:|Update File:|Delete File:)/
const NEW_TEXT_MAX = 20_000

/** The lines a patch adds: its `+` lines, without the `+++` header; removed and context lines are not new text. */
function addedLines(patch: string): string[] {
  return patch.split('\n').filter(l => l.startsWith('+') && !l.startsWith('+++')).map(l => l.slice(1))
}

/** The text an edit, write or patch call adds to its files. */
function newText(call: Pick<ToolCall, 'input' | 'command'>): string {
  const input = isObj(call.input) ? call.input : {}
  const parts: string[] = []
  for (const k of NEW_TEXT_KEYS) { const v = input[k]; if (typeof v === 'string') parts.push(v) }
  for (const key of EDIT_LIST_KEYS) {
    const edits = input[key]
    if (Array.isArray(edits)) for (const e of edits.slice(0, 20)) if (isObj(e)) for (const k of NEW_TEXT_KEYS) { const v = e[k]; if (typeof v === 'string') parts.push(v) }
  }
  const patches: string[] = []
  for (const c of [call.command, input['command']]) {
    if (typeof c === 'string' && PATCH_LOOK.test(c)) patches.push(c)
    if (Array.isArray(c)) for (const part of c) if (typeof part === 'string' && PATCH_LOOK.test(part)) patches.push(part)
  }
  for (const k of PATCH_KEYS) { const v = input[k]; if (typeof v === 'string') patches.push(v) }
  for (const p of patches) parts.push(addedLines(p).join('\n'))
  return parts.join('\n').slice(0, NEW_TEXT_MAX)
}

/**
 * The domain skills one tool call points at: an edit of a file of the skill's work, an edit whose new text imports
 * one of its packages, or a second file of its work read in the same turn. Skills the session loaded or was already
 * told about are left out; at most `ROUTE_CAPS.domain`.
 */
export function domainsForCall(call: Pick<ToolCall, 'kind' | 'paths' | 'input' | 'command'>, t: Pick<CompiledTriggers, 'skills'> | undefined, o: DomainCallOptions): Array<{ id: string, file?: string }> {
  const skills = Array.isArray(t?.skills) ? t.skills : []
  const edit = call.kind === 'edit' || call.kind === 'write' || call.kind === 'patch'
  if (skills.length === 0 || (!edit && call.kind !== 'read')) return []
  const skip = new Set([...(o.loaded ?? []), ...(o.state?.named ?? [])])
  const rel = (p: string): string => projectRelative(p, o.base)
  const files = (Array.isArray(call.paths) ? call.paths : []).filter((p): p is string => typeof p === 'string' && p.trim() !== '').map(rel)
  const reads = edit ? [] : [...new Set((Array.isArray(o.reads) ? o.reads : []).filter((p): p is string => typeof p === 'string').map(rel))]
  let added: string | undefined
  const out: Array<{ id: string, file?: string }> = []
  for (const s of skills) {
    const d = s.domain
    if (d === undefined || skip.has(s.id)) continue
    let hit: { id: string, file?: string } | undefined
    const file = files.find(f => fileMatches(d, f))
    if (file !== undefined && (edit || reads.filter(r => fileMatches(d, r)).length >= 2)) hit = { id: s.id, file }
    // An import counts only in a file the skill's skip globs leave in: a test that imports a web framework is testing work.
    const kept = files.filter(f => !skipped(d, f))
    if (hit === undefined && edit && d.imports !== undefined && (files.length === 0 || kept.length > 0)) {
      added ??= newText(call)
      if (added !== '' && d.imports.test(added)) hit = kept[0] !== undefined ? { id: s.id, file: kept[0] } : { id: s.id }
    }
    if (hit !== undefined) out.push(hit)
    if (out.length >= ROUTE_CAPS.domain) break
  }
  return out
}

/** The note that names the domain skills of a tool call, in the harness's own skill syntax. */
export function domainCallText(hits: ReadonlyArray<{ id: string, file?: string }>, h: Harness, skillFile?: (id: string) => string | undefined): string | undefined {
  if (hits.length === 0) return undefined
  const how = hits.map(x => `${x.id} (${loadHow(h, x.id, false, skillFile?.(x.id))})`).join(' and ')
  const file = hits.find(x => x.file !== undefined)?.file
  return `Buracle Stack: ${file !== undefined ? `\`${file.replace(/`/g, "'")}\` is` : 'this edit is'} ${hits.length > 1 ? 'work of two domain skills' : 'domain-skill work'}: load ${how} before you go on, and apply ${hits.length > 1 ? 'them' : 'it'} to the change.`
}
const MAX_TEXT = 12_000

const WORD_DEPS = new Set(['next', 'debug', 'path', 'events', 'util', 'utils', 'test', 'core', 'types', 'common', 'shared', 'open', 'request', 'config', 'app', 'api', 'server', 'client', 'lib', 'main', 'index'])
const ORDINARY_PARTS = new Set([
  ...WORD_DEPS, 'errors', 'sync', 'net', 'text', 'time', 'log', 'sys', 'exp', 'tools', 'term', 'mod', 'image', 'http', 'json', 'sql',
  'mock', 'assert', 'require', 'context', 'crypto', 'framework', 'console', 'kit', 'cli', 'sdk', 'go', 'node',
])

function emptyRoute(): PromptRoute {
  return { invoked: [], load: [], candidates: [], categories: [] }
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

function depVariants(name: string): string[] {
  const n = fold(name)
  if (n.length < 2) return []
  const out = new Set<string>()
  const whole = (v: string): void => {
    if (v.length < 2) return
    if (WORD_DEPS.has(v)) { out.add(`${v}.js`); out.add(`${v}js`) }
    else if (v.length >= 3 || /[^a-z]/.test(v)) out.add(v)
  }
  const part = (v: string): void => { if (v.length >= 3 && !ORDINARY_PARTS.has(v)) out.add(v) }
  whole(n)
  const scoped = /^@([^/]+)\/(.+)$/.exec(n)
  if (scoped !== null) {
    if (scoped[1] === 'types') return [...out]
    whole(scoped[2] ?? '')
    part(scoped[1] ?? '')
  } else if (n.includes('/')) {
    const segs = n.split('/').filter(s => s !== '')
    const host = segs[0]?.includes('.') === true
    let rest = host ? segs.slice(1) : segs
    while (rest.length > 1 && /^v\d+$/.test(rest[rest.length - 1] ?? '')) rest = rest.slice(0, -1)
    const last = (rest[rest.length - 1] ?? '').replace(/\.v\d+$/, '')
    part(last)
    part(last.replace(/^go-|-go$/g, ''))
    if (!host && rest.length === 2) part(rest[0] ?? '')
  }
  for (const v of [...out]) {
    if (v.includes('-') && !v.includes('/') && v.split('-').every(p => p.length >= 3)) out.add(v.replace(/-/g, ' '))
    const bare = /^([a-z][a-z0-9-]{4,}?)(?:css|[.-]?js)$/.exec(v)?.[1]
    if (bare !== undefined) part(bare)
  }
  return [...out]
}

function namedDeps(f: string, deps: readonly string[] | undefined): { names: string[], at: number } {
  if (deps === undefined || deps.length === 0) return { names: [], at: -1 }
  const hits: Array<{ name: string, at: number, len: number, own: boolean }> = []
  for (const d of new Set(deps)) {
    if (typeof d !== 'string') continue
    for (const v of depVariants(d)) {
      if (!f.includes(v)) continue
      const m = new RegExp(`(?<![a-z0-9_'@/.-])${escapeRe(v)}(?:\\.js)?(?=$|'[a-z]{0,6}(?![a-z0-9])|[^a-z0-9_'.-]|\\.(?![a-z0-9]))`).exec(f)
      if (m) { hits.push({ name: d, at: m.index, len: m[0].length, own: v === fold(d) }); break }
    }
  }
  hits.sort((a, b) => a.at - b.at || b.len - a.len || Number(b.own) - Number(a.own) || (a.name < b.name ? -1 : 1))
  const names = hits.filter((h, i) => i === 0 || hits[i - 1]?.at !== h.at).slice(0, 3).map(x => x.name)
  return { names, at: hits[0]?.at ?? -1 }
}

export function routePrompt(text: string, t: CompiledTriggers, o: RouteOptions): PromptRoute {
  const route = emptyRoute()
  if (typeof text !== 'string' || t === undefined || t === null) return route
  const raw = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 2_000)}\n${text.slice(-2_000)}` : text
  const skills = Array.isArray(t.skills) ? t.skills : []
  const byId = new Map(skills.map(s => [s.id, s]))
  const syntax = explicitSyntax(stripQuoted(raw), new Set(byId.keys()), new Set(skills.filter(s => s.userInvocable).map(s => s.id)), o.harness)
  route.invoked = syntax.invoked
  if (!isUserText(raw)) {
    return route
  }
  const body = raw.trim().replace(/^[/$](?:[a-z]+:)?[a-z0-9][a-z0-9-]*(?=\s|$)/, ' ')
  const f = fold(stripQuoted(body))
  const loaded = new Set(Array.isArray(o.loaded) ? o.loaded : [])
  const available = new Set(Array.isArray(o.available) ? o.available : [])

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

  const cats: Array<{ id: string, at: number, end: number, lead?: boolean }> = []
  let docs: { id: string, at: number, end: number, lead?: boolean } | undefined
  let libAt = -1
  for (const c of Array.isArray(t.categories) ? t.categories : []) {
    const first = c.servers[0]
    if (first === undefined || !available.has(first)) continue
    if (c.not?.test(f)) continue
    const m = c.topic?.exec(f)
    let at = m?.index ?? -1
    const end = m !== null && m !== undefined ? m.index + m[0].length : -1
    let deps = false
    if (c.deps !== undefined) {
      const named = namedDeps(f, o.deps)
      if (named.names.length > 0 && c.deps.test(f)) {
        route.libs = named.names
        at = at < 0 ? named.at : Math.min(at, named.at)
        libAt = named.at
        deps = true
      }
    }
    if (at < 0) continue
    const hit = { id: c.id, at, end }
    cats.push(hit)
    if (deps) docs = hit
  }
  if (docs !== undefined) {
    for (const c of cats) if (c !== docs && c.at < docs.at && c.at <= libAt && libAt < c.end) { docs.at = c.at; docs.lead = true }
  }
  cats.sort((a, b) => a.at - b.at || (a.lead === b.lead ? 0 : a.lead === true ? -1 : 1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  route.categories = cats.slice(0, ROUTE_CAPS.categories).map(c => c.id)
  if (route.libs !== undefined && !route.categories.some(id => t.categories.find(c => c.id === id)?.deps !== undefined)) delete route.libs
  // A prompt that starts a workflow gets no domain line: the workflow is the whole instruction, and its edits still
  // name the skills of their files (H24).
  if (o.domain !== undefined && !workflow) {
    const named = Array.isArray(o.domain.named) ? o.domain.named : []
    const domain = promptDomains(f, body, skills, new Set([...loaded, ...named, ...route.invoked, ...route.load]))
    if (domain.length > 0) route.domain = domain
  }
  return route
}

export const ROUTE_TEXT_MAX_BYTES = 600
export const PROMPT_CONTEXT_MAX_CHARS = 1_500
export const ROUTE_HEADER = 'Buracle Stack routing for this prompt:'

export interface RouteTextOptions {
  triggers?: CompiledTriggers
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

const CATEGORY_LABEL: Record<string, string> = {
  'library-docs': 'Library docs', 'web-search': 'Web search', 'web-fetch': 'Web pages', 'code-examples': 'Public code examples',
  'code-search': 'Code search', 'code-structure': 'Code structure', browser: 'Browser', memory: 'Memory',
}

function labelOf(id: string): string {
  const l = CATEGORY_LABEL[id]
  if (l !== undefined) return l
  const words = id.replace(/-/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function categoryReminder(policy: RoutingPolicy | undefined, id: string): string | undefined {
  const cat = (Array.isArray(policy?.categories) ? policy.categories : []).find(c => c.id === id)
  const text = typeof cat?.reminder === 'string' && cat.reminder.trim() !== '' ? cat.reminder : cat?.nudge
  return typeof text === 'string' && text.trim() !== '' ? text.trim().replace(/[.\s]+$/, '') : undefined
}

export function routeText(r: PromptRoute, h: Harness, policy: RoutingPolicy, opts: RouteTextOptions = {}): string | undefined {
  if (r === undefined || r === null) return undefined
  const skill = (id: string): CompiledSkill | undefined => opts.triggers?.skills.find(s => s.id === id)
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
  // A named domain skill is recorded as told, so its line always stays; it is short to leave room for the rest.
  const domain = (Array.isArray(r.domain) ? r.domain : []).slice(0, ROUTE_CAPS.domain)
  if (domain.length > 0) {
    const how = domain.map(id => `${id} (${loadHow(h, id, false, opts.skillFile?.(id))})`).join(' and ')
    lines.push({ must: true, text: `- Domain ${domain.length > 1 ? 'skills' : 'skill'} for this task: load ${how} before you start, and apply ${domain.length > 1 ? 'them' : 'it'}.` })
  }
  const cands = (r.candidates ?? []).slice(0, ROUTE_CAPS.candidates)
  if (cands.length > 0) {
    const list = cands.map(id => {
      const short = skill(id)?.short
      return short !== undefined && short !== '' ? `${id} (${short})` : id
    }).join(', ')
    lines.push({ must: false, text: `- Skills to evaluate first: ${list}. Decide YES or NO for each with a one-line reason, then load every YES (${CANDIDATE_HOW[h]}) before any other tool.` })
  }
  for (const id of (r.categories ?? []).slice(0, ROUTE_CAPS.categories)) {
    const reminder = categoryReminder(policy, id)
    if (reminder === undefined) continue
    const libs = id === 'library-docs' && r.libs !== undefined && r.libs.length > 0 ? ` (${r.libs.join(', ')})` : ''
    lines.push({ must: false, text: `- ${labelOf(id)}${libs}: ${reminder}.` })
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

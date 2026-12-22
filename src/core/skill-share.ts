// Skill sharing, the pure part: which skills a user put into one harness's skill folder from outside Buracle Stack,
// which harnesses lack them, where a share would write, and the note that asks the user. The caller in
// src/workflow/skill-share.ts reads the folders, hashes the skills and writes through the transaction engine.

import type { Harness } from './events'
import { HARNESS_LABEL } from './harness/index'

/** `off` (default): no session note; the user starts sharing with the share-skill command (`skills scan` and `skills share` always work). `ask`: a session start also asks the user once per new skill. */
export type ShareSetting = 'ask' | 'off'
export const SHARE_SETTINGS: readonly ShareSetting[] = ['ask', 'off']

/** A folder name the sharing accepts as a skill id: it becomes a path segment in every target folder. */
export const SHARE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/

/** One user-level skill folder and the harnesses that read it. The hub is the folder every reader takes a real copy from (`~/.agents/skills`). */
export interface ShareFolder { dir: string, readers: readonly Harness[], hub: boolean }

/** One entry of a skill folder as the scan saw it. */
export interface ShareEntry {
  id: string
  /** The `dir` of its ShareFolder. */
  folder: string
  path: string
  /** The path with every link resolved; the path itself when it does not resolve. */
  real: string
  link: boolean
  /** It holds a SKILL.md (through the link). */
  skillMd: boolean
  /** The sharing wrote it (an entry of the ownership ledger). */
  ours: boolean
}

export interface ShareAnswer {
  answer: 'yes' | 'no'
  /** The content hash of the source when the user answered. */
  hash: string
  at: number
  /** The path of the original the answer was about. */
  source?: string
  /**
   * The content hash of the source when a share last wrote a copy of it, kept apart from the answer: a no to a refresh
   * leaves the copy outdated, and a later change still has to reach it.
   */
  copyHash?: string
}

export interface ShareKnown {
  /** The harnesses a share is for: installed and enabled. */
  harnesses: readonly Harness[]
  /** Buracle Stack's own skill ids. */
  shipped: ReadonlySet<string>
  /** Ids `buracle skills add` installed. */
  installed: ReadonlySet<string>
  /** Folders whose skills come from a plugin or from Buracle Stack itself: a link into one is not the user's skill. */
  foreignRoots: readonly string[]
}

export interface ShareTarget {
  /** The folder and the path the share writes. */
  folder: string
  path: string
  readers: Harness[]
  /** `copy`: real files (the hub); `link`: one symlink to `linkTo`. */
  kind: 'copy' | 'link'
  linkTo?: string
}

export interface ShareCandidate {
  id: string
  /** The user's original, and where it really is. */
  source: string
  real: string
  has: Harness[]
  lacks: Harness[]
  targets: ShareTarget[]
  /** Entries with this id that hold another skill, or no skill: a share never writes over them. */
  clashes: string[]
}

export type SkipReason = 'shipped' | 'installed' | 'foreign' | 'everywhere'
export interface SkippedSkill { id: string, path: string, reason: SkipReason }

export type ShareStatus = 'new' | 'changed' | 'declined' | 'shared' | 'clash'

function inside(root: string, p: string): boolean {
  const r = root.endsWith('/') ? root : `${root}/`
  return p === root || p.startsWith(r)
}

function uniq(hs: Iterable<Harness>, order: readonly Harness[]): Harness[] {
  const set = new Set(hs)
  return order.filter(h => set.has(h))
}

/**
 * The skills of the folders that some harness in `known.harnesses` lacks, or that a yes shared before, each with the
 * folders a share would write. A skill Buracle Stack ships, one `skills add` installed and one reached through a
 * plugin's folder are skipped; so is a skill every harness already has.
 */
export function classifySkills(folders: readonly ShareFolder[], entries: readonly ShareEntry[], known: ShareKnown, answered: ReadonlySet<string> = new Set()): { candidates: ShareCandidate[], skipped: SkippedSkill[] } {
  const candidates: ShareCandidate[] = []
  const skipped: SkippedSkill[] = []
  const order = known.harnesses
  const byId = new Map<string, ShareEntry[]>()
  for (const e of entries) {
    if (!SHARE_ID_RE.test(e.id)) continue
    const list = byId.get(e.id) ?? []
    list.push(e)
    byId.set(e.id, list)
  }
  for (const id of [...byId.keys()].sort()) {
    const list = byId.get(id) as ShareEntry[]
    const skills = list.filter(e => e.skillMd)
    if (skills.length === 0) continue
    const first = skills[0] as ShareEntry
    if (known.shipped.has(id)) { skipped.push({ id, path: first.path, reason: 'shipped' }); continue }
    if (known.installed.has(id)) { skipped.push({ id, path: first.path, reason: 'installed' }); continue }
    const users = skills.filter(e => !e.ours)
    if (users.length === 0) continue
    if (users.every(e => known.foreignRoots.some(r => inside(r, e.real)))) { skipped.push({ id, path: first.path, reason: 'foreign' }); continue }
    const own = users.filter(e => !known.foreignRoots.some(r => inside(r, e.real)))
    // The original: a real folder before a link, the hub before the other folders.
    const hubDirs = new Set(folders.filter(f => f.hub).map(f => f.dir))
    const source = [...own].sort((a, b) => Number(a.link) - Number(b.link) || Number(hubDirs.has(b.folder)) - Number(hubDirs.has(a.folder)))[0] as ShareEntry
    const same = (e: ShareEntry): boolean => e.real === source.real || (e.ours && e.skillMd)
    const has = uniq(folders.filter(f => list.some(e => e.folder === f.dir && e.skillMd)).flatMap(f => [...f.readers]), order)
    const lacks = order.filter(h => !has.includes(h))
    const clashes = list.filter(e => !same(e)).map(e => e.path).sort()
    if (lacks.length === 0 && !answered.has(id)) { skipped.push({ id, path: source.path, reason: 'everywhere' }); continue }
    const taken = new Set(list.map(e => e.folder))
    const open = folders.filter(f => !taken.has(f.dir) && f.readers.some(h => lacks.includes(h)))
    const hub = folders.find(f => f.hub)
    const hubHas = hub !== undefined && list.some(e => e.folder === hub.dir && same(e) && e.skillMd)
    const hubTarget = hub !== undefined && open.some(f => f.dir === hub.dir)
    // A harness that reads the hub gets the skill there, so its own folder needs no link.
    const wanted = hubTarget ? open.filter(f => f.hub || f.readers.some(h => lacks.includes(h) && !hub.readers.includes(h))) : open
    const linkTo = hub !== undefined && (hubHas || hubTarget) ? `${hub.dir}/${id}` : source.path
    const targets: ShareTarget[] = wanted.map(f => {
      const t: ShareTarget = { folder: f.dir, path: `${f.dir}/${id}`, readers: uniq(f.readers, order).filter(h => lacks.includes(h)), kind: f.hub ? 'copy' : 'link' }
      if (!f.hub) t.linkTo = linkTo
      return t
    })
    candidates.push({ id, source: source.path, real: source.real, has, lacks, targets, clashes })
  }
  return { candidates, skipped }
}

/** Where a candidate stands, given its content hash now, the user's last answer and the hash of the copy a share wrote. */
export function shareStatus(c: Pick<ShareCandidate, 'lacks' | 'targets'>, hash: string, answer: ShareAnswer | undefined, userClash: boolean): ShareStatus {
  // Two different skills under one name, or a lacking harness whose folder already holds something else by that name.
  if (userClash || (c.lacks.length > 0 && c.targets.length === 0)) return 'clash'
  if (answer?.answer === 'no') return answer.hash === hash ? 'declined' : 'changed'
  if (c.lacks.length === 0) return answer?.copyHash !== undefined && answer.copyHash !== hash ? 'changed' : 'shared'
  return 'new'
}

/**
 * The key of one question: the content and the harnesses that lack the skill, so a change of either asks again. The
 * caller hashes it; this is the text.
 */
export function offerKeyText(hash: string, lacks: readonly Harness[]): string {
  return `${hash}|${[...lacks].sort().join(',')}`
}

/** How often one question (one key) is put to a session before Buracle Stack waits for the user's own `skills scan`. */
export const SHARE_OFFERS_PER_KEY = 3

/** The user's own entries with this id hold more than one skill: two different folders with one name. */
export function userClash(c: Pick<ShareCandidate, 'clashes'>, entries: readonly ShareEntry[]): boolean {
  return c.clashes.some(p => entries.some(e => e.path === p && e.skillMd && !e.ours))
}

export interface ShareNoteItem {
  id: string
  /** The original, as the user reads it (`~/.claude/skills/archify`). */
  source: string
  has: readonly Harness[]
  targets: ReadonlyArray<{ path: string, readers: readonly Harness[], kind: 'copy' | 'link' }>
  /** The audit result in one line: the scripts it may run, its tool grants and suspicious lines. */
  audit: string
  status: 'new' | 'changed'
}

export const SHARE_NOTES_PER_SESSION = 3

function labels(hs: readonly Harness[]): string {
  return hs.length === 0 ? 'none' : hs.map(h => HARNESS_LABEL[h]).join(', ')
}

/** The session-start note: the agent asks the user once about each skill and records the answer with one command. */
export function shareNoteText(items: readonly ShareNoteItem[], more: number): string {
  if (items.length === 0) return ''
  const lines = [
    'Buracle Stack skill sharing: these skills wait for the user\'s answer (until one is recorded, a few sessions get this note). Before the user\'s task, or at the first natural pause, ask the user whether to share each skill below with the harnesses that lack it: say where it is, where it would go and the audit. Share nothing without their yes. Record the answer with the command given; a yes lints the skill first (a lint error stops it) and writes through the ownership ledger, so `buracle skills remove <id>` takes the share back and leaves the original:',
  ]
  for (const it of items) {
    const where = it.targets.map(t => `${t.path} (${t.kind}; ${labels(t.readers)})`).join(', ')
    lines.push(
      `- ${it.id}${it.status === 'changed' ? ' (changed since the last answer)' : ''}: at ${it.source}, read by ${labels(it.has)}. Would go to ${where === '' ? 'the copy it already has (an update)' : where}. Audit: ${it.audit}. Yes: \`buracle skills share ${it.id}\`; no: \`buracle skills share ${it.id} --no\`.`,
    )
  }
  if (more > 0) lines.push(`- ${more} more: \`buracle skills scan\` lists them.`)
  return lines.join('\n')
}

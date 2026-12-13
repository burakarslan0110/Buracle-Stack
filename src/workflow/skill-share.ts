import { HARNESSES, harnessesWhere, harnessProfile, type Harness } from '../core/harness/index'
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, statSync, writeSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { BuracleConfig } from '../core/config'
import { parseFrontmatter } from '../core/frontmatter'
import {
  classifySkills, offerKeyText, SHARE_ID_RE, SHARE_NOTES_PER_SESSION, SHARE_OFFERS_PER_KEY, shareNoteText, shareStatus, userClash,
  type ShareAnswer, type ShareCandidate, type ShareEntry, type ShareFolder, type ShareNoteItem, type ShareSetting, type ShareStatus, type SkippedSkill,
} from '../core/skill-share'
import { atomicWriteSync, readJsonSafeSync, sha256 } from '../engine/fsx'
import { log } from '../engine/log'
import * as paths from '../engine/paths'
import { allowedToolsOf, auditSkillFiles, escapingLinks, skillTree, skillTreeHash, skillTreeStamp, tilde, type SkillAudit, type SkillLink, type SkillTree } from './skill-audit'

// Skill sharing, the part a session start runs under `skills.share: ask` and the share-skill command reads through
// `skills scan`: a skill the user put into one harness's skill folder from outside Buracle Stack is found here. It loads
// no YAML parser, no lint and no transaction engine, since a command host's hook process imports it on every tool call;
// the commands that write are in ./skill-share-apply.

export const SHARE_OWNER = 'skill-share'

export function shareStateFile(): string { return join(paths.stateDir(), 'skill-share.json') }
function offeredDir(): string { return join(paths.stateDir(), 'skill-share') }
function cacheFile(): string { return join(paths.buracleHome(), 'cache', 'skill-share.json') }
// The install record (`installRecordFile()` in src/engine/update/install-core.ts, which this module does not load).
function installRecord(): string { return join(paths.stateDir(), 'install-record.json') }

export interface ShareTargetRecord { path: string, kind: 'copy' | 'link' }
export interface ShareRecord extends ShareAnswer { targets?: ShareTargetRecord[] }
export interface ShareState { v: 1, skills: Record<string, ShareRecord> }

export function readShareState(): ShareState {
  const r = readJsonSafeSync<{ skills?: Record<string, unknown> }>(shareStateFile())
  const out: ShareState = { v: 1, skills: {} }
  const raw = r.ok && r.value !== null && typeof r.value === 'object' && r.value.skills !== null && typeof r.value.skills === 'object' ? r.value.skills : {}
  for (const [id, v] of Object.entries(raw)) {
    if (!SHARE_ID_RE.test(id) || v === null || typeof v !== 'object') continue
    const o = v as Record<string, unknown>
    if ((o['answer'] !== 'yes' && o['answer'] !== 'no') || typeof o['hash'] !== 'string' || typeof o['at'] !== 'number') continue
    const rec: ShareRecord = { answer: o['answer'], hash: o['hash'], at: o['at'] }
    if (typeof o['source'] === 'string') rec.source = o['source']
    if (typeof o['copyHash'] === 'string') rec.copyHash = o['copyHash']
    if (Array.isArray(o['targets'])) {
      rec.targets = o['targets'].filter((t): t is ShareTargetRecord => t !== null && typeof t === 'object' && typeof (t as ShareTargetRecord).path === 'string' && ((t as ShareTargetRecord).kind === 'copy' || (t as ShareTargetRecord).kind === 'link'))
    }
    out.skills[id] = rec
  }
  return out
}

export function writeShareState(s: ShareState): void {
  const skills: Record<string, ShareRecord> = {}
  for (const id of Object.keys(s.skills).sort()) skills[id] = s.skills[id] as ShareRecord
  mkdirSync(dirname(shareStateFile()), { recursive: true })
  atomicWriteSync(shareStateFile(), JSON.stringify({ v: 1, skills }, null, 2) + '\n')
}

/** The user-level skill folders, each with the harnesses that read it, from the profiles: the shared folder, Claude Code's, and every link folder. */
export function shareFolders(): ShareFolder[] {
  const byDir = new Map<string, { readers: Set<Harness>, hub: boolean }>()
  const add = (dir: string, readers: readonly Harness[], hub: boolean): void => {
    if (readers.length === 0) return
    const key = resolve(dir)
    const cur = byDir.get(key) ?? { readers: new Set<Harness>(), hub: false }
    for (const h of readers) cur.readers.add(h)
    cur.hub ||= hub
    byDir.set(key, cur)
  }
  add(join(paths.agentsDir(), 'skills'), harnessesWhere(p => p.skills.readsAgentsDir), true)
  add(join(paths.claudeDir(), 'skills'), harnessesWhere(p => p.skills.readsClaudeUserDir), false)
  for (const h of HARNESSES) {
    const linkDir = harnessProfile(h).skills.linkDir
    if (linkDir !== undefined) add(join(paths.harnessConfigDir(h), linkDir), [h], false)
  }
  return [...byDir.entries()].map(([dir, v]) => ({ dir, readers: HARNESSES.filter(h => v.readers.has(h)), hub: v.hub }))
}

/**
 * The harnesses a share is for: enabled in the config and installed (the install record holds a plan for them). With no
 * install record yet (a checkout that never ran `buracle install`), a harness counts when its config folder exists.
 */
export function shareHarnesses(config?: Pick<BuracleConfig, 'harnesses'>): Harness[] {
  const enabled = (h: Harness): boolean => config?.harnesses?.[h]?.enabled !== false
  const r = readJsonSafeSync<{ plans?: Record<string, unknown> }>(installRecord())
  const plans = r.ok && r.value !== null && typeof r.value === 'object' && r.value.plans !== null && typeof r.value.plans === 'object' ? Object.keys(r.value.plans) : []
  const recorded = HARNESSES.filter(h => plans.includes(h))
  if (recorded.length > 0) return recorded.filter(enabled)
  return HARNESSES.filter(h => enabled(h) && existsSync(paths.harnessConfigDir(h)))
}

function realOf(p: string): string {
  try { return realpathSync(p) } catch { return resolve(p) }
}

function namesIn(dir: string): string[] {
  try { return readdirSync(dir).filter(n => !n.startsWith('.')).sort() } catch { return [] }
}

function oursPaths(state: ShareState): Set<string> {
  return new Set(Object.values(state.skills).flatMap(r => (r.targets ?? []).map(t => resolve(t.path))))
}

function snapshot(folders: readonly ShareFolder[], ours: ReadonlySet<string>): ShareEntry[] {
  const out: ShareEntry[] = []
  for (const f of folders) {
    for (const id of namesIn(f.dir)) {
      const path = join(f.dir, id)
      let link = false
      try {
        const st = lstatSync(path)
        link = st.isSymbolicLink()
        if (!link && !st.isDirectory()) continue
      } catch { continue }
      let skillMd = false
      try { skillMd = statSync(join(path, 'SKILL.md')).isFile() } catch {  }
      out.push({ id, folder: f.dir, path, real: realOf(path), link, skillMd, ours: ours.has(resolve(path)) })
    }
  }
  return out
}

/** Buracle Stack's own skill ids: the canonical sources and the rendered copy. */
export function shippedIds(repoRoot: string): Set<string> {
  return new Set([...namesIn(join(repoRoot, 'canonical', 'skills')), ...namesIn(join(repoRoot, 'harness', 'agents-skills'))])
}

/** The ids `buracle skills add` recorded (`readInstalled()` in ./skill-install, which this module does not load). */
function installedIds(): Set<string> {
  const r = readJsonSafeSync<{ skills?: Array<{ id?: unknown }> }>(paths.installedSkillsFile())
  const list = r.ok && r.value !== null && typeof r.value === 'object' && Array.isArray(r.value.skills) ? r.value.skills : []
  return new Set(list.map(s => s?.id).filter((id): id is string => typeof id === 'string' && SHARE_ID_RE.test(id)))
}

function foreignRoots(repoRoot: string): string[] {
  const roots = HARNESSES.map(h => join(paths.harnessConfigDir(h), 'plugins'))
  roots.push(repoRoot, paths.runtimeRoot())
  return [...new Set(roots.map(realOf))]
}

export interface ScannedSkill extends ShareCandidate {
  hash: string
  status: ShareStatus
  answer?: ShareRecord
  /** The walk of the original that the hash read (and a share copies). */
  tree: SkillTree
  /** Its links that lead outside it or nowhere: a share refuses the skill while any is there. */
  escaping: SkillLink[]
}

export interface ShareScan {
  harnesses: Harness[]
  folders: ShareFolder[]
  entries: ShareEntry[]
  skills: ScannedSkill[]
  skipped: SkippedSkill[]
}

/** The full comparison: every external skill with its content hash and where it stands. */
export function scanShares(o: { repoRoot?: string, config?: Pick<BuracleConfig, 'harnesses'> } = {}): ShareScan {
  const repoRoot = o.repoRoot ?? paths.repoRoot()
  const state = readShareState()
  const harnesses = shareHarnesses(o.config)
  const folders = shareFolders().map(f => ({ ...f, readers: f.readers.filter(h => harnesses.includes(h)) }))
  const entries = snapshot(folders, oursPaths(state))
  // A skill with a copy a share wrote stays in view whatever the last answer was, so a change can still reach the copy.
  const copied = new Set(Object.entries(state.skills).filter(([, r]) => r.copyHash !== undefined && (r.targets ?? []).some(t => t.kind === 'copy')).map(([id]) => id))
  const known = { harnesses, shipped: shippedIds(repoRoot), installed: installedIds(), foreignRoots: foreignRoots(repoRoot) }
  const { candidates, skipped } = classifySkills(folders, entries, known, copied)
  const settled = new Map<string, string>()
  const skills = candidates.map(c => {
    const tree = skillTree(c.real)
    const hash = skillTreeHash(c.real, tree)
    let answer = state.skills[c.id]
    // An answer older than the rule that passes over leftovers holds the hash of every file. A source that still
    // matches it that way is unchanged, and the answer takes today's hash, so no leftover asks the question again.
    if (answer !== undefined && answer.hash !== hash && answer.hash === skillTreeHash(c.real, skillTree(c.real, { leftovers: true }))) {
      answer = { ...answer, hash }
      settled.set(c.id, hash)
    }
    const s: ScannedSkill = { ...c, hash, status: shareStatus(c, hash, answer, userClash(c, entries)), tree, escaping: escapingLinks(tree) }
    if (answer !== undefined) s.answer = answer
    return s
  })
  if (settled.size > 0) {
    try {
      const fresh = readShareState()
      for (const [id, hash] of settled) {
        const rec = fresh.skills[id]
        if (rec !== undefined && rec.hash === state.skills[id]?.hash) rec.hash = hash
      }
      writeShareState(fresh)
    } catch {  }
  }
  return { harnesses, folders, entries, skills, skipped }
}

/** The audit of a skill's files, its `allowed-tools` read with the YAML-free frontmatter reader. */
export function noteAudit(dir: string, tree: SkillTree = skillTree(dir)): SkillAudit {
  let allowed: string | undefined
  try { allowed = allowedToolsOf(parseFrontmatter(readFileSync(join(dir, 'SKILL.md'), 'utf8')).data) } catch {  }
  return auditSkillFiles(dir, allowed, tree)
}

/** The words for links that leave a skill: a share refuses it until they are gone. */
export function escapingText(links: readonly SkillLink[]): string {
  return `a share refuses it while ${links.length === 1 ? 'this link leads' : 'these links lead'} outside the skill: ${links.map(l => `${l.rel} -> ${l.real !== undefined ? tilde(l.real) : `${l.target} (nowhere)`}`).join(', ')}`
}

export function auditLine(a: SkillAudit): string {
  const scripts = a.scripts.length === 0 ? 'no scripts' : `${a.scripts.length} script(s) it may run (${a.scripts.slice(0, 3).join(', ')}${a.scripts.length > 3 ? ', …' : ''})`
  const warn = a.warnings.length === 0 ? 'no suspicious lines' : `${a.warnings.length} warning(s): ${a.warnings.slice(0, 2).join('; ')}${a.warnings.length > 2 ? '; …' : ''}`
  return `${scripts}; ${warn}`
}

/** Whether `skills remove <id>` should take back a share rather than a `skills add` install. */
export function isShared(id: string): boolean {
  const r = readShareState().skills[id]
  return r !== undefined && (r.targets ?? []).length > 0
}

// The session check ------------------------------------------------------------------------------------------------

function mtimeOf(p: string): string {
  try { const st = statSync(p); return `${st.mtimeMs}:${st.size}` } catch { return '-' }
}

/** A question composed at the last full scan, ready to be put again without hashing anything. */
interface PendingOffer { id: string, key: string, item: ShareNoteItem }
interface ShareCache { v: 2, sig: string, sources: string[], pending: PendingOffer[] }

/**
 * What a session start compares before it rescans: the harnesses, the folders' times, the answers, the `skills add`
 * record, and every file of each external skill (path, size, time: a walk of `lstat` calls, no file read), so an edit of
 * `scripts/` or `references/` is seen as well as one of SKILL.md.
 */
function signature(folders: readonly ShareFolder[], harnesses: readonly Harness[], sources: readonly string[]): string {
  return JSON.stringify([
    harnesses, folders.map(f => [f.dir, mtimeOf(f.dir)]), mtimeOf(shareStateFile()), mtimeOf(paths.installedSkillsFile()),
    sources.map(s => [s, mtimeOf(s), skillTreeStamp(skillTree(s))]),
  ])
}

function readCache(): ShareCache | undefined {
  const r = readJsonSafeSync<ShareCache>(cacheFile())
  const c = r.ok ? r.value : undefined
  return c !== null && c !== undefined && typeof c === 'object' && c.v === 2 && typeof c.sig === 'string' && Array.isArray(c.sources) && Array.isArray(c.pending) ? c : undefined
}

/** The key of one question: its content hash and the harnesses that lack it. */
export function offerKey(hash: string, lacks: readonly Harness[]): string {
  return sha256(offerKeyText(hash, lacks)).slice(0, 16)
}

function offeredName(id: string, key: string, n: number): string { return `${id}.${key}.${n}.offered` }

/** Takes one of the SHARE_OFFERS_PER_KEY offers of a question; false when all are used. Exclusive creates, so two sessions never take the same one. */
function claimOffer(id: string, key: string, now: number): boolean {
  try { mkdirSync(offeredDir(), { recursive: true }) } catch (e) {
    log('warn', 'skill sharing: cannot create the offers folder; no question', { error: e })
    return false
  }
  for (let n = 1; n <= SHARE_OFFERS_PER_KEY; n++) {
    try {
      const fd = openSync(join(offeredDir(), offeredName(id, key, n)), 'wx', 0o600)
      try { writeSync(fd, `${JSON.stringify({ at: now })}\n`) } finally { closeSync(fd) }
      return true
    } catch (e) {
      if ((e as { code?: string }).code !== 'EEXIST') { log('warn', 'skill sharing: cannot record a question as asked; it is skipped', { id, error: e }); return false }
    }
  }
  return false
}

function offersLeft(id: string, key: string): boolean {
  return !existsSync(join(offeredDir(), offeredName(id, key, SHARE_OFFERS_PER_KEY)))
}

/**
 * The note a session start gets while a skill from outside Buracle Stack waits for an answer (new, or changed since the
 * answer or the copy). A question is put to at most SHARE_OFFERS_PER_KEY sessions for one content and one set of lacking
 * harnesses: a session that ends before the agent asks does not use it up, and an answer ends it at once. While nothing
 * changed the check is a walk of `stat` calls against a cached signature, and the cache holds the composed questions;
 * a change runs the full scan. Fails open: any error gives no note. Only `skills.share: ask` gives a note; any other
 * value (the default is `off`) returns at once.
 */
export function sessionShareNote(o: { setting: ShareSetting | undefined, now: number, repoRoot: string, config?: Pick<BuracleConfig, 'harnesses'> }): string {
  if (o.setting !== 'ask') return ''
  try {
    const harnesses = shareHarnesses(o.config)
    const folders = shareFolders()
    const cached = readCache()
    let pending: PendingOffer[]
    if (cached !== undefined && cached.sig === signature(folders, harnesses, cached.sources)) pending = cached.pending
    else {
      const scan = scanShares({ repoRoot: o.repoRoot, ...(o.config !== undefined ? { config: o.config } : {}) })
      pending = scan.skills.filter(s => s.status === 'new' || s.status === 'changed').map(s => ({
        id: s.id,
        key: offerKey(s.hash, s.lacks),
        item: { id: s.id, source: tilde(s.source), has: s.has, targets: s.targets.map(t => ({ path: tilde(t.path), readers: t.readers, kind: t.kind })), audit: `${s.escaping.length > 0 ? `${escapingText(s.escaping)}; ` : ''}${auditLine(noteAudit(s.source, s.tree))}`, status: s.status === 'changed' ? 'changed' : 'new' },
      }))
      const sources = scan.skills.map(s => s.source)
      mkdirSync(dirname(cacheFile()), { recursive: true })
      atomicWriteSync(cacheFile(), JSON.stringify({ v: 2, sig: signature(folders, harnesses, sources), sources, pending } satisfies ShareCache) + '\n')
    }
    const items: ShareNoteItem[] = []
    for (const p of pending) {
      if (items.length >= SHARE_NOTES_PER_SESSION) break
      if (claimOffer(p.id, p.key, o.now)) items.push(p.item)
    }
    const more = pending.filter(p => !items.some(i => i.id === p.id) && offersLeft(p.id, p.key)).length
    return shareNoteText(items, more)
  } catch (e) {
    log('warn', 'skill sharing: the session check failed; no note', { error: e })
    return ''
  }
}

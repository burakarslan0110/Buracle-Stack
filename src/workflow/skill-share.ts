import { HARNESSES, harnessesWhere, harnessProfile, type Harness } from '../core/harness/index'
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, statSync, writeSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { BuracleConfig } from '../core/config'
import { parseFrontmatter } from '../core/frontmatter'
import {
  classifySkills, SHARE_ID_RE, SHARE_NOTES_PER_SESSION, shareNoteText, shareStatus, userClash,
  type ShareAnswer, type ShareCandidate, type ShareEntry, type ShareFolder, type ShareNoteItem, type ShareSetting, type ShareStatus, type SkippedSkill,
} from '../core/skill-share'
import { atomicWriteSync, readJsonSafeSync } from '../engine/fsx'
import { log } from '../engine/log'
import * as paths from '../engine/paths'
import { allowedToolsOf, auditSkillFiles, skillTreeHash, tilde, type SkillAudit } from './skill-audit'

// Skill sharing, the part every session start runs: a skill the user put into one harness's skill folder from outside
// Buracle Stack is found here and the user is asked once about it. It loads no YAML parser, no lint and no transaction
// engine, since a command host's hook process imports it on every tool call; the commands that write are in
// ./skill-share-apply.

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
    if (o['copy'] === true) rec.copy = true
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
  const answeredYes = new Set(Object.entries(state.skills).filter(([, r]) => r.answer === 'yes' && r.copy === true).map(([id]) => id))
  const known = { harnesses, shipped: shippedIds(repoRoot), installed: installedIds(), foreignRoots: foreignRoots(repoRoot) }
  const { candidates, skipped } = classifySkills(folders, entries, known, answeredYes)
  const skills = candidates.map(c => {
    const hash = skillTreeHash(c.real)
    const answer = state.skills[c.id]
    const s: ScannedSkill = { ...c, hash, status: shareStatus(c, hash, answer, userClash(c, entries)) }
    if (answer !== undefined) s.answer = answer
    return s
  })
  return { harnesses, folders, entries, skills, skipped }
}

/** The audit of a skill's files, its `allowed-tools` read with the YAML-free frontmatter reader. */
export function noteAudit(dir: string): SkillAudit {
  let allowed: string | undefined
  try { allowed = allowedToolsOf(parseFrontmatter(readFileSync(join(dir, 'SKILL.md'), 'utf8')).data) } catch {  }
  return auditSkillFiles(dir, allowed)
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

interface ShareCache { v: 1, sig: string, sources: string[] }

function signature(folders: readonly ShareFolder[], harnesses: readonly Harness[], sources: readonly string[]): string {
  return JSON.stringify([
    harnesses, folders.map(f => [f.dir, mtimeOf(f.dir)]), mtimeOf(shareStateFile()), mtimeOf(offeredDir()), mtimeOf(paths.installedSkillsFile()),
    sources.map(s => [s, mtimeOf(s), mtimeOf(join(s, 'SKILL.md'))]),
  ])
}

function readCache(): ShareCache | undefined {
  const r = readJsonSafeSync<ShareCache>(cacheFile())
  return r.ok && r.value !== null && typeof r.value === 'object' && typeof r.value.sig === 'string' && Array.isArray(r.value.sources) ? r.value : undefined
}

function offeredName(id: string, hash: string): string { return `${id}.${hash.slice(0, 16)}.offered` }

function claimOffer(id: string, hash: string, now: number): boolean {
  try {
    mkdirSync(offeredDir(), { recursive: true })
    const fd = openSync(join(offeredDir(), offeredName(id, hash)), 'wx', 0o600)
    try { writeSync(fd, `${JSON.stringify({ at: now })}\n`) } finally { closeSync(fd) }
    return true
  } catch (e) {
    if ((e as { code?: string }).code !== 'EEXIST') log('warn', 'skill sharing: cannot record a question as asked; it is skipped', { id, error: e })
    return false
  }
}

function wasOffered(id: string, hash: string): boolean {
  return existsSync(join(offeredDir(), offeredName(id, hash)))
}

/**
 * The note a session start gets when a skill from outside Buracle Stack is new (or changed since the user's answer):
 * each skill is asked about once, claimed in `state/skill-share/` like a release notice. While nothing changed the check
 * is a few `stat` calls (folder times against a cached signature); a change runs the full scan. Fails open: any error
 * gives no note.
 */
export function sessionShareNote(o: { setting: ShareSetting | undefined, now: number, repoRoot: string, config?: Pick<BuracleConfig, 'harnesses'> }): string {
  if (o.setting === 'off') return ''
  try {
    const harnesses = shareHarnesses(o.config)
    const folders = shareFolders()
    const cached = readCache()
    if (cached !== undefined && cached.sig === signature(folders, harnesses, cached.sources)) return ''
    const scan = scanShares({ repoRoot: o.repoRoot, ...(o.config !== undefined ? { config: o.config } : {}) })
    const pending = scan.skills.filter(s => (s.status === 'new' || s.status === 'changed') && !wasOffered(s.id, s.hash))
    const items: ShareNoteItem[] = []
    for (const s of pending) {
      if (items.length >= SHARE_NOTES_PER_SESSION) break
      if (!claimOffer(s.id, s.hash, o.now)) continue
      items.push({ id: s.id, source: tilde(s.source), has: s.has, targets: s.targets.map(t => ({ path: tilde(t.path), readers: t.readers, kind: t.kind })), audit: auditLine(noteAudit(s.source)), status: s.status === 'changed' ? 'changed' : 'new' })
    }
    const more = pending.length - items.length
    if (more <= 0) {
      const sources = scan.skills.map(s => s.source)
      mkdirSync(dirname(cacheFile()), { recursive: true })
      atomicWriteSync(cacheFile(), JSON.stringify({ v: 1, sig: signature(folders, harnesses, sources), sources }) + '\n')
    }
    return shareNoteText(items, Math.max(0, more))
  } catch (e) {
    log('warn', 'skill sharing: the session check failed; no note', { error: e })
    return ''
  }
}

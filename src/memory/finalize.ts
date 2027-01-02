import { existsSync, linkSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Harness } from '../core/events'
import { isHarness } from '../core/events'
import { memNoteHarness } from '../core/memory/note'
import { CAPTURE_BUDGET } from '../core/memory/budgets'
import { SESSION_KEEP_MS } from '../core/memory/brain'
import { memSessionAreas, memSessionBody, memSessionMemoryId, memSessionOutcome, memSessionStats, memSessionTitle, type MemCaptureState } from '../core/memory/session'
import { spoolDigest, spoolIsEmptySession, type SpoolDigest } from '../core/memory/spool'
import { redact } from '../core/memory/redact'
import { memClip } from '../core/memory/text'
import { readJsonSafeSync } from '../engine/fsx'
import { log } from '../engine/log'
import * as paths from '../engine/paths'
import { run } from '../engine/proc'
import { cortexdbBinary } from '../engine/toolchain/cortexdb'
import { loadState } from '../workflow/session-store'
import { CAPTURE_HOLDS_MAX, logPending, pendingSessions, type PendingSession } from './capture'
import { distillSession, type DistillResult, type DistillRunner } from './distill'
import { removeDeadLocks } from './housekeeping'
import { locksDir, sessionRecordFile, sessionRecordsDir, spoolDoneDir } from './layout'
import { armQuietFinalizer, clearQuietMarker, QUIET_WAIT_MAX_MS, quietFinalizeMs, readQuietMarker } from './quiet'
import { acquireLock, lockHeld } from './lock'
import { projectExclusion, readProjectsCache, resolveProject, tzOffset, type ProjectRecord } from './project'
import { fileFingerprint, readSessionRecord, writeSessionRecord, type SessionRecord } from './session-record'
import type { CaptureState } from './session-open'
import { captureOff, deleteSpool, pruneRedactions, readSpool, recordRedactions, spoolFiles } from './spool'
import { refreshStatus } from './status'
import { getStored, projectRef, recordEvent, saveItem, sweepExpired, withBrainLock } from './store'

export { bunExecutable, cliArgv, moduleCheckout } from './spawn'

export { promptSeen, readSessionRecord, sessionStart, spawnFinalizer, spawnFinalizerPid, type SessionRecord, type SessionStartResult } from './session-record'

export interface CaptureSummary {
  state: MemCaptureState['state']
  distill?: Pick<DistillResult, 'ran' | 'skipped' | 'detail' | 'candidates' | 'summary' | 'ranBy' | 'model'>
}

export interface FinalizeResult {
  skipped?: 'invalid-session' | 'no-store' | 'busy' | 'unknown-session' | 'capture-off' | 'already-finalized'
  slug?: string
  memoryId?: string
  changed?: boolean
  redactions?: number
  empty?: boolean
  capture?: CaptureSummary
  pending?: Array<{ harness: Harness, sid: string, why: PendingSession['why'], result: FinalizeResult }>
}

interface GitFacts { commitEnd?: string, commits: string[], count?: number, diffstat?: string, files: string[] }

const SESSION_FILES_MAX = 200

/**
 * What git knows about a session when it ends. `files` is the list of files the session touched: what differs from the
 * commit the session started on (committed or not), and the new files git does not ignore. No hook records it.
 */
async function gitFacts(cwd: string, commitStart?: string, baseline?: Record<string, string>): Promise<GitFacts> {
  const out: GitFacts = { commits: [], files: [] }
  if (!existsSync(cwd)) return out
  const head = await run(['git', 'rev-parse', '--short', 'HEAD'], { cwd, timeoutMs: 5000, env: { LC_ALL: 'C' } })
  if (head.code !== 0) return out
  out.commitEnd = head.stdout.trim()
  const lines = (r: { code: number, stdout: string }): string[] => (r.code === 0 ? r.stdout.split('\n').map(l => l.trim()).filter(Boolean) : [])
  const changed = await run(['git', '-c', 'core.quotepath=off', 'diff', '--name-only', commitStart ?? 'HEAD'], { cwd, timeoutMs: 5000, env: { LC_ALL: 'C' } })
  const added = await run(['git', '-c', 'core.quotepath=off', 'ls-files', '--others', '--exclude-standard', '--full-name', '--', ':/'], { cwd, timeoutMs: 5000, env: { LC_ALL: 'C' } })
  let files = [...new Set([...lines(changed), ...lines(added)])]
  // A change that was already in the working tree when the session started, and has not been touched since, is not the session's.
  if (baseline !== undefined) {
    const top = await run(['git', 'rev-parse', '--show-toplevel'], { cwd, timeoutMs: 5000, env: { LC_ALL: 'C' } })
    const root = top.code === 0 ? top.stdout.trim() : ''
    if (root !== '') files = files.filter(f => baseline[f] === undefined || baseline[f] !== fileFingerprint(root, f))
  }
  out.files = files.slice(0, SESSION_FILES_MAX)
  if (commitStart === undefined || commitStart === out.commitEnd) return out
  const range = `${commitStart}..HEAD`
  const logR = await run(['git', 'log', '--no-merges', '-n', '20', '--format=%h %s', range], { cwd, timeoutMs: 5000, env: { LC_ALL: 'C' } })
  if (logR.code === 0) out.commits = logR.stdout.split('\n').map(l => l.trim()).filter(Boolean)
  const countR = await run(['git', 'rev-list', '--no-merges', '--count', range], { cwd, timeoutMs: 5000, env: { LC_ALL: 'C' } })
  if (countR.code === 0 && /^\d+$/.test(countR.stdout.trim())) out.count = Number(countR.stdout.trim())
  const stat = await run(['git', 'diff', '--shortstat', range], { cwd, timeoutMs: 5000, env: { LC_ALL: 'C' } })
  if (stat.code === 0 && stat.stdout.trim() !== '') out.diffstat = stat.stdout.trim()
  return out
}

function spoolSnapshot(h: Harness, sid: string): Map<string, number> {
  const snap = new Map<string, number>()
  for (const f of spoolFiles(h, sid).active) {
    try { snap.set(f, statSync(f).size) } catch {  }
  }
  return snap
}

function moveSpoolToDone(h: Harness, sid: string, now: number, snap: Map<string, number>): boolean {
  const done = spoolDoneDir()
  if (snap.size > 0) mkdirSync(done, { recursive: true })
  for (const [f, size] of snap) {
    let cur: number | undefined
    try { cur = statSync(f).size } catch { continue }
    if (cur !== size) continue
    const stem = basename(f, '.jsonl')
    for (let i = 0; i < 1000; i++) {
      const target = join(done, i === 0 ? `${stem}.jsonl` : `${stem}-f${now}${i === 1 ? '' : `-${i}`}.jsonl`)
      try {
        linkSync(f, target)
        unlinkSync(f)
        break
      } catch (e) {
        const code = (e as { code?: string }).code
        if (code === 'EEXIST') continue
        if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV') {
          if (existsSync(target)) continue
          try { renameSync(f, target) } catch (e2) { log('warn', 'memory: cannot move spool file', { f, error: e2 }) }
          break
        }
        log('warn', 'memory: cannot move spool file', { f, error: e })
        break
      }
    }
  }
  const leftBehind = spoolFiles(h, sid).active.length > 0
  try {
    for (const n of readdirSync(done)) {
      const p = join(done, n)
      try { if (now - statSync(p).mtimeMs > 14 * 24 * 3600_000) unlinkSync(p) } catch {  }
    }
  } catch {  }
  return leftBehind
}

export interface FinalizeOptions {
  nowMs?: number
  graceMs?: number
  settleMs?: number
  /** Redo the capture of a session that was finalized before (`buracle mem capture`). */
  force?: boolean
  /** Distill again although the same material was distilled before. */
  redistill?: boolean
  /** How many other stale sessions to capture too; 0 or false skips them (default: the budget's). */
  pending?: number | false
  /** Stop starting pending captures after this time (ms since the epoch). */
  deadlineMs?: number
  runner?: DistillRunner
  model?: string
}

/** The longest a detached finalizer keeps starting work: its own session, then others. */
export const FINALIZE_BUDGET_MS = 12 * 60_000

export async function finalize(h: Harness, sid: string, opts: FinalizeOptions = {}): Promise<FinalizeResult> {
  if (captureOff()) return { skipped: 'capture-off' }
  if (!paths.isValidSessionId(sid) || !isHarness(h)) return { skipped: 'invalid-session' }
  if (cortexdbBinary() === undefined) return { skipped: 'no-store' }
  const deadline = opts.deadlineMs ?? (opts.nowMs ?? Date.now()) + FINALIZE_BUDGET_MS
  if (opts.graceMs !== undefined && opts.graceMs > 0) await Bun.sleep(opts.graceMs)
  const release = await acquireLock(join(locksDir(), `finalize-${h}-${sid}.lock`), { timeoutMs: 30_000, staleMs: 5 * 60_000, heartbeat: true })
  if (!release) return { skipped: 'busy' }
  try {
    const prev = readSessionRecord(h, sid)
    const settled = prev?.status === 'ended' && spoolFiles(h, sid).active.length === 0
    const redo = settled && (opts.force === true || prev.capture?.state === 'retry')
    if (settled && !redo) {
      return { skipped: 'already-finalized', ...(prev.slug !== undefined ? { slug: prev.slug } : {}), ...(prev.memoryId !== undefined ? { memoryId: prev.memoryId } : {}) }
    }
    let pass = redo ? await redoPass(h, sid) : await finalizePass(h, sid, opts)
    for (let n = 1; !redo && n < 3 && pass.result.skipped === undefined; n++) {
      if (opts.settleMs !== undefined && opts.settleMs > 0) await Bun.sleep(opts.settleMs)
      if (spoolFiles(h, sid).active.length === 0) break
      pass = await finalizePass(h, sid, opts)
    }
    if (pass.result.skipped !== undefined) return pass.result
    const now = opts.nowMs ?? Date.now()
    const capture = await captureStep(h, sid, pass, opts)
    if (capture !== undefined) pass.result.capture = capture
    if (opts.pending !== false && opts.pending !== 0) {
      const done = await capturePending({ ...opts, skip: { h, sid }, deadlineMs: deadline, ...(typeof opts.pending === 'number' ? { max: opts.pending } : {}) })
      if (done.length > 0) pass.result.pending = done
    }
    await finalizeTail(h, pass, now, capture)
    return pass.result
  } catch (e) {
    log('error', 'memory: finalize failed', { h, sid, error: e })
    throw e
  } finally {
    release()
  }
}

/** The newest sign of life of a session: its record (a prompt touches it) and its active spool files. */
function lastActivityMs(h: Harness, sid: string): number {
  let last = 0
  try { last = statSync(sessionRecordFile(h, sid)).mtimeMs } catch {  }
  for (const f of spoolFiles(h, sid).active) { try { last = Math.max(last, statSync(f).mtimeMs) } catch {  } }
  return last
}

export interface QuietResult {
  /** `waiting`: the session was not quiet yet, so a new wait was armed; `finalized`: it was, and `result` says how it went. */
  state: 'waiting' | 'finalized' | 'settled' | 'stopped'
  detail?: string
  result?: FinalizeResult
}

/**
 * The armed finalizer woke (`mem finalize --when-quiet`). A session quiet for the quiet time is finalized; one that is
 * still in use gets a new wait for the rest of that time, until `QUIET_WAIT_MAX_MS` after the first arm; one already
 * finalized and quiet needs nothing.
 */
export async function finalizeWhenQuiet(h: Harness, sid: string, opts: FinalizeOptions & { quietMs?: number, rearm?: typeof armQuietFinalizer } = {}): Promise<QuietResult> {
  const now = opts.nowMs ?? Date.now()
  const marker = readQuietMarker(h, sid)
  const done = (r: QuietResult): QuietResult => { clearQuietMarker(h, sid, process.pid); return r }
  if (captureOff()) return done({ state: 'stopped', detail: 'capture is off' })
  const rec = readSessionRecord(h, sid)
  if (rec === undefined && spoolFiles(h, sid).active.length === 0) return done({ state: 'stopped', detail: 'unknown session' })
  if (rec?.status === 'ended' && spoolFiles(h, sid).active.length === 0) return done({ state: 'settled' })
  const quiet = opts.quietMs ?? quietFinalizeMs()
  const idle = now - lastActivityMs(h, sid)
  if (idle < quiet) {
    const armedMs = marker?.armedMs ?? now
    if (now - armedMs >= QUIET_WAIT_MAX_MS) return done({ state: 'stopped', detail: 'the session stayed in use; the next turn end arms a new wait' })
    clearQuietMarker(h, sid, process.pid)
    const pid = (opts.rearm ?? armQuietFinalizer)(h, sid, { nowMs: now, delayMs: quiet - idle, armedMs })
    return { state: 'waiting', detail: pid !== undefined ? `woken again in ${Math.ceil((quiet - idle) / 1000)} s` : 'no new wait could be armed' }
  }
  clearQuietMarker(h, sid, process.pid)
  const { quietMs: _q, rearm: _r, ...rest } = opts
  return { state: 'finalized', result: await finalize(h, sid, { ...rest, graceMs: 0 }) }
}

export interface PendingCaptureOptions extends FinalizeOptions {
  skip?: { h: Harness, sid: string }
  max?: number
  /**
   * How long a session must be quiet before it counts as owed. A session end waits the budget's time; the user's own
   * `buracle mem capture --pending` passes 0, the same as the doctor that names the command, so its warning clears.
   */
  afterMs?: number
}

/** Captures the stale sessions whose capture is still owed (`why` says what is missing), oldest first, within the deadline. */
export async function capturePending(opts: PendingCaptureOptions = {}): Promise<NonNullable<FinalizeResult['pending']>> {
  const now = opts.nowMs ?? Date.now()
  const deadline = opts.deadlineMs ?? now + FINALIZE_BUDGET_MS
  const pending = pendingSessions(now, { ...(opts.skip !== undefined ? { skip: opts.skip } : {}), ...(opts.max !== undefined ? { max: opts.max } : {}), ...(opts.afterMs !== undefined ? { afterMs: opts.afterMs } : {}) })
  logPending(pending)
  const done: NonNullable<FinalizeResult['pending']> = []
  for (const p of pending) {
    if (Date.now() >= deadline) break
    if (lockHeld(join(locksDir(), `finalize-${p.h}-${p.sid}.lock`), 5 * 60_000)) continue
    try {
      const { skip: _skip, max: _max, afterMs: _afterMs, ...rest } = opts
      const result = await finalize(p.h, p.sid, { ...rest, graceMs: 0, settleMs: 0, pending: false, force: p.why === 'retry', deadlineMs: deadline })
      done.push({ harness: p.h, sid: p.sid, why: p.why, result })
    } catch (e) { log('warn', 'memory: a stale session was not captured', { h: p.h, sid: p.sid, error: e }) }
  }
  return done
}

interface FinalizePass {
  result: FinalizeResult
  rec: SessionRecord
  project?: ProjectRecord
  digest: SpoolDigest
  /** The session has work no capture has seen yet. */
  fresh?: true
}

async function projectOf(rec: SessionRecord | undefined, cwd: string | undefined): Promise<{ project?: ProjectRecord, excluded: boolean }> {
  let project: ProjectRecord | undefined
  if (rec?.slug !== undefined) project = readProjectsCache().projects[rec.slug]
  if (!project && cwd !== undefined) project = await resolveProject(cwd)
  const excluded = (await projectExclusion(rec?.cwd ?? cwd ?? project?.roots[0] ?? paths.home()).catch(() => undefined)) !== undefined
  return excluded ? { excluded } : { ...(project !== undefined ? { project } : {}), excluded }
}

/** A session already finalized: read it again for the capture, without rewriting its session memory. */
async function redoPass(h: Harness, sid: string): Promise<FinalizePass> {
  const rec = readSessionRecord(h, sid) as SessionRecord
  const digest = spoolDigest(readSpool(h, sid))
  const { project } = await projectOf(rec, rec.cwd)
  const result: FinalizeResult = { ...(project !== undefined ? { slug: project.slug } : {}), ...(rec.memoryId !== undefined ? { memoryId: rec.memoryId } : {}) }
  return { result, rec, ...(project !== undefined ? { project } : {}), digest }
}

async function finalizePass(h: Harness, sid: string, opts: FinalizeOptions): Promise<FinalizePass> {
  const now = opts.nowMs ?? Date.now()
  const snap = spoolSnapshot(h, sid)
  const entries = readSpool(h, sid)
  let rec = readSessionRecord(h, sid)
  const cwdGuess = rec?.cwd
  const digest = spoolDigest(entries)
  if (!rec && entries.length === 0) return { result: { skipped: 'unknown-session' }, rec: { v: 1, harness: h, sid, cwd: paths.home(), startedMs: now, status: 'active' }, digest }
  const { project, excluded } = await projectOf(rec, cwdGuess)
  if (!rec) {
    rec = { v: 1, harness: h, sid, cwd: cwdGuess ?? paths.home(), startedMs: digest.startedMs ?? now, status: 'active' }
    if (project) rec.slug = project.slug
  }
  const result: FinalizeResult = {}
  const harness = memNoteHarness(h)
  let facts: GitFacts | undefined
  if (project) {
    result.slug = project.slug
    const ref = projectRef(project.slug)
    const git = await gitFacts(rec.cwd, rec.commitStart, rec.baseline)
    facts = git
    const files = git.files
    const id = rec.memoryId ?? memSessionMemoryId(harness, sid)
    // Files that differ alone do not make a session: a worktree can be dirty before the first prompt.
    if (spoolIsEmptySession(digest) && git.commits.length === 0) {
      result.empty = true
    } else await withBrainLock(ref, async () => {
      const existing = await getStored(ref, id)
      let topic: string | undefined
      try { topic = loadState(h, sid).plan?.slug } catch { topic = undefined }
      topic ??= memSessionAreas(files)[0]
      const startedMs = rec.startedMs
      const endedMs = Math.max(digest.endedMs ?? rec.finalizedMs ?? now, startedMs)
      const off = tzOffset(startedMs)
      const summary = digest.finalMessage ?? digest.compactions[digest.compactions.length - 1]?.summary
      const bodyRaw = memSessionBody({ startedMs, endedMs, offsetMin: off, ...(rec.branch !== undefined ? { branch: rec.branch } : {}) }, digest, { commits: git.commits, files, ...(git.diffstat !== undefined ? { diffstat: git.diffstat } : {}), ...(summary !== undefined ? { summary: memClip(summary, 2000) } : {}) })
      const body = redact(bodyRaw)
      result.redactions = body.count
      recordRedactions(body.count, body.kinds, 'finalize', now)
      const outcome = memSessionOutcome(files, { commits: git.commits }) ?? ''
      const title = memSessionTitle(harness, startedMs, off, topic)
      const at = new Date(now).toISOString()
      const distilled = existing?.item.tags.includes('distilled') === true ? existing.item.summary : undefined
      await saveItem(ref, {
        id, kind: 'session', layer: 'project', title, summary: distilled ?? outcome, body: body.text,
        tags: ['session', harness, ...(existing?.item.tags.includes('distilled') === true ? ['distilled'] : [])], sources: [], about: [], status: 'active', review: 'ok',
        importance: 2, created: existing?.item.created ?? new Date(startedMs).toISOString(), updated: at, author: 'buracle', version: (existing?.item.version ?? 0) + 1,
        history: [...(existing?.item.history ?? []), { at, by: 'buracle', what: existing ? 'finalized again' : 'session ended' }].slice(-8),
        harness, session: sid, ...(rec.branch !== undefined ? { branch: rec.branch } : {}), ...(git.commitEnd !== undefined ? { commit: git.commitEnd } : {}),
        ...(digest.model !== undefined ? { model: digest.model } : {}), expires: new Date(endedMs + SESSION_KEEP_MS).toISOString(),
      }, existing?.keep ?? {}, { nowMs: now })
      recordEvent({ op: 'write', layer: 'project', project: project.slug, id, kind: 'session', by: harness })
      result.memoryId = id
      result.changed = true
      rec.memoryId = id
    })
  }
  if (excluded) deleteSpool(h, sid)
  else moveSpoolToDone(h, sid, now, snap)
  const { stats: _stale, files: _files, ...base } = rec
  const measured = facts !== undefined && rec.commitStart !== undefined && facts.commitEnd !== undefined ? facts : undefined
  const touched = excluded ? [] : facts?.files ?? []
  const stats = excluded ? undefined : memSessionStats(digest, touched, measured !== undefined ? { commits: measured.count ?? measured.commits.length, ...(measured.diffstat !== undefined ? { diffstat: measured.diffstat } : {}) } : undefined)
  // The file list stays in the record: the distillation reads it there, also on a later try.
  const ended: SessionRecord = { ...base, status: 'ended', finalizedMs: now, ...(stats !== undefined ? { stats } : {}), ...(touched.length > 0 ? { files: touched } : {}) }
  writeSessionRecord(ended)
  return { result, rec: ended, ...(project !== undefined ? { project } : {}), digest, ...(snap.size > 0 ? { fresh: true as const } : {}) }
}

/**
 * Step two of a session end, after the session memory: one bounded model call distills the durable decisions, gotchas and
 * procedures. A model call that fails, is held back by a rate limit, or answers with an invalid reply writes
 * nothing; the session record remembers that another try is owed.
 */
async function captureStep(h: Harness, sid: string, pass: FinalizePass, opts: FinalizeOptions): Promise<CaptureSummary | undefined> {
  const { project } = pass
  const now = opts.nowMs ?? Date.now()
  const rec = readSessionRecord(h, sid) ?? pass.rec
  // New work gets tries and holds of its own: what an earlier stretch of a continued session used up says nothing about it.
  const prior = pass.fresh === true && rec.capture !== undefined ? { ...rec.capture, tries: 0, holds: 0 } : rec.capture
  const tries = prior?.tries ?? 0
  // A session without a project bucket has nothing to capture (a home directory or a memory.exclude folder):
  // a done mark keeps every pending scan from listing it as owed (PRD R1).
  if (!project) {
    writeSessionRecord({ ...rec, capture: { state: 'done', tries, lastTryMs: now, detail: 'no project memory for this session' } })
    return undefined
  }
  // The capture is owed from here on: a death during the model call leaves a retry the pending scan takes up (PRD R1).
  // The sha of a completed distill survives, so a retry of the same material still lands on already-distilled.
  writeSessionRecord({ ...rec, capture: { state: 'retry', tries, ...((prior?.holds ?? 0) > 0 ? { holds: prior?.holds } : {}), lastTryMs: now, ...(prior?.sha !== undefined ? { sha: prior.sha } : {}), ...(prior?.todo !== undefined ? { todo: prior.todo } : {}), detail: 'the model call is running' } })
  let distill: DistillResult | undefined
  try {
    distill = await distillSession(h, sid, { nowMs: now, ...(opts.runner !== undefined ? { runner: opts.runner } : {}), ...(opts.model !== undefined ? { model: opts.model } : {}), force: opts.redistill === true })
  } catch (e) {
    log('warn', 'memory: the distillation of a session failed', { h, sid, error: e })
  }
  let next: CaptureState
  const skipped = distill?.skipped
  const holds = prior?.holds ?? 0
  const keepHolds = holds > 0 ? { holds } : {}
  if (distill === undefined) next = { state: tries + 1 >= CAPTURE_BUDGET.maxTries ? 'gave-up' : 'retry', tries: tries + 1, ...keepHolds, lastTryMs: now, detail: 'the distillation threw' }
  else if (distill.ran) next = { state: 'done', tries, lastTryMs: now, ...(distill.sha !== undefined ? { sha: distill.sha } : {}) }
  else if (skipped === 'runner-failed' || skipped === 'invalid-reply' || skipped === 'no-session-memory' || skipped === 'store-failed') {
    next = { state: tries + 1 >= CAPTURE_BUDGET.maxTries ? 'gave-up' : 'retry', tries: tries + 1, ...keepHolds, lastTryMs: now, ...(distill.detail !== undefined ? { detail: memClip(distill.detail, 300) } : {}) }
  } else if (skipped === 'disabled') {
    // The user switched the distillation off (BURACLE_NO_DISTILL=1): no runner was asked, so nothing is spent.
    next = { state: 'retry', tries, ...keepHolds, lastTryMs: now, ...(distill.detail !== undefined ? { detail: memClip(distill.detail, 300) } : {}) }
  } else if (skipped === 'rate-limit' || skipped === 'no-harness' || skipped === 'runner-unavailable' || skipped === 'busy') {
    // A hold spends no try, but holds are bounded: a session that no runner can ever take is given up, its session memory kept.
    // Waiting for the harness the user chose is no failure: it is not counted, and the 14 days of a pending capture end it.
    const held = distill.waits === true ? holds : holds + 1
    const why = distill.detail !== undefined ? memClip(distill.detail, 300) : skipped
    next = held >= CAPTURE_HOLDS_MAX
      ? { state: 'gave-up', tries, holds: held, lastTryMs: now, detail: `no harness could take the model call ${held} times; the last: ${why}` }
      : { state: 'retry', tries, ...(held > 0 ? { holds: held } : {}), lastTryMs: now, detail: why }
  } else next = { state: 'done', tries, lastTryMs: now, ...(distill?.sha !== undefined ? { sha: distill.sha } : prior?.sha !== undefined ? { sha: prior.sha } : {}) }
  if (next.state === 'gave-up' && prior?.state !== 'gave-up') log('warn', 'memory: a session capture was given up; its session memory stays', { h, sid, detail: next.detail })
  // Read again: a prompt that arrived during the model call marked the session active, and that mark has to stay.
  // So does what the model answered and the brain does not hold yet.
  const latest = readSessionRecord(h, sid) ?? rec
  const todo = next.state !== 'done' ? latest.capture?.todo : undefined
  writeSessionRecord({ ...latest, capture: { ...next, ...(todo !== undefined ? { todo } : {}) } })
  const out: CaptureSummary = { state: next.state }
  if (distill !== undefined) {
    const { ran, skipped: sk, detail, candidates, summary, ranBy, model } = distill
    out.distill = { ran, ...(sk !== undefined ? { skipped: sk } : {}), ...(detail !== undefined ? { detail } : {}), candidates, ...(summary !== undefined ? { summary } : {}), ...(ranBy !== undefined ? { ranBy } : {}), ...(model !== undefined ? { model } : {}) }
  }
  return out
}

async function finalizeTail(h: Harness, pass: FinalizePass, now: number, capture: CaptureSummary | undefined): Promise<void> {
  const { result, project } = pass
  const harness = memNoteHarness(h)
  const saved = capture?.distill?.candidates.length ?? 0
  await refreshStatus({
    ...(project ? { slug: project.slug } : {}), nowMs: now,
    ...(result.changed === true ? { lastWrite: { by: harness, type: 'session' } } : {}),
    ...(capture?.distill?.ran === true ? { lastCapture: { by: harness, saved } } : {}),
  })
  // A time to live only hides a row; the sweep deletes the session and handoff memories whose time is up.
  try {
    const swept = await sweepExpired()
    if (swept > 0) log('info', 'memory: expired memories were deleted', { n: swept })
  } catch (e) { log('warn', 'memory: expired memories were not swept', { error: e }) }
  pruneRedactions(now)
  pruneSessionRecords(now)
  try { removeDeadLocks(now) } catch (e) { log('warn', 'memory: dead locks were not cleaned', { error: e }) }
}

const RECORD_KEEP_MS = 30 * 24 * 3600_000

function pruneSessionRecords(now: number): void {
  let names: string[] = []
  try { names = readdirSync(sessionRecordsDir()) } catch { return }
  for (const n of names) {
    if (!n.endsWith('.json')) continue
    const file = join(sessionRecordsDir(), n)
    try { if (now - statSync(file).mtimeMs <= RECORD_KEEP_MS) continue } catch { continue }
    const r = readJsonSafeSync<SessionRecord>(file)
    if (r.ok && r.value?.status === 'ended' && typeof r.value.finalizedMs === 'number' && now - r.value.finalizedMs > RECORD_KEEP_MS) {
      try { unlinkSync(file) } catch {  }
    }
  }
}

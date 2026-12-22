import { createHash } from 'node:crypto'
import { accessSync, constants, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { BUDGETS, judgeRoundCap, type Budget } from '../core/plan/budget'
import { clockTimes, closeWait, openWait, parseClock, type RunClock, type WaitBy, type Waker } from '../core/plan/clock'
import type { PlanType } from '../core/plan/format'
import { waitsForWorkers, type SessionState } from '../core/plan/state'
import { loadConfigSync } from '../engine/config'
import { atomicWriteSync, ensureDirSync, readJsonSafeSync } from '../engine/fsx'
import { log } from '../engine/log'
import { stateDir } from '../engine/paths'
import { realPath } from '../engine/fsx'
import { git } from './gitx'
import { normalizeSize, type PlanInfo, type RunSize } from './plan-file'
import { withFileLock } from './session-store'

/**
 * The run budget of plan-build and goal-build. A plan picks its size at planning time (frontmatter `size:`, else
 * `plan.size`); the size sets the limits below. The run tally (`state/plan-runs/<id>.json`, keyed by the plan path, so
 * it survives a new session) records when the run started, the phases it entered, the time it waited for the user, the
 * full-check runs and the review launches. A wait for workers is not left out: `core/plan/clock.ts` says what is.
 * Limits only warn: the way out of a spent budget is the existing pause. Only the user picks `large`: the file's
 * `size: large` counts once `buracle plan set size large` ran, which the consent gate (H20) holds for the user's yes.
 */
export { BUDGETS, type Budget }

export interface RunTally extends RunClock {
  v: 1
  path: string
  startedAt: number
  phases: Array<{ id: string, at: number }>
  fullChecks: number
  reviews: number
  /** The tree the last full-check run proved: its folder and a digest of every file git does not ignore. */
  lastFullCheck?: { at: number, dir: string, fingerprint: string }
  /** Extra rounds the user granted at a cap (`buracle plan budget --grant`). */
  grants: number
  /** What the run had used when the last grant was given: a granted round counts from there. */
  grantedAt?: GrantBase
  /** When the user chose the size `large` for this run. */
  largeAt?: number
  /** When the session was last told that the budget is spent. */
  noticedAt?: number
}

export interface GrantBase { activeMs: number, fullChecks: number, reviews: number, loops: number }

const PHASES_MAX = 60

export function defaultSize(): RunSize {
  try { return normalizeSize(loadConfigSync().config.plan.size) ?? 'standard' } catch { return 'standard' }
}

/** The judge-round cap the workflow band shows for a run file (its size, else plan.size). */
export function roundCapOf(planText: string | undefined): number {
  return judgeRoundCap(planText, defaultSize())
}

export interface SizeChoice {
  size: RunSize
  from: 'plan' | 'config'
  /** The file says `size: large`, but the user has not chosen it: the run counts as `standard`. */
  unchosenLarge?: true
}

export function sizeOf(info: Pick<PlanInfo, 'size'> | undefined, tally: Pick<RunTally, 'largeAt'> | undefined): SizeChoice {
  if (info?.size === undefined) return { size: defaultSize(), from: 'config' }
  if (info.size === 'large' && tally?.largeAt === undefined && defaultSize() !== 'large') return { size: 'standard', from: 'plan', unchosenLarge: true }
  return { size: info.size, from: 'plan' }
}

export const LARGE_UNCHOSEN = "the plan says 'size: large', but only the user chooses that size, so the run counts as standard: ask them, and after their yes run 'buracle plan set size large'"

export function tallyFile(planPath: string): string {
  const id = createHash('sha256').update(resolve(planPath)).digest('hex').slice(0, 16)
  return join(stateDir(), 'plan-runs', `${id}.json`)
}

function count(x: unknown): number {
  return typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0
}

function parseTally(x: unknown, planPath: string): RunTally | undefined {
  if (x === null || typeof x !== 'object') return undefined
  const o = x as Record<string, unknown>
  if (o['v'] !== 1 || o['path'] !== resolve(planPath) || typeof o['startedAt'] !== 'number') return undefined
  const phases = Array.isArray(o['phases'])
    ? (o['phases'] as unknown[]).filter((p): p is { id: string, at: number } => p !== null && typeof p === 'object' && typeof (p as { id?: unknown }).id === 'string' && typeof (p as { at?: unknown }).at === 'number')
    : []
  const t: RunTally = { v: 1, path: resolve(planPath), startedAt: o['startedAt'], phases, fullChecks: count(o['fullChecks']), reviews: count(o['reviews']), ...parseClock(o), grants: count(o['grants']) }
  if (typeof o['largeAt'] === 'number') t.largeAt = o['largeAt']
  if (typeof o['noticedAt'] === 'number') t.noticedAt = o['noticedAt']
  const fc = o['lastFullCheck'] as Record<string, unknown> | undefined
  if (fc !== null && typeof fc === 'object' && typeof fc['at'] === 'number' && typeof fc['dir'] === 'string' && typeof fc['fingerprint'] === 'string') {
    t.lastFullCheck = { at: fc['at'], dir: fc['dir'], fingerprint: fc['fingerprint'] }
  }
  const ga = o['grantedAt'] as Record<string, unknown> | undefined
  if (ga !== null && typeof ga === 'object') t.grantedAt = { activeMs: count(ga['activeMs']), fullChecks: count(ga['fullChecks']), reviews: count(ga['reviews']), loops: count(ga['loops']) }
  return t
}

export function readTally(planPath: string): RunTally | undefined {
  const r = readJsonSafeSync<unknown>(tallyFile(planPath))
  if (!r.ok) {
    if (r.code !== 'missing') log('warn', 'plan run tally unreadable; starting a new one', { path: planPath, error: r.error })
    return undefined
  }
  return parseTally(r.value, planPath)
}

function fresh(planPath: string, now: number): RunTally {
  return { v: 1, path: resolve(planPath), startedAt: now, phases: [], fullChecks: 0, reviews: 0, pausedMs: 0, grants: 0 }
}

/**
 * Closes or opens the paused stretch from the session's interaction: a resume sets `interaction.since` to its time.
 * A pause for workers is no wait for the user, so it opens none and ends one that a user pause opened. A wait a turn
 * end or a question opened (`pausedBy`) is not the interaction's: `closeWait` ends it, or a pause takes it over.
 * No interaction at all (a new session registered the plan) closes an open pause now: it lasted until this moment.
 */
export function reconcilePause(t: RunTally, state: SessionState | undefined, now: number): RunTally {
  const i = state?.interaction
  if (i?.state === 'paused' && !waitsForWorkers(i)) {
    if (t.pausedSince === undefined) return { ...t, pausedSince: i.since }
    const { pausedBy, ...held } = t
    return pausedBy === undefined ? t : held
  }
  if (t.pausedSince === undefined || t.pausedBy !== undefined) return t
  const { pausedSince, ...rest } = t
  const ended = i === undefined ? Math.max(now, pausedSince) : Math.max(i.since, pausedSince)
  return { ...rest, pausedMs: t.pausedMs + (ended - pausedSince) }
}

/** Records a pause or a resume in the run tally the moment the session state changes it, wherever that happens. */
export function notePauseChange(before: SessionState | undefined, after: SessionState | undefined, now: number): void {
  const p = after?.plan
  if (p === undefined || p.type === 'Plan') return
  const a = before?.interaction
  const b = after?.interaction
  if (a?.state === b?.state && a?.since === b?.since && a?.on === b?.on) return
  updateTally(p.path, now, after)
}

const LOCK_WAIT_MS = 1_000

/**
 * Reads, changes and saves the tally under its lock, because a hook and a command can both write it. `fn` returns the
 * tally it got (or undefined) to leave the file alone. Best effort: a failing write never fails the command.
 */
function saveTally(planPath: string, fn: (t: RunTally | undefined) => RunTally | undefined): RunTally | undefined {
  try {
    const file = tallyFile(planPath)
    ensureDirSync(dirname(file))
    return withFileLock(file, () => {
      const old = readTally(planPath)
      const next = fn(old)
      if (next === undefined || next === old) return old
      next.phases = next.phases.slice(-PHASES_MAX)
      atomicWriteSync(file, JSON.stringify(next, null, 2) + '\n')
      return next
    }, LOCK_WAIT_MS)
  } catch (e) {
    log('warn', 'plan run tally not saved', { path: planPath, error: e instanceof Error ? e.message : String(e) })
    return undefined
  }
}

/** Applies `fn` to the plan's tally, or to a new one when the plan has none, and saves it. */
export function updateTally(planPath: string, now: number, state: SessionState | undefined, fn: (t: RunTally) => RunTally = t => t): RunTally | undefined {
  return saveTally(planPath, old => {
    const next = fn(reconcilePause(old ?? fresh(planPath, now), state, now))
    return { ...next }
  })
}

/** The run waits for the user from now on (`by` says how that showed). */
export function openRunWait(planPath: string, by: WaitBy, now: number): void {
  const t = readTally(planPath)
  if (t !== undefined && t.pausedSince === undefined) saveTally(planPath, old => old && openWait(old, by, now))
}

/** The session works on the run again. */
export function closeRunWait(planPath: string, waker: Waker, now: number): void {
  if (readTally(planPath)?.pausedBy !== undefined) saveTally(planPath, old => old && closeWait(old, waker, now))
}

/** Records that the session was told about its spent budget. */
export function noticeRun(planPath: string, now: number): void {
  saveTally(planPath, old => old && { ...old, noticedAt: now })
}

export function withPhase(t: RunTally, id: string, now: number): RunTally {
  return t.phases.at(-1)?.id === id ? t : { ...t, phases: [...t.phases, { id, at: now }] }
}

export interface BudgetView {
  size: RunSize
  sizeFrom: 'plan' | 'config'
  unchosenLarge?: true
  limits: Budget
  used: { activeMs: number, wallMs: number, pausedMs: number, tasks: number, fullChecks: number, reviews: number, fixRounds?: number, judgeRounds?: number }
  /** Rounds the user granted at a cap; each one is already added to `limits`. */
  grants: number
  startedAt: number
  phases: Array<{ id: string, at: number, ms: number }>
  /** One line per limit the run has passed. */
  over: string[]
  /** The part of `over` that work used up; the rest is a plan with too many tasks, which planning settles. */
  spent: string[]
}

export function budgetView(planPath: string, type: PlanType, info: PlanInfo | undefined, state: SessionState | undefined, now: number): BudgetView {
  // No tally (a plan registered before the budget existed, or a tally that could not be written): the time is not
  // known, so it counts from now rather than from a registration whose pauses were never recorded.
  const t = reconcilePause(readTally(planPath) ?? fresh(planPath, now), state, now)
  const { size, from, unchosenLarge } = sizeOf(info, t)
  const limits = granted(BUDGETS[size], t.grants, t.grantedAt)
  const { activeMs, wallMs, pausedMs } = clockTimes(t, t.startedAt, now)
  const used: BudgetView['used'] = { activeMs, wallMs, pausedMs, tasks: info?.tasks.total ?? 0, fullChecks: t.fullChecks, reviews: t.reviews }
  if (type === 'Build') used.judgeRounds = info?.rounds ?? 0
  else used.fixRounds = info?.iterations ?? 0
  const phases = t.phases.map((p, i) => ({ ...p, ms: Math.max(0, (t.phases[i + 1]?.at ?? now) - p.at) }))
  const planning: string[] = []
  const spent: string[] = []
  if (activeMs > limits.hours * 3_600_000) spent.push(`active time ${duration(activeMs)} is past the ${limits.hours} h of a ${size} run`)
  // The task limit shapes a plan while it is written; fix tasks appended later are part of a fix round, not a new plan.
  if ((state?.plan?.phase ?? 'plan') === 'plan' && used.tasks > limits.tasks) planning.push(`${used.tasks} tasks are more than the ${limits.tasks} of a ${size} run: split the plan, or set a larger size before approval`)
  if (t.fullChecks > limits.fullChecks) spent.push(`${t.fullChecks} full-check runs are more than the ${limits.fullChecks} of a ${size} run (one per wave, one on the final tree)`)
  if (t.reviews > limits.reviews) spent.push(`${t.reviews} review launches are more than the ${limits.reviews} of a ${size} run`)
  if (used.fixRounds !== undefined && used.fixRounds > limits.fixRounds) spent.push(`fix round ${used.fixRounds} is past the ${limits.fixRounds} of a ${size} run`)
  if (used.judgeRounds !== undefined && used.judgeRounds > limits.judgeRounds) spent.push(`judge round ${used.judgeRounds} is past the ${limits.judgeRounds} of a ${size} run`)
  return { size, sizeFrom: from, ...(unchosenLarge === true ? { unchosenLarge } : {}), limits, used, grants: t.grants, startedAt: t.startedAt, phases, over: [...spent, ...planning], spent }
}

/**
 * One grant is one more round, counted from what the run had used when the user granted it: a fix (or judge) round,
 * its final full-check run, one scoped review and half the size's hours.
 */
export function granted(base: Budget, grants: number, at?: GrantBase): Budget {
  if (grants <= 0) return base
  const u = at ?? { activeMs: 0, fullChecks: 0, reviews: 0, loops: 0 }
  return {
    ...base,
    hours: Math.max(base.hours + grants * base.hours / 2, u.activeMs / 3_600_000 + base.hours / 2),
    fullChecks: Math.max(base.fullChecks + grants, u.fullChecks + 1),
    reviews: Math.max(base.reviews + grants, u.reviews + 1),
    fixRounds: Math.max(base.fixRounds + grants, u.loops + 1),
    judgeRounds: Math.max(base.judgeRounds + grants, u.loops + 1),
  }
}

/** The snapshot a grant records. */
export function grantBase(v: BudgetView): GrantBase {
  return { activeMs: v.used.activeMs, fullChecks: v.used.fullChecks, reviews: v.used.reviews, loops: v.used.fixRounds ?? v.used.judgeRounds ?? 0 }
}

export type TreeState = { state: 'unchanged' | 'changed', at: number } | { state: 'unknown', reason: string }

/**
 * A digest of the tree the checks run on, at the cost of the changed files only. Every path git does not ignore
 * enters with a git blob id: the index's id (`git ls-files -s`, so a commit or a staged edit changes it) for a file
 * the working tree leaves as it is, and the id of the working-tree content (`git hash-object`) for a file
 * `git diff-files` reports and for every untracked file. A file git reports only for its timestamps hashes to the
 * index's id again, so it does not count as a change. The plan file is left out: it records the evidence.
 */
const HASH_BATCH = 200

export async function treeFingerprint(dir: string, exclude: readonly string[]): Promise<{ root: string, fingerprint: string } | undefined> {
  const top = await git(dir, ['rev-parse', '--show-toplevel'], { readOnly: true })
  if (!top.ok || top.out === '') return undefined
  const root = top.out
  const real = (p: string): string => { try { return realPath(p) } catch { return p } }
  const skip = new Set(exclude.map(p => relative(real(root), real(p))))
  const [index, dirty, untracked] = await Promise.all([
    git(root, ['ls-files', '-s', '-z'], { readOnly: true }),
    // A permission change moves the ctime, not the content: only size, mtime and inode send a file to be hashed.
    git(root, ['-c', 'core.trustctime=false', 'diff-files', '--name-only', '-z'], { readOnly: true }),
    git(root, ['ls-files', '-z', '--others', '--exclude-standard'], { readOnly: true }),
  ])
  if (!index.ok || !dirty.ok || !untracked.ok) return undefined
  const paths = (out: string): string[] => out.split('\0').filter(p => p !== '' && !skip.has(p))
  const ids = new Map<string, string>()
  for (const entry of paths(index.stdout)) {
    const tab = entry.indexOf('\t')
    const [mode, oid, stage] = entry.slice(0, tab).split(' ')
    const path = entry.slice(tab + 1)
    if (!skip.has(path)) ids.set(path, `${ids.has(path) ? `${ids.get(path)}+` : ''}${mode}:${oid}:${stage}`)
  }
  const reread = [...new Set([...paths(dirty.stdout), ...paths(untracked.stdout)])]
  const files: string[] = []
  for (const p of reread) {
    const abs = join(root, p)
    try {
      if (!statSync(abs).isFile()) { ids.set(p, 'not-a-file'); continue }
      accessSync(abs, constants.R_OK)
      files.push(p)
    } catch (e) {
      ids.set(p, (e as { code?: string }).code === 'ENOENT' ? 'missing' : `unreadable:${statSync(abs, { throwIfNoEntry: false })?.mtimeMs ?? 0}`)
    }
  }
  for (let i = 0; i < files.length; i += HASH_BATCH) {
    const batch = files.slice(i, i + HASH_BATCH)
    const hashed = await git(root, ['hash-object', '--', ...batch], { readOnly: true })
    const out = hashed.stdout.split('\n').filter(l => l !== '')
    if (!hashed.ok || out.length !== batch.length) return undefined
    batch.forEach((p, k) => {
      const old = ids.get(p)
      ids.set(p, `${old !== undefined && /^\d/.test(old) ? old.split(':')[0] : 'new'}:${out[k]}:0`)
    })
  }
  const h = createHash('sha256')
  for (const p of [...ids.keys()].sort()) h.update(`${p}\0${ids.get(p)}\n`)
  return { root, fingerprint: h.digest('hex') }
}

/** Whether the tree still is the one the last full-check run proved. */
export async function treeState(planPath: string): Promise<TreeState> {
  const fc = readTally(planPath)?.lastFullCheck
  if (fc === undefined) return { state: 'unknown', reason: 'no full-check run is recorded' }
  const now = await treeFingerprint(fc.dir, [planPath])
  if (now === undefined) return { state: 'unknown', reason: `the checked folder ${fc.dir} is gone or not a git checkout` }
  return { state: now.fingerprint === fc.fingerprint ? 'unchanged' : 'changed', at: fc.at }
}

export function treeLine(t: TreeState): string {
  if (t.state === 'unknown') return `Tree: not proven (${t.reason})`
  const at = new Date(t.at).toISOString().slice(0, 16).replace('T', ' ')
  return t.state === 'unchanged'
    ? `Tree: unchanged since the full-check run of ${at} UTC; that run stands`
    : `Tree: changed since the full-check run of ${at} UTC; run the full checks once more and record them with 'buracle plan budget --full-check'`
}

export const TREE_CHANGED = "the tree changed after the last full-check run, so that run no longer proves it: run the full checks (and the deferred long checks) once more on the final tree and record them with 'buracle plan budget --full-check'"

/** The loop counter has reached its cap: one more failing verification or judge pass is a hand-back, not a new round. */
export function loopCapReached(v: BudgetView): boolean {
  if (v.used.fixRounds !== undefined) return v.used.fixRounds >= v.limits.fixRounds
  return (v.used.judgeRounds ?? 0) >= v.limits.judgeRounds
}

export function duration(ms: number): string {
  const min = Math.round(ms / 60_000)
  if (min < 60) return `${min}m`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, '0')}m`
}

export const BUDGET_HANDBACK = 'finish the step in progress and hand back instead of another round: list the open gaps, then `buracle plan pause --kind decision --reason "budget: <what is open>"` and ask the user (more time / accept the gaps / stop)'

export function budgetLines(v: BudgetView): string[] {
  const loop = v.used.fixRounds !== undefined ? `fix rounds ${v.used.fixRounds}/${v.limits.fixRounds}` : `judge rounds ${v.used.judgeRounds ?? 0}/${v.limits.judgeRounds}`
  const lines = [
    `Budget: ${v.size}${v.sizeFrom === 'config' ? ' (plan.size)' : ''}${v.grants > 0 ? ` + ${v.grants} granted round${v.grants > 1 ? 's' : ''}` : ''} · active ${duration(v.used.activeMs)} of ${v.limits.hours}h (wall ${duration(v.used.wallMs)}, waiting for the user ${duration(v.used.pausedMs)}) · tasks ${v.used.tasks}/${v.limits.tasks} · full checks ${v.used.fullChecks}/${v.limits.fullChecks} · reviews ${v.used.reviews}/${v.limits.reviews} · ${loop}`,
  ]
  if (v.phases.length > 0) lines.push(`Phases: ${v.phases.map(p => `${p.id} ${duration(p.ms)}`).join(' · ')}`)
  return lines
}

export function budgetWarnings(v: BudgetView): string[] {
  return [...(v.unchosenLarge === true ? [`budget: ${LARGE_UNCHOSEN}`] : []), ...v.over.map(o => `budget: ${o}; ${BUDGET_HANDBACK}`)]
}

export function budgetJson(v: BudgetView): Record<string, unknown> {
  return { size: v.size, sizeFrom: v.sizeFrom, limits: v.limits, used: v.used, grants: v.grants, startedAt: v.startedAt, phases: v.phases, over: v.over }
}

import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import type { PlanType } from '../core/plan/format'
import type { SessionState } from '../core/plan/state'
import { loadConfigSync } from '../engine/config'
import { atomicWriteSync, readJsonSafeSync } from '../engine/fsx'
import { log } from '../engine/log'
import { stateDir } from '../engine/paths'
import { normalizeSize, type PlanInfo, type RunSize } from './plan-file'

/**
 * The run budget of plan-build and goal-build. A plan picks its size at planning time (frontmatter `size:`, else
 * `plan.size`); the size sets the limits below. The run tally (`state/plan-runs/<id>.json`, keyed by the plan path, so
 * it survives a new session) records when the run started, the phases it entered, the time it spent paused, the
 * full-check runs and the review launches. Limits only warn: the way out of a spent budget is the existing pause.
 */
export interface Budget {
  /** Active hours: wall time since registration, minus the time the run was paused. */
  hours: number
  tasks: number
  waves: number
  /** Full suite, type check and build together: once per wave, once on the final tree, once after a merge onto a moved base. */
  fullChecks: number
  /** Review launches (`buracle plan review start`), second opinions not counted. */
  reviews: number
  /** plan-build loops from verify back to implement (`iterations`). */
  fixRounds: number
  /** goal-build judge rounds (`rounds`). */
  judgeRounds: number
}

export const BUDGETS: Readonly<Record<RunSize, Budget>> = {
  small: { hours: 2, tasks: 6, waves: 1, fullChecks: 3, reviews: 2, fixRounds: 1, judgeRounds: 2 },
  standard: { hours: 6, tasks: 16, waves: 3, fullChecks: 5, reviews: 3, fixRounds: 1, judgeRounds: 3 },
  large: { hours: 12, tasks: 30, waves: 5, fullChecks: 7, reviews: 4, fixRounds: 2, judgeRounds: 4 },
}

export interface RunTally {
  v: 1
  path: string
  startedAt: number
  phases: Array<{ id: string, at: number }>
  fullChecks: number
  reviews: number
  pausedMs: number
  pausedSince?: number
}

const PHASES_MAX = 60

export function defaultSize(): RunSize {
  try { return normalizeSize(loadConfigSync().config.plan.size) ?? 'standard' } catch { return 'standard' }
}

export function sizeOf(info: Pick<PlanInfo, 'size'> | undefined): { size: RunSize, from: 'plan' | 'config' } {
  return info?.size !== undefined ? { size: info.size, from: 'plan' } : { size: defaultSize(), from: 'config' }
}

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
  const t: RunTally = { v: 1, path: resolve(planPath), startedAt: o['startedAt'], phases, fullChecks: count(o['fullChecks']), reviews: count(o['reviews']), pausedMs: count(o['pausedMs']) }
  if (typeof o['pausedSince'] === 'number') t.pausedSince = o['pausedSince']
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
  return { v: 1, path: resolve(planPath), startedAt: now, phases: [], fullChecks: 0, reviews: 0, pausedMs: 0 }
}

/** Closes or opens the paused stretch from the session's interaction: a resume sets `interaction.since` to its time. */
export function reconcilePause(t: RunTally, state: SessionState | undefined): RunTally {
  const i = state?.interaction
  if (i?.state === 'paused') return t.pausedSince === undefined ? { ...t, pausedSince: i.since } : t
  if (t.pausedSince === undefined) return t
  const { pausedSince, ...rest } = t
  const ended = i?.state === 'running' && i.since >= pausedSince ? i.since : pausedSince
  return { ...rest, pausedMs: t.pausedMs + (ended - pausedSince) }
}

/** Applies `fn` to the plan's tally and saves it; best effort, so a failing write never fails the command. */
export function updateTally(planPath: string, now: number, state: SessionState | undefined, fn: (t: RunTally) => RunTally = t => t): RunTally | undefined {
  try {
    const next = fn(reconcilePause(readTally(planPath) ?? fresh(planPath, now), state))
    next.phases = next.phases.slice(-PHASES_MAX)
    atomicWriteSync(tallyFile(planPath), JSON.stringify(next, null, 2) + '\n')
    return next
  } catch (e) {
    log('warn', 'plan run tally not saved', { path: planPath, error: e instanceof Error ? e.message : String(e) })
    return undefined
  }
}

export function withPhase(t: RunTally, id: string, now: number): RunTally {
  return t.phases.at(-1)?.id === id ? t : { ...t, phases: [...t.phases, { id, at: now }] }
}

export interface BudgetView {
  size: RunSize
  sizeFrom: 'plan' | 'config'
  limits: Budget
  used: { activeMs: number, wallMs: number, pausedMs: number, tasks: number, fullChecks: number, reviews: number, fixRounds?: number, judgeRounds?: number }
  startedAt: number
  phases: Array<{ id: string, at: number, ms: number }>
  /** One line per limit the run has passed. */
  over: string[]
}

export function budgetView(planPath: string, type: PlanType, info: PlanInfo | undefined, state: SessionState | undefined, now: number): BudgetView {
  const { size, from } = sizeOf(info)
  const limits = BUDGETS[size]
  // No tally (a plan registered before the budget existed, or a tally that could not be written): the time is not
  // known, so it counts from now rather than from a registration whose pauses were never recorded.
  const t = reconcilePause(readTally(planPath) ?? fresh(planPath, now), state)
  const pausedMs = t.pausedMs + (t.pausedSince !== undefined ? Math.max(0, now - t.pausedSince) : 0)
  const wallMs = Math.max(0, now - t.startedAt)
  const activeMs = Math.max(0, wallMs - pausedMs)
  const used: BudgetView['used'] = { activeMs, wallMs, pausedMs, tasks: info?.tasks.total ?? 0, fullChecks: t.fullChecks, reviews: t.reviews }
  if (type === 'Build') used.judgeRounds = info?.rounds ?? 0
  else used.fixRounds = info?.iterations ?? 0
  const phases = t.phases.map((p, i) => ({ ...p, ms: Math.max(0, (t.phases[i + 1]?.at ?? now) - p.at) }))
  const over: string[] = []
  if (activeMs > limits.hours * 3_600_000) over.push(`active time ${duration(activeMs)} is past the ${limits.hours} h of a ${size} run`)
  if (used.tasks > limits.tasks) over.push(`${used.tasks} tasks are more than the ${limits.tasks} of a ${size} run: split the plan, or set a larger size before approval`)
  if (t.fullChecks > limits.fullChecks) over.push(`${t.fullChecks} full-check runs are more than the ${limits.fullChecks} of a ${size} run (one per wave, one on the final tree)`)
  if (t.reviews > limits.reviews) over.push(`${t.reviews} review launches are more than the ${limits.reviews} of a ${size} run`)
  if (used.fixRounds !== undefined && used.fixRounds > limits.fixRounds) over.push(`fix round ${used.fixRounds} is past the ${limits.fixRounds} of a ${size} run`)
  if (used.judgeRounds !== undefined && used.judgeRounds > limits.judgeRounds) over.push(`judge round ${used.judgeRounds} is past the ${limits.judgeRounds} of a ${size} run`)
  return { size, sizeFrom: from, limits, used, startedAt: t.startedAt, phases, over }
}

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
    `Budget: ${v.size}${v.sizeFrom === 'config' ? ' (plan.size)' : ''} · active ${duration(v.used.activeMs)} of ${v.limits.hours}h (wall ${duration(v.used.wallMs)}, paused ${duration(v.used.pausedMs)}) · tasks ${v.used.tasks}/${v.limits.tasks} · full checks ${v.used.fullChecks}/${v.limits.fullChecks} · reviews ${v.used.reviews}/${v.limits.reviews} · ${loop}`,
  ]
  if (v.phases.length > 0) lines.push(`Phases: ${v.phases.map(p => `${p.id} ${duration(p.ms)}`).join(' · ')}`)
  return lines
}

export function budgetWarnings(v: BudgetView): string[] {
  return v.over.map(o => `budget: ${o}; ${BUDGET_HANDBACK}`)
}

export function budgetJson(v: BudgetView): Record<string, unknown> {
  return { size: v.size, sizeFrom: v.sizeFrom, limits: v.limits, used: v.used, startedAt: v.startedAt, phases: v.phases, over: v.over }
}

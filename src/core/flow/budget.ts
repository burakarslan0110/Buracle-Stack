import { clockTimes, closeWait, openWait, parseClock, type ClockTimes, type RunClock, type WaitBy, type Waker } from '../plan/clock'
import type { FlowEntry, FlowRecord } from './record'

/**
 * The budget of a workflow that runs without a plan file. plan-build and goal-build have theirs in
 * `src/core/plan/budget.ts`, measured against the plan's tally; this one is measured on the flow record's entry.
 */
export interface FlowBudget {
  /** Active hours: wall time since the start, minus the time the run waited for the user. A wait for workers counts. */
  hours: number
  /** Reviewer launches, wherever the reviewer runs: a subagent, a worker, another terminal or another model. */
  reviews: number
  /** Rounds of fixes after the review or after a failed final check. */
  fixRounds: number
  /** Measurements and test runs of more than about ten minutes. */
  longRuns: number
}

export const FLOW_BUDGETS: Readonly<Record<string, FlowBudget>> = {
  bugfix: { hours: 2, reviews: 1, fixRounds: 1, longRuns: 2 },
}

export const FLOW_COUNTS = ['reviews', 'fixRounds', 'longRuns'] as const
export type FlowCount = typeof FLOW_COUNTS[number]

const COUNT_LABEL: Readonly<Record<FlowCount, readonly [one: string, many: string]>> = {
  reviews: ['review', 'reviews'],
  fixRounds: ['fix round', 'fix rounds'],
  longRuns: ['long run', 'long runs'],
}

export interface FlowUsage extends RunClock {
  reviews: number
  fixRounds: number
  longRuns: number
  /** Rounds the user agreed to at a limit (`buracle flow budget --grant`). */
  grants: number
  /** What the run had used at the last grant: a granted round counts from there. */
  grantedAt?: { activeMs: number, reviews: number, fixRounds: number, longRuns: number }
  /** When the session was last told that the budget is spent. */
  noticedAt?: number
}

export interface FlowBudgetView {
  workflow: string
  limits: FlowBudget
  used: ClockTimes & Record<FlowCount, number>
  grants: number
  /** One line per limit the run has passed. */
  over: string[]
}

export const FLOW_HANDBACK = 'finish the step in progress and hand back instead of another round: say what is proven, list every open point, and ask the user (one more round / accept the open points / stop). `buracle flow budget --grant` records one more round they agreed to'

function whole(x: unknown): number {
  return typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0
}

export function freshUsage(): FlowUsage {
  return { pausedMs: 0, reviews: 0, fixRounds: 0, longRuns: 0, grants: 0 }
}

export function parseUsage(raw: unknown): FlowUsage | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  const u: FlowUsage = { ...parseClock(o), reviews: whole(o['reviews']), fixRounds: whole(o['fixRounds']), longRuns: whole(o['longRuns']), grants: whole(o['grants']) }
  const at = o['grantedAt']
  if (at !== null && typeof at === 'object') {
    const g = at as Record<string, unknown>
    u.grantedAt = { activeMs: whole(g['activeMs']), reviews: whole(g['reviews']), fixRounds: whole(g['fixRounds']), longRuns: whole(g['longRuns']) }
  }
  if (typeof o['noticedAt'] === 'number' && Number.isFinite(o['noticedAt'])) u.noticedAt = o['noticedAt']
  return u
}

/** The innermost running workflow that has a budget; a skill it loaded (research inside a bugfix) runs on its clock. */
export function budgetedFlow(rec: FlowRecord | undefined): FlowEntry | undefined {
  return rec?.stack.findLast(e => e.ended === undefined && FLOW_BUDGETS[e.workflow] !== undefined)
}

function limitsOf(base: FlowBudget, u: FlowUsage): FlowBudget {
  if (u.grants <= 0) return base
  const at = u.grantedAt ?? { activeMs: 0, reviews: 0, fixRounds: 0, longRuns: 0 }
  return {
    hours: Math.max(base.hours + u.grants * base.hours / 2, at.activeMs / 3_600_000 + base.hours / 2),
    reviews: Math.max(base.reviews + u.grants, at.reviews + 1),
    fixRounds: Math.max(base.fixRounds + u.grants, at.fixRounds + 1),
    longRuns: Math.max(base.longRuns + u.grants, at.longRuns + 1),
  }
}

function hoursText(ms: number): string {
  const min = Math.round(ms / 60_000)
  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 === 0 ? '' : `${String(min % 60).padStart(2, '0')}m`}`
}

export function flowBudgetView(e: FlowEntry | undefined, now: number): FlowBudgetView | undefined {
  const base = e !== undefined ? FLOW_BUDGETS[e.workflow] : undefined
  if (e === undefined || base === undefined) return undefined
  const u = e.usage ?? freshUsage()
  const limits = limitsOf(base, u)
  const times = clockTimes(u, e.startedAt, e.ended?.at ?? now)
  const over = times.activeMs > limits.hours * 3_600_000 ? [`active time ${hoursText(times.activeMs)} is past the ${hoursText(limits.hours * 3_600_000)} of a ${e.workflow} run`] : []
  return { workflow: e.workflow, limits, used: { ...times, reviews: u.reviews, fixRounds: u.fixRounds, longRuns: u.longRuns }, grants: u.grants, over }
}

export function flowBudgetLine(v: FlowBudgetView): string {
  const counts = FLOW_COUNTS.map(c => `${COUNT_LABEL[c][1]} ${v.used[c]}/${v.limits[c]}`).join(' · ')
  const granted = v.grants > 0 ? ` + ${v.grants} granted round${v.grants > 1 ? 's' : ''}` : ''
  return `Budget: ${v.workflow}${granted} · active ${hoursText(v.used.activeMs)} of ${hoursText(v.limits.hours * 3_600_000)} (wall ${hoursText(v.used.wallMs)}, waiting for the user ${hoursText(v.used.pausedMs)}) · ${counts}`
}

/** The usage with one more review, fix round or long run, or why the budget does not allow it. */
export function countUsage(e: FlowEntry, what: FlowCount, now: number): { usage: FlowUsage } | { refused: string } {
  const v = flowBudgetView(e, now)
  const u = e.usage ?? freshUsage()
  if (v === undefined) return { usage: u }
  const [one, many] = COUNT_LABEL[what]
  const max = v.limits[what]
  if (u[what] >= max) return { refused: `this ${e.workflow} has used its ${max === 1 ? one : `${max} ${many}`}: ${FLOW_HANDBACK}` }
  // The review is what makes a finished fix fit to hand back, so a spent clock refuses only the work after it.
  if (what !== 'reviews' && v.over.length > 0) return { refused: `${v.over.join('; ')}, so no ${one} starts: ${FLOW_HANDBACK}` }
  return { usage: { ...u, [what]: u[what] + 1 } }
}

export function grantUsage(e: FlowEntry, now: number): FlowUsage {
  const { noticedAt: _drop, ...u } = e.usage ?? freshUsage()
  const v = flowBudgetView(e, now)
  return { ...u, grants: u.grants + 1, grantedAt: { activeMs: v?.used.activeMs ?? 0, reviews: u.reviews, fixRounds: u.fixRounds, longRuns: u.longRuns } }
}

/** The record with `usage` on its budgeted entry; the same record when nothing changed. */
export function withUsage(rec: FlowRecord, e: FlowEntry, usage: FlowUsage): FlowRecord {
  return usage === e.usage ? rec : { ...rec, stack: rec.stack.map(x => (x === e ? { ...x, usage } : x)) }
}

export function openFlowWait(rec: FlowRecord, by: WaitBy, now: number): FlowRecord {
  const e = budgetedFlow(rec)
  return e === undefined ? rec : withUsage(rec, e, openWait(e.usage ?? freshUsage(), by, now))
}

export function closeFlowWait(rec: FlowRecord, waker: Waker, now: number): FlowRecord {
  const e = budgetedFlow(rec)
  return e?.usage === undefined ? rec : withUsage(rec, e, closeWait(e.usage, waker, now))
}

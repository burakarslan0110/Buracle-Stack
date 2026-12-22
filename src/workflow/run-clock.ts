import type { Harness } from '../core/events'
import { closeFlowWait, FLOW_HANDBACK, budgetedFlow, flowBudgetView, freshUsage, openFlowWait, withUsage } from '../core/flow/budget'
import type { FlowRecord } from '../core/flow/record'
import type { WaitBy, Waker } from '../core/plan/clock'
import { isPlanFinished, type SessionState } from '../core/plan/state'
import { changeFlow, readFlow } from './flow'
import { BUDGET_HANDBACK, budgetView, closeRunWait, noticeRun, openRunWait, readTally } from './plan-budget'
import { readPlanFile } from './plan-file'
import { loadState } from './session-store'

/**
 * What the hooks tell the clocks of a session: its plan run (`plan-budget.ts`) and a workflow that has a budget
 * without a plan (`core/flow/budget.ts`). The rules for what counts as active time are in `core/plan/clock.ts`.
 */

/** A spent budget is named again after this long, because one line gets lost in a long run or a compaction. */
export const NOTICE_AGAIN_MS = 30 * 60_000

type Plan = NonNullable<SessionState['plan']>

function runningPlan(h: Harness, sid: string): { plan: Plan, state: SessionState } | undefined {
  const state = loadState(h, sid)
  const plan = state.plan
  return plan === undefined || plan.type === 'Plan' || isPlanFinished(state) ? undefined : { plan, state }
}

function onFlow(h: Harness, sid: string, fn: (rec: FlowRecord) => FlowRecord): void {
  if (budgetedFlow(readFlow(h, sid)) !== undefined) changeFlow(h, sid, rec => rec && fn(rec))
}

/** The session waits for the user from now on: its turn ended, it asked with the question tool, or it closed. */
export function noteUserWait(h: Harness, sid: string, by: WaitBy, now: number): void {
  const run = runningPlan(h, sid)
  if (run !== undefined) openRunWait(run.plan.path, by, now)
  onFlow(h, sid, rec => openFlowWait(rec, by, now))
}

/** The session works again. */
export function noteActivity(h: Harness, sid: string, waker: Waker, now: number): void {
  const run = runningPlan(h, sid)
  if (run !== undefined) closeRunWait(run.plan.path, waker, now)
  onFlow(h, sid, rec => closeFlowWait(rec, waker, now))
}

function due(noticedAt: number | undefined, now: number): boolean {
  return noticedAt === undefined || now - noticedAt >= NOTICE_AGAIN_MS
}

/**
 * The budget a running turn has spent, for the next tool call's context. The stop guard says it only when a turn ends,
 * so a long turn, or a run whose turns end in a pause, would never hear it.
 */
export function spentBudgetNotice(h: Harness, sid: string, now: number): string | undefined {
  const run = runningPlan(h, sid)
  if (run !== undefined && run.state.interaction?.state !== 'paused' && due(readTally(run.plan.path)?.noticedAt, now)) {
    const r = readPlanFile(run.plan.path)
    const v = budgetView(run.plan.path, run.plan.type, r.ok ? r.info : undefined, run.state, now)
    if (v.spent.length > 0) {
      noticeRun(run.plan.path, now)
      return `Buracle Stack: the run budget of this ${v.size} plan is used (${v.spent.join('; ')}): ${BUDGET_HANDBACK}.`
    }
  }
  const entry = budgetedFlow(readFlow(h, sid))
  const v = flowBudgetView(entry, now)
  if (entry === undefined || v === undefined || v.over.length === 0 || !due(entry.usage?.noticedAt, now)) return undefined
  changeFlow(h, sid, rec => {
    const e = budgetedFlow(rec)
    return rec !== undefined && e !== undefined ? withUsage(rec, e, { ...(e.usage ?? freshUsage()), noticedAt: now }) : rec
  })
  return `Buracle Stack: the budget of this ${v.workflow} is used (${v.over.join('; ')}): ${FLOW_HANDBACK}. If the ${v.workflow} is over already, run \`buracle flow end\`.`
}

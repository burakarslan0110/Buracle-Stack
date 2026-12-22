import { resolve } from 'node:path'
import type { StopDecision, StopInput } from '../../../core/events'
import { asksUserQuestion, type PlanDoc, type SessionState, type StopGuardResult, type StopWhy } from '../../../core/plan/state'
import { coordinatorLine, orchestration, waitsOnWorkers, type Orchestration } from '../../../core/policy/orchestrator'
import { readTextSync } from '../../../engine/fsx'
import { loadLedger, updateLedger } from '../../../workflow/ledger'
import { BUDGET_HANDBACK, budgetView, notePauseChange } from '../../../workflow/plan-budget'
import { readPlanFile } from '../../../workflow/plan-file'
import { noteUserWait } from '../../../workflow/run-clock'
import { loadState, updateState } from '../../../workflow/session-store'
import { assetsOptions, startLinkRun } from '../project-assets'
import { readWorkspace, type PipelineDeps } from './types'

export interface StopPorts {
  /** Whether the session is read-only (plan mode); asked once a plan is known to be registered. */
  readOnly(): boolean | Promise<boolean>
  /** The note for a stop the guard lets through; it runs before the audit. */
  stopNotice?(result: StopGuardResult, before: SessionState): string | undefined | Promise<string | undefined>
}

export interface StopResult {
  decision: StopDecision
  /** Which step blocked the stop. */
  blockedBy?: 'guard' | 'audit'
  /** Why the guard let the stop through; absent when it blocked or failed. */
  why?: StopWhy
  notice?: string
  /** The guard failed and the stop was allowed. */
  failed?: boolean
}

interface Guard { result?: StopGuardResult, before?: SessionState, why?: StopWhy, failed?: boolean }

export function turnAuditReason(d: Pick<PipelineDeps, 'harness' | 'core'>, sid: string): string | undefined {
  if (d.core.turnAudit(loadLedger(d.harness, sid)).action !== 'block') return undefined
  let reason: string | undefined
  updateLedger(d.harness, sid, l => {
    const again = d.core.turnAudit(l)
    if (again.action !== 'block') return l
    reason = again.reason
    return d.core.ledgerAudited(l, again)
  })
  return reason
}

async function guard(input: StopInput, d: PipelineDeps & StopPorts): Promise<Guard> {
  const { harness: H, sessionId: sid, cwd } = input
  if (loadState(H, sid).plan === undefined) return { why: 'no-plan' }
  const { subagent: _subagent, ...stop }: StopInput = input
  if (await d.step('read-only mode', false, () => d.readOnly())) stop.readOnly = true
  const planDoc = (s: SessionState): PlanDoc | undefined => {
    if (s.plan === undefined) return undefined
    const text = s.plan.path === '' ? undefined : readTextSync(resolve(cwd === '' ? '/' : cwd, s.plan.path))
    if (text === undefined || !text.ok) return { exists: false, findings: [] }
    return { exists: true, findings: s.plan.phase === 'plan' ? d.core.validatePlan(text.value) : [], text: text.value }
  }
  const g: Guard = {}
  const after = updateState(H, sid, s => {
    g.before = s
    g.result = d.core.stopGuardVerdict(s, stop, d.ctx.config.plan, planDoc(s))
    g.why = g.result.why
    return g.result.next
  })
  notePauseChange(g.before, after, input.now)
  return g
}

/** A spent run budget changes what the guard asks for: no further round, a hand-back through the existing pause. */
export function budgetSpentNote(state: SessionState | undefined, now: number): string | undefined {
  const p = state?.plan
  if (p === undefined || p.type === 'Plan') return undefined
  const r = readPlanFile(p.path)
  const v = budgetView(p.path, p.type, r.ok ? r.info : undefined, state, now)
  if (v.over.length === 0) return undefined
  return `Buracle Stack: the run budget of this ${v.size} plan is used (${v.over.join('; ')}): ${BUDGET_HANDBACK}.`
}

/**
 * An orchestrated session whose last message reports a wait for its workers: the orchestrator wakes it when they
 * report, so the stop counts as a wait for background work (the stop guard lets it through, as for subagents).
 */
function orchestratedInput(input: StopInput, orch: Orchestration | undefined): StopInput {
  if (orch === undefined || input.backgroundWait === true || !waitsOnWorkers(input.lastMessage)) return input
  return { ...input, backgroundWait: true }
}

/**
 * The turn is over: from here the run waits for the user, unless it waits for work that goes on (a background task, a
 * subagent, the workers). A pause keeps its own time, and a turn that finished work wakes was no wait for the user.
 */
function noteTurnEnd(input: StopInput, why: StopWhy | undefined): void {
  if (why === 'paused' || input.backgroundWait === true) return
  noteUserWait(input.harness, input.sessionId, asksUserQuestion(input.lastMessage) ? 'question' : 'turn', input.now)
}

/** A hold in an orchestrated session ends with where a question goes; the lead's own session (role lead) keeps the plain text. */
function orchestratedBlock(decision: StopDecision, orch: Orchestration | undefined): StopDecision {
  if (orch === undefined || orch.role === 'lead' || decision.action !== 'block') return decision
  return { ...decision, reason: `${decision.reason} ${coordinatorLine(orch.role)}` }
}

/**
 * stop: the project's link run (H28), the stop guard (H08, H11) and, for a stop it lets through, the turn audit
 * (H23) and the run's clock (H25). A guard that fails lets the stop through. The audit never forces a round when the host already continues
 * the turn (`hookActive`) or an orchestrator runs the session (`orchestration`): such a host takes the end of the
 * turn as the session's signal. In an orchestrated session the guard counts a reported wait for workers as a
 * background wait and ends each hold with where a question goes. A marked lane worker (`BURACLE_ORCHESTRATED=worker`)
 * owns no plan state, cannot pause (H01) and is never held: its turn end is its report.
 */
export async function stop(input: StopInput, d: PipelineDeps & StopPorts): Promise<StopResult> {
  const { sessionId: sid, now } = input
  const sub = input.subagent === true
  if (!sub) await d.step('H28 project assets', false, () => startLinkRun(readWorkspace(d.ctx, d.harness, sid)?.root, assetsOptions(now, d.assetsSpawn)))
  const orch = orchestration(d.hostEnv ?? d.env)
  const worker = orch?.role === 'worker'
  const seen = orchestratedInput(input, orch)
  const g = worker && !sub ? { why: 'disabled' as const } : await d.step('stop guard', { failed: true } as Guard, () => guard(seen, d))
  if (g.failed === true) return { decision: { action: 'allow' }, failed: true }
  if (g.result?.decision.action === 'block') {
    const spent = await d.step('plan budget', undefined as string | undefined, () => budgetSpentNote(g.result?.next, now))
    const decision = spent !== undefined && g.result.decision.action === 'block' ? { ...g.result.decision, reason: `${g.result.decision.reason}\n\n${spent}` } : g.result.decision
    return { decision: orchestratedBlock(decision, orch), blockedBy: 'guard' }
  }
  const out: StopResult = { decision: { action: 'allow' } }
  if (g.why !== undefined) out.why = g.why
  const notice = g.result !== undefined && g.before !== undefined ? await d.stopNotice?.(g.result, g.before) : undefined
  if (notice !== undefined) out.notice = notice
  const leaveTurnEnd = input.hookActive === true || orch !== undefined
  if (!sub && !leaveTurnEnd && d.core.routeAuditAllowed(g.why, d.ctx.config.routing.strictness)) {
    const reason = await d.step('H23 route.audit', undefined as string | undefined, () => turnAuditReason(d, sid))
    if (reason !== undefined) { out.decision = { action: 'block', reason, hook: 'H23' }; out.blockedBy = 'audit' }
  }
  if (!sub && !worker && out.decision.action === 'allow') await d.step('H25 run clock', undefined, () => { noteTurnEnd(seen, g.why) })
  return out
}

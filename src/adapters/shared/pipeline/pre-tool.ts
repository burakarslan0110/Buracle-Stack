import { join } from 'node:path'
import { catalogSkills } from '../../../core/catalog'
import type { HookId, ToolCall } from '../../../core/events'
import { harnessProfile } from '../../../core/harness/index'
import type { BashGuardOptions } from '../../../core/policy/bash-guard'
import { mcpWritePaths } from '../../../core/policy/mcp-paths'
import { coordinatorLine, laneWorker } from '../../../core/policy/orchestrator'
import type { McpHealth } from '../../../core/policy/routing'
import { compileDomain, domainCallText, domainsForCall, domainState, type CompiledSkill, type CompiledTriggers } from '../../../core/policy/skill-router'
import { laneStateDenial } from '../../../core/policy/subagent-guard'
import { markDomainNamed, type ReminderContext, type ReminderResult, type UsageLedger } from '../../../core/policy/usage'
import type { WriteGuardContext } from '../../../core/policy/write-guard'
import { log } from '../../../engine/log'
import { updateLedger } from '../../../workflow/ledger'
import { notePauseChange } from '../../../workflow/plan-budget'
import { noteActivity, noteUserWait, spentBudgetNotice } from '../../../workflow/run-clock'
import { loadState, updateState } from '../../../workflow/session-store'
import type { AdapterContext } from '../../registry'
import { consentGate } from '../consent-store'
import { earlyEdit } from '../plan-mode'
import { realWriteTarget } from '../realpath'
import { buracleRepoFor } from '../repo'
import { selfPaths } from '../self-paths'
import { CONFIG_PARSERS } from '../write-content'
import { mcpHealth, routingPolicy, workspaceFacts } from './health'
import { denyReason, guardFailed, readWorkspace, type PipelineDeps } from './types'

export interface PreToolInput {
  call: ToolCall
  now: number
  subagent: boolean
  /** Guards only (a payload without a session): stop after the denials. */
  guardsOnly?: boolean
  /** Whether the usage reminders (H24) count and judge this call; their verdict, where the harness ran them at an earlier event of the same call. */
  usage: boolean | UsageVerdict
  /** The files the call edits, for the early-edit note; absent when it is no edit. */
  edits?: readonly string[]
  /** A question tool that does not wait for the answer: the plan pauses instead. */
  asyncQuestion?: boolean
}

export interface UsageVerdict {
  deny?: string
  context?: string
  /** The domain skills `context` names, recorded as named in this ledger once the context reaches the model. */
  named?: { ledgerId: string, ids: string[] }
}

export type PreToolDecision =
  /** `reason` is the finished text, `Buracle Stack Hxx: …`. */
  | { action: 'deny', reason: string, hook: HookId }
  | { action: 'allow', context: string[], held?: { command: string, reason: string } }

export interface WriteTargets {
  paths: string[]
  /** The text each file gets, as far as the call shows it. */
  contents(guard: WriteGuardContext): NonNullable<WriteGuardContext['contents']>
}

/** What the usage reminders judge: the call as they see it, whose ledger counts it, and the servers that are up. */
export interface UsagePlan extends Pick<ReminderContext, 'available' | 'edits' | 'pathRules'> { call: ToolCall, ledgerId: string }

export interface PreToolPorts {
  /** A shell denial only this harness has, after the bash guard. */
  shellDenial?(command: string): Promise<string | undefined>
  /** True when the harness can ask the user about a held command itself; the call then goes on. */
  holdConsent?(command: string, reason: string): Promise<boolean>
  /** The files the call writes; undefined when it writes none the guard reads from the call. */
  writeTargets(call: ToolCall): WriteTargets | { deny: string } | undefined
  /** The MCP servers the harness's own settings turn off; read only for the calls whose route depends on them. */
  nativeOff(): string[]
  usage(call: ToolCall, health: McpHealth): UsagePlan | undefined
  usageDone?(plan: UsagePlan): void | Promise<void>
}

type Guarded = Pick<PipelineDeps, 'ctx' | 'realpath'>

export function bashOptions(ctx: AdapterContext, cwd: string, realpath: (p: string) => string | undefined = realWriteTarget): BashGuardOptions {
  return {
    ...ctx.config.guards.bash, home: ctx.paths.home(), selfPaths: selfPaths(ctx.config.repo, ctx.paths), cwd,
    vault: ctx.paths.oldVaultRoot(), protect: ctx.config.guards.write.protect, realpath,
  }
}

function repoOf(d: Guarded & Pick<PipelineDeps, 'buracleRepo'>, cwd: string): Promise<string | undefined> {
  const { ctx } = d
  return d.buracleRepo !== undefined ? d.buracleRepo(cwd, ctx) : buracleRepoFor(cwd, { known: [ctx.repoRoot, ctx.config.repo], home: ctx.paths.home() })
}

export async function writeGuardContext(d: Guarded & Pick<PipelineDeps, 'step' | 'buracleRepo'>, cwd: string): Promise<WriteGuardContext> {
  const { ctx } = d
  const repo = await d.step('H02 buracleRepo', undefined as string | undefined, () => repoOf(d, cwd))
  return {
    cwd, home: ctx.paths.home(), vault: ctx.paths.oldVaultRoot(), protect: ctx.config.guards.write.protect, realpath: d.realpath ?? realWriteTarget,
    selfPaths: selfPaths(ctx.config.repo, ctx.paths), parsers: CONFIG_PARSERS, ...(repo !== undefined ? { buracleRepo: repo } : {}),
  }
}

const domainCache = new WeakMap<object, Pick<CompiledTriggers, 'skills'>>()

/** The domain skills of the skill catalog (the host's own, or the canonical skill list), compiled once per list. */
function domainSkills(d: Pick<PipelineDeps, 'ctx' | 'skills'>): Pick<CompiledTriggers, 'skills'> | undefined {
  const list = Array.isArray(d.skills) ? d.skills : d.ctx.canonical?.skills
  if (!Array.isArray(list)) return undefined
  let c = domainCache.get(list)
  if (c === undefined) {
    const skills: CompiledSkill[] = []
    for (const s of Array.isArray(d.skills) ? d.skills : catalogSkills(d.ctx.canonical.skills)) {
      const domain = compileDomain(s)
      if (domain !== undefined) skills.push({ id: s.id, explicit: false, userInvocable: s.userInvocable, short: '', domain })
    }
    c = { skills }
    domainCache.set(list, c)
  }
  return c
}

/**
 * The domain-skill file signal (H24): an edit of a file of a domain skill's work, or a second such file read in one
 * turn, names the skill once per session. Never for a subagent, and never while `skills.autoload` is off.
 */
function domainStep(l: UsageLedger, call: ToolCall, d: PipelineDeps, facts: ReminderContext['facts']): { ids: string[], text: string } | undefined {
  const state = domainState(l, d.ctx.config.skills?.autoload)
  if (state === undefined) return undefined
  const base = { ...(facts?.root !== undefined ? { root: facts.root } : {}), cwd: call.cwd, ...(facts?.caseInsensitive === true ? { caseInsensitive: true } : {}) }
  const hits = domainsForCall(call, domainSkills(d), { base, loaded: Object.keys(l.skills), state, reads: l.turnTools.read })
  const text = domainCallText(hits, d.harness, id => skillFileOf(d, id))
  return text !== undefined ? { ids: hits.map(h => h.id), text } : undefined
}

/** Where the harness reads a skill from, for a host that reads only its own folder (the profile's `skills.linkDir`). */
function skillFileOf(d: Pick<PipelineDeps, 'ctx' | 'harness'>, id: string): string | undefined {
  const { linkDir: dir, readsAgentsDir } = harnessProfile(d.harness).skills
  return dir !== undefined && !readsAgentsDir ? join(d.ctx.paths.harnessConfigDir(d.harness), dir, id, 'SKILL.md') : undefined
}

/**
 * Records the domain skills of a usage verdict as named, once the note that names them is handed to the model: where
 * preTool applies the verdict, or where a host adds the verdict's context to the tool result itself.
 */
export function markDelivered(d: Pick<PipelineDeps, 'harness'>, named: UsageVerdict['named']): void {
  if (named === undefined || named.ids.length === 0) return
  updateLedger(d.harness, named.ledgerId, l => markDomainNamed(l, named.ids))
}

/** The usage reminders (H24) for one call: count it in the ledger and judge it. */
export async function usageVerdict(input: Pick<PreToolInput, 'call'> & { subagent?: boolean }, d: PipelineDeps & Pick<PreToolPorts, 'usage' | 'usageDone'>, health: McpHealth): Promise<UsageVerdict> {
  const plan = d.usage(input.call, health)
  if (plan === undefined) return {}
  const { call, ledgerId, ...rest } = plan
  const cfg = d.ctx.config.routing
  const context: ReminderContext = { strictness: cfg.strictness, reminders: cfg.reminders, policy: routingPolicy(d.ctx), facts: workspaceFacts(d.ctx, readWorkspace(d.ctx, d.harness, input.call.sessionId)), ...rest }
  let result: ReminderResult | undefined
  let named: { ids: string[], text: string } | undefined
  updateLedger(d.harness, ledgerId, l => {
    result = d.core.reminders(l, call, context)
    named = undefined
    if (input.subagent !== true && result.deny === undefined) {
      try { named = domainStep(result.next, call, d, context.facts) } catch (e) { log('warn', `${d.harness} hook: domain skill step failed; skipped`, { error: e }) }
      if (named !== undefined) result = { ...result, context: result.context !== undefined ? `${result.context}\n\n${named.text}` : named.text }
    }
    return result.next
  })
  if (result?.deny === undefined) await d.usageDone?.(plan)
  // The skills are recorded as named where preTool hands the note over, not here: a host may never apply this verdict.
  const ids = named?.ids ?? []
  return {
    ...(result?.deny !== undefined ? { deny: result.deny.reason } : {}), ...(result?.context !== undefined ? { context: result.context } : {}),
    ...(result?.deny === undefined && ids.length > 0 ? { named: { ledgerId, ids } } : {}),
  }
}

/**
 * preTool: the guards (H01 bash, the subagent guard, H20 consent, H02 write), then tool routing (H03), the question
 * check (H09), the usage reminders (H24) and the early-edit note (H03). The first denial ends it. The call's kind
 * picks the steps; a guard that cannot run denies (fail closed).
 */
export async function preTool(input: PreToolInput, d: PipelineDeps & PreToolPorts): Promise<PreToolDecision> {
  const { call, now } = input
  const sid = call.sessionId
  const H = d.harness
  const deny = (hook: HookId, reason: string): PreToolDecision => ({ action: 'deny', reason: denyReason(hook, reason), hook })
  const failed = (hook: 'H01' | 'H02', error: unknown, mcp = false): PreToolDecision => {
    log('error', `${H} hook PreToolUse: ${hook} ${hook === 'H01' ? 'bash' : 'write'} guard failed${mcp ? ' for an MCP call' : ''}; denying (fail closed)`, { sid, tool: call.tool, error })
    return { action: 'deny', reason: guardFailed(hook, error), hook }
  }
  let held: { command: string, reason: string } | undefined
  const worker = !input.subagent && laneWorker(d.hostEnv ?? d.env)
  if (call.kind === 'bash' && call.command !== undefined) {
    const command = call.command
    let verdict: { deny?: string }
    try {
      const repo = await repoOf(d, call.cwd)
      verdict = d.core.checkBash(command, { ...bashOptions(d.ctx, call.cwd, d.realpath), ...(repo !== undefined ? { buracleRepo: repo } : {}) })
    } catch (e) {
      return failed('H01', e)
    }
    if (verdict.deny !== undefined && verdict.deny !== '') return deny('H01', verdict.deny)
    const shell = await d.shellDenial?.(command)
    if (shell !== undefined) return deny('H01', shell)
    const guarded = input.subagent ? await d.step('H01 subagent guard', undefined as string | undefined, () => d.core.subagentStateDenial(command))
      : worker ? await d.step('H01 worker guard', undefined as string | undefined, () => laneStateDenial(command, 'worker')) : undefined
    if (guarded !== undefined) return { action: 'deny', reason: guarded, hook: 'H01' }
    const consent = await d.step('H20 consent', undefined as string | undefined, () => consentGate(H, sid, command, now, d.core.consentVerdict))
    if (consent !== undefined) {
      // A dispatched worker's pane has nobody to answer a consent question: the denial sends it to the coordinator.
      if (worker) return deny('H20', `${consent} ${coordinatorLine('worker')}`)
      if (d.holdConsent === undefined || !await d.holdConsent(command, consent)) return deny('H20', consent)
      held = { command, reason: consent }
    }
  }
  try {
    const t = d.writeTargets(call)
    if (t !== undefined && 'deny' in t) return deny('H02', t.deny)
    if (t !== undefined && t.paths.length > 0) {
      const guard = await writeGuardContext(d, call.cwd)
      const contents = t.contents(guard)
      const verdict = d.core.checkWrite(t.paths, Object.keys(contents).length > 0 ? { ...guard, contents } : guard)
      if (verdict.deny !== undefined && verdict.deny !== '') return deny('H02', verdict.deny)
    }
  } catch (e) {
    return failed('H02', e)
  }
  try {
    const targets = mcpWritePaths(call.tool, call.input, call.mcp)
    if (targets.length > 0) {
      const verdict = d.core.checkWrite(targets, await writeGuardContext(d, call.cwd))
      if (verdict.deny !== undefined && verdict.deny !== '') return deny('H02', verdict.deny)
    }
  } catch (e) {
    return failed('H02', e, true)
  }
  if (input.guardsOnly === true) return { action: 'allow', context: [] }
  let health: McpHealth | undefined
  const healthOf = (): McpHealth => (health ??= mcpHealth(d.ctx, H, now, { sid, nativeOff: call.kind === 'web_search' || call.kind === 'web_fetch' ? d.nativeOff() : [] }))
  const routed = await d.step('H03 routing', undefined as ReturnType<PipelineDeps['core']['routeTool']> | undefined, () => d.core.routeTool(call, routingPolicy(d.ctx), healthOf()))
  if (routed?.action === 'deny') return deny(routed.hook, routed.reason)
  const context: Array<string | undefined> = routed?.action === 'allow' && routed.context ? [...routed.context] : []
  if (call.kind === 'ask_user') {
    const r = await d.step('H09 checkQuestion', {} as { context?: string }, () => d.core.checkQuestion(loadState(H, sid), call, now))
    const paused = !input.subagent && input.asyncQuestion === true && r.context !== undefined && await d.step('H09 async question pause', false, () => {
      let changed = false
      let prev: ReturnType<typeof loadState> | undefined
      const after = updateState(H, sid, s => { prev = s; const next = d.core.questionPause(s, call, now); changed = next !== s; return next })
      if (changed) notePauseChange(prev, after, now)
      return changed
    })
    if (!input.subagent) context.push(paused ? d.core.ASYNC_QUESTION_PAUSED : r.context)
    if (worker) context.push(`Buracle Stack H09: ${coordinatorLine('worker')}`)
  }
  if (input.usage !== false) {
    const ran = input.usage
    const usage = ran !== true ? ran : await d.step('H24 usage', {} as UsageVerdict, () => usageVerdict(input, d, healthOf()))
    if (usage.deny !== undefined) return deny('H03', usage.deny)
    context.push(usage.context)
    await d.step('H24 domain skills named', undefined, () => { markDelivered(d, usage.named) })
  }
  const early = input.edits !== undefined ? await d.step('H03 early edit', undefined, () => earlyEdit(H, sid, input.edits ?? [], call.cwd, d.ctx.config.plan.planApproval)) : undefined
  if (early !== undefined) {
    context.push(early.note)
    await d.step('H03 early edit mark', undefined, () => { early.commit() })
  }
  if (!input.subagent && !worker) {
    context.push(await d.step('H25 run clock', undefined as string | undefined, () => {
      noteActivity(H, sid, 'user', now)
      if (call.kind === 'ask_user') { if (input.asyncQuestion !== true) noteUserWait(H, sid, 'question', now); return undefined }
      return spentBudgetNotice(H, sid, now)
    }))
  }
  return { action: 'allow', context: context.filter((s): s is string => s !== undefined), ...(held !== undefined ? { held } : {}) }
}

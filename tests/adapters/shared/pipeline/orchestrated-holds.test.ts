import { describe, expect, test } from 'bun:test'
import { HARNESSES, type Harness, type StopInput } from '../../../../src/core/events'
import { coordinatorLine, laneWorker, orchestratedSession, orchestration, waitsOnWorkers } from '../../../../src/core/policy/orchestrator'
import { preTool, stop, type PreToolInput, type PreToolPorts } from '../../../../src/adapters/shared/pipeline/index'
import { loadState, updateState } from '../../../../src/workflow/session-store'
import { withSandbox } from '../../../helpers/sandbox'
import { call, fakeDeps, NOW, planState, SID, type FakeOptions } from './helpers'

const WORKER = { BURACLE_ORCHESTRATED: 'worker' }

describe('orchestration: the neutral marker next to the orchestrators\' markers', () => {
  test('BURACLE_ORCHESTRATED marks a session with a role; 0/false/no/off unmarks it even under a marker', () => {
    expect(orchestration({})).toBeUndefined()
    expect(orchestration({ BURACLE_ORCHESTRATED: 'worker' })).toEqual({ by: 'marked', role: 'worker' })
    expect(orchestration({ BURACLE_ORCHESTRATED: ' Lead ' })).toEqual({ by: 'marked', role: 'lead' })
    expect(orchestration({ BURACLE_ORCHESTRATED: '1' })).toEqual({ by: 'marked', role: 'unknown' })
    expect(orchestration({ ORCA_PANE_KEY: 'k' })).toEqual({ by: 'orca', role: 'unknown' })
    expect(orchestration({ HERDR_PANE_ID: 'p', BURACLE_ORCHESTRATED: 'worker' })).toEqual({ by: 'herdr', role: 'worker' })
    for (const off of ['0', 'false', 'NO', 'off']) expect(orchestration({ ORCA_PANE_KEY: 'k', BURACLE_ORCHESTRATED: off })).toBeUndefined()
    expect(orchestration({ BURACLE_ORCHESTRATED: '   ' })).toBeUndefined()
    expect(orchestratedSession({ BURACLE_ORCHESTRATED: 'yes' })).toBe('marked')
    expect(laneWorker({ ORCA_PANE_KEY: 'k' })).toBe(false)
    expect(laneWorker(WORKER)).toBe(true)
  })

  test('a reported wait counts, a question does not', () => {
    expect(waitsOnWorkers('Dispatched 3 lanes. Waiting for the workers to report.')).toBe(true)
    expect(waitsOnWorkers('Waiting for the workers. Shall I merge lane 2 first?')).toBe(false)
    expect(waitsOnWorkers('Task 3 is done.')).toBe(false)
    expect(waitsOnWorkers(undefined)).toBe(false)
  })

  test('only a wait for workers, lanes or agents counts: a wait for the user or for anything else does not', () => {
    for (const m of ['Waiting for your approval.', 'It is running in the background.', "I'll continue when you confirm.", 'Waiting for you to review the lane reports.']) {
      expect({ m, waits: waitsOnWorkers(m) }).toEqual({ m, waits: false })
    }
    for (const m of ['Waiting for the lane reports.', "I'll continue once the workers report.", 'Two agents are dispatched; waiting on them and the third lane to finish.']) {
      expect({ m, waits: waitsOnWorkers(m) }).toEqual({ m, waits: true })
    }
  })

  test('the same in Turkish, on the folded text: a wait for the workers counts, a wait for the user does not', () => {
    for (const m of ['İşçiler rapor verince devam edeceğim.', 'İşçilerin bitmesini bekliyorum.', 'Ajanlar arka planda çalışıyor.']) {
      expect({ m, waits: waitsOnWorkers(m) }).toEqual({ m, waits: true })
    }
    for (const m of ['Onayınızı bekliyorum.', 'Sizin onayınız gelince devam edeceğim.', 'İşçilerin raporları için onayınızı bekliyorum.']) {
      expect({ m, waits: waitsOnWorkers(m) }).toEqual({ m, waits: false })
    }
  })
})

function stopDeps(env: Record<string, string | undefined>, h: Harness) {
  return { ...fakeDeps({ env }), harness: h, readOnly: () => false }
}

function registerPlan(h: Harness): void {
  updateState(h, SID, () => planState())
}

const input = (h: Harness, over: Partial<StopInput> = {}): StopInput => ({ harness: h, sessionId: SID, cwd: '/work/app', now: NOW, ...over })

describe('stop guard (H08) in an orchestrated session', () => {
  for (const h of HARNESSES) {
    test(`${h}: a marked worker ends its turn where an unmarked session with the same plan is held`, () => withSandbox(async () => {
      registerPlan(h)
      const plain = await stop(input(h), stopDeps({}, h))
      expect(plain.decision).toMatchObject({ action: 'block', hook: 'H08' })
      expect((plain.decision as { reason: string }).reason).not.toContain('coordinator')
      registerPlan(h)
      const worker = await stop(input(h), stopDeps(WORKER, h))
      expect(worker.decision).toEqual({ action: 'allow' })
      expect(loadState(h, SID).guard.blocksForPlan).toBe(0)
    }))
  }

  test('an orchestrated session with no role is still held, and the hold says where a question goes', () => withSandbox(async () => {
    registerPlan('claude')
    const r = await stop(input('claude'), stopDeps({ ORCA_PANE_KEY: 'k' }, 'claude'))
    expect(r.decision).toMatchObject({ action: 'block', hook: 'H08' })
    expect((r.decision as { reason: string }).reason).toEndWith(coordinatorLine('unknown'))
  }))

  test('the lead keeps the plain hold text', () => withSandbox(async () => {
    registerPlan('codex')
    const r = await stop(input('codex'), stopDeps({ BURACLE_ORCHESTRATED: 'lead' }, 'codex'))
    expect(r.decision).toMatchObject({ action: 'block', hook: 'H08' })
    expect((r.decision as { reason: string }).reason).not.toContain('coordinator')
  }))

  test('a coordinator that reports a wait for its workers ends the turn; the same words outside an orchestrator are held', () => withSandbox(async () => {
    const wait = { lastMessage: 'Three lanes are dispatched. Waiting for the workers to report.' }
    registerPlan('agy')
    expect((await stop(input('agy', wait), stopDeps({}, 'agy'))).decision).toMatchObject({ action: 'block', hook: 'H08' })
    registerPlan('agy')
    const r = await stop(input('agy', wait), stopDeps({ BURACLE_ORCHESTRATED: 'lead' }, 'agy'))
    expect(r).toMatchObject({ decision: { action: 'allow' }, why: 'background-wait' })
    registerPlan('opencode')
    expect((await stop(input('opencode', wait), stopDeps({ HERDR_PANE_ID: 'p' }, 'opencode'))).why).toBe('background-wait')
    registerPlan('claude')
    expect((await stop(input('claude', { lastMessage: 'Two tasks are delegated. Waiting for the agents to finish.' }), stopDeps({ T3CODE_THREAD_ID: 't' }, 'claude'))).why).toBe('background-wait')
  }))

  test('under an orchestrator marker, a wait for the user\'s approval does not release an unpaused plan', () => withSandbox(async () => {
    registerPlan('claude')
    const r = await stop(input('claude', { lastMessage: 'Waiting for your approval.' }), stopDeps({ ORCA_PANE_KEY: 'k' }, 'claude'))
    expect(r.decision).toMatchObject({ action: 'block', hook: 'H08' })
  }))
})

function preDeps(o: FakeOptions = {}, ports: Partial<PreToolPorts> = {}) {
  return {
    ...fakeDeps({ ...o, core: { checkBash: () => ({}), checkWrite: () => ({}), routeTool: () => ({ action: 'allow' as const }), reminders: l => ({ next: l }), ...o.core } }),
    writeTargets: () => undefined,
    nativeOff: () => [],
    usage: () => undefined,
    ...ports,
  }
}

const pre = (over: Partial<PreToolInput> = {}): PreToolInput => ({ call: call(), now: NOW, subagent: false, usage: false, ...over })

describe('preTool in a marked worker session', () => {
  test('H01: a worker cannot change the lead\'s plan or flow state; an unmarked session can', () => withSandbox(async () => {
    for (const command of ['buracle plan register docs/plan-build/x.md', 'buracle plan pause --kind decision --reason "?"', 'buracle plan set approved true', 'buracle flow end --outcome done', 'buracle worktree cleanup x']) {
      const r = await preTool(pre({ call: call({ command }) }), preDeps({ env: WORKER }))
      expect({ command, r }).toMatchObject({ command, r: { action: 'deny', hook: 'H01' } })
      expect((r as { reason: string }).reason).toContain('dispatched worker')
      expect((await preTool(pre({ call: call({ command }) }), preDeps({}))).action).toBe('allow')
    }
    expect((await preTool(pre({ call: call({ command: 'buracle plan status --json' }) }), preDeps({ env: WORKER }))).action).toBe('allow')
  }))

  test('H20: a worker gets the denial with the coordinator line and no consent question is held open', () => withSandbox(async () => {
    // The real consent verdict: git push needs the user's yes in every session.
    let asked = false
    const holdConsent = async () => { asked = true; return true }
    const w = await preTool(pre({ call: call({ command: 'git push' }) }), preDeps({ env: WORKER }, { holdConsent }))
    expect(w).toMatchObject({ action: 'deny', hook: 'H20' })
    expect((w as { reason: string }).reason).toEndWith(coordinatorLine('worker'))
    expect(asked).toBe(false)
    const lead = await preTool(pre({ call: call({ command: 'git push' }) }), preDeps({}, { holdConsent }))
    expect(lead).toMatchObject({ action: 'allow', held: { command: 'git push' } })
    expect(asked).toBe(true)
  }))

  test('H09: a worker\'s question gets the coordinator line', () => withSandbox(async () => {
    const ask = call({ tool: 'AskUserQuestion', kind: 'ask_user', command: undefined })
    const w = await preTool(pre({ call: ask }), preDeps({ env: WORKER }))
    expect(w).toMatchObject({ action: 'allow' })
    expect((w as { context: string[] }).context.join('\n')).toContain(coordinatorLine('worker'))
    const plain = await preTool(pre({ call: ask }), preDeps({}))
    expect((plain as { context: string[] }).context.join('\n')).not.toContain('coordinator')
  }))
})

import { describe, expect, test } from 'bun:test'
import { HARNESSES, type Harness, type StopInput } from '../../../../src/core/events'
import { isLaneBrief } from '../../../../src/core/policy/orchestrator'
import { laneWorkerSession, noteLane } from '../../../../src/adapters/shared/lane-session'
import { preTool, prompt, stop } from '../../../../src/adapters/shared/pipeline/index'
import { briefText, type LaneGroup } from '../../../../src/workflow/lane-brief'
import { loadState, updateState } from '../../../../src/workflow/session-store'
import { withSandbox } from '../../../helpers/sandbox'
import { call, fakeDeps, NOW, planState, SID } from './helpers'

// A lane brief in the prompt makes the session a worker, whoever handed it over: each orchestrator Buracle Stack knows,
// a server that carries no marker, or the user in another terminal.

const lane: LaneGroup = { tasks: [{ n: 2, title: 'Parser', writes: ['src/a.ts'], dependsOn: [], card: '### Task 2: Parser' }, { n: 3, title: 'CLI', writes: ['src/b.ts'], dependsOn: [2], card: '### Task 3: CLI' }], writes: ['src/a.ts', 'src/b.ts'] }
const BRIEF = briefText({ planPath: '/r/docs/plan-build/p.md', slug: 'rate-limit', type: 'Feature', base: 'main', baseCommit: 'abc', leadCheckout: '/r', budget: 'about 60 tool calls' }, lane, 1, 2, [])
const WRAPPED = `You are a dispatched worker. Report with the send command.\n\n=== TASK ===\n${BRIEF}`
type Env = Record<string, string | undefined>
const RUNNERS: Record<string, Env> = { orca: { ORCA_PANE_KEY: 'k' }, herdr: { HERDR_PANE_ID: 'p' }, t3code: { T3CODE_THREAD_ID: 't' }, marked: { BURACLE_ORCHESTRATED: '1' }, none: {} }

const ports = (env: Env) => ({
  ...fakeDeps({ env, core: { checkBash: () => ({}), checkWrite: () => ({}), checkCall: l => ({ next: l }) } }),
  writeTargets: () => undefined, nativeOff: () => [], usage: () => undefined,
  routePrompt: async () => undefined, readOnly: () => false, contextWarning: () => undefined,
})
const ask = (h: Harness, env: Env, text: string, over: { userText?: boolean } = {}) => prompt({ harness: h, sessionId: SID, cwd: '/work/app', text, now: NOW, ...over }, { ...ports(env), harness: h })
const verify = (h: Harness, env: Env) => preTool({ call: { ...call({ command: 'buracle plan verify' }), harness: h }, now: NOW, subagent: false, usage: false }, { ...ports(env), harness: h })
const end = (h: Harness, env: Env) => stop({ harness: h, sessionId: SID, cwd: '/work/app', now: NOW } satisfies StopInput, { ...ports(env), harness: h })

describe('a lane brief in the prompt makes the session a worker', () => {
  for (const [name, env] of Object.entries(RUNNERS)) {
    for (const h of HARNESSES) {
      test(`${name} on ${h}: plan state is denied and the turn is not held`, () => withSandbox(async () => {
        updateState(h, SID, () => planState())
        expect((await verify(h, env)).action).toBe('allow')
        expect((await end(h, env)).decision.action).toBe('block')
        await ask(h, env, WRAPPED)
        expect(await verify(h, env)).toMatchObject({ action: 'deny', hook: 'H01' })
        expect((await end(h, env)).decision).toEqual({ action: 'allow' })
      }))
    }
  }

  test('a brief in a message the harness does not count as the user\'s still counts', () => withSandbox(async () => {
    await ask('claude', {}, BRIEF, { userText: false })
    expect(laneWorkerSession('claude', SID, {})).toBe(true)
  }))

  test('a role in the environment wins: a lead or an unorchestrated session stays one', () => withSandbox(async () => {
    for (const mark of ['lead', '0']) {
      await ask('codex', { BURACLE_ORCHESTRATED: mark }, BRIEF)
      expect(loadState('codex', SID).lane).toBeUndefined()
    }
    await ask('codex', {}, BRIEF)
    expect(laneWorkerSession('codex', SID, { BURACLE_ORCHESTRATED: 'lead', ORCA_PANE_KEY: 'k' })).toBe(false)
  }))

  test('the role outlives other prompts and ends when the user starts a workflow', () => withSandbox(() => {
    noteLane('claude', SID, {}, BRIEF, false)
    noteLane('claude', SID, {}, 'use the blue one', false)
    expect(laneWorkerSession('claude', SID, {})).toBe(true)
    noteLane('claude', SID, {}, '/plan-build add a cache', true)
    expect(laneWorkerSession('claude', SID, {})).toBe(false)
  }))

  test('only a whole brief counts: a dispatch with another task, a heading or a mention does not', () => {
    expect(isLaneBrief(BRIEF)).toBe(true)
    expect(isLaneBrief(WRAPPED.replace(/\n/g, '\r\n'))).toBe(true)
    for (const t of ['=== TASK ===\n/plan-build add rate limiting', '# Lane 1 of 2: rate-limit, Tasks 2, 3', 'You run one lane of a plan for a lead session.', 'write the lane briefs for the plan', undefined as unknown as string]) expect(isLaneBrief(t)).toBe(false)
  })
})

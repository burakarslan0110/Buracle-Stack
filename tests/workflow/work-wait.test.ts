import { describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { preTool, prompt, stop } from '../../src/adapters/shared/pipeline/index'
import { runPlan } from '../../src/cli/commands/plan'
import { HARNESSES, type Harness, type StopInput } from '../../src/core/events'
import { harnessProfile } from '../../src/core/harness/index'
import { RUNAWAY_PER_CHAIN } from '../../src/core/plan/state'
import { isUserText } from '../../src/core/policy/intents'
import { loadState } from '../../src/workflow/session-store'
import { fakeDeps } from '../adapters/shared/pipeline/helpers'
import { withEnv, withSandbox } from '../helpers/sandbox'
import { ctxAt, makeRepo, memIO, planDoc } from './fixture'

const T0 = Date.UTC(2026, 11, 14, 9, 0, 0)
const MIN = 60_000
const HOUR = 60 * MIN
const ORCA = { ORCA_PANE_KEY: 'pane-1' }
const ORCA_WAKE = 'You have 1 orchestration message. Run `orca orchestration check --run run_1 --terminal term_1`.'
const TASK_DONE = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>'
const WAKING = HARNESSES.filter(h => harnessProfile(h).wakesOnWork)
const SLEEPING = HARNESSES.filter(h => !harnessProfile(h).wakesOnWork)

/** One harness session, seen from its hooks and from the commands its agent runs. */
function session(repo: string, h: Harness = 'claude', env: Record<string, string> = {}, sid = 'wait-session') {
  const run = async (args: string[], at: number, json: boolean) => {
    const io = memIO(json)
    const code = await runPlan([...args, '--session', sid, '--harness', h], io, ctxAt(repo, at, env))
    return { code, text: io.out() + io.err() }
  }
  const deps = {
    ...fakeDeps({ env }), harness: h, readOnly: () => false, routePrompt: async () => undefined, contextWarning: () => undefined,
    writeTargets: () => undefined, nativeOff: () => [], usage: () => undefined, fileChecks: {} as never, editBudgetMs: 0,
  }
  return {
    plan: (at: number, ...args: string[]) => run(args, at, false),
    interaction: () => loadState(h, sid).interaction,
    guard: () => loadState(h, sid).guard,
    say: (at: number, text: string) => prompt({ harness: h, sessionId: sid, cwd: repo, text, userText: isUserText(text), now: at }, deps),
    stop: async (at: number, lastMessage = 'CI runs.', over: Partial<StopInput> = {}) => (await stop({ harness: h, sessionId: sid, cwd: repo, now: at, lastMessage, ...over }, deps)).decision,
    tool: (at: number, command = 'gh run view') => preTool({ call: { harness: h, sessionId: sid, cwd: repo, tool: 'Bash', kind: 'bash', input: { command }, command, paths: [] }, now: at, subagent: false, usage: false }, deps),
  }
}

async function running(fn: (repo: string, plan: string) => Promise<void>): Promise<void> {
  await withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const repo = await makeRepo(root)
    mkdirSync(join(repo, 'docs', 'plan-build'), { recursive: true })
    const plan = join(repo, 'docs', 'plan-build', '2026-12-14-wait.md')
    writeFileSync(plan, planDoc({ n: 3, approved: true, status: 'IN_PROGRESS' }))
    await fn(repo, plan)
  }))
}
const reasonOf = (d: { action: string, reason?: string }): string => d.reason ?? ''

test('an approved, unfinished plan without a wait is still held, on every harness', () => running(async (repo, plan) => {
  for (const h of HARNESSES) {
    const s = session(repo, h, {}, `held-${h}`)
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    // What the message says is no declared wait.
    const d = await s.stop(T0 + MIN, 'I am done for today.')
    expect({ h, action: d.action, guard: reasonOf(d).startsWith('Buracle Stack stop guard:') }).toEqual({ h, action: 'block', guard: true })
  }
}))

describe('buracle plan pause --for background', () => {
  for (const h of WAKING) {
    test(`${h}: the turn ends whatever the message says, counts toward no cap, and the plan goes on when the work ends`, () => running(async (repo, plan) => {
      const s = session(repo, h)
      await s.plan(T0, 'register', plan, '--phase', 'implement')
      const paused = await s.plan(T0, 'pause', '--for', 'background', '--reason', 'the CI run of the release branch')
      expect(paused.code).toBe(0)
      expect(s.interaction()).toMatchObject({ state: 'paused', kind: 'manual', on: 'background', reason: 'the CI run of the release branch' })
      for (let i = 0; i < RUNAWAY_PER_CHAIN + 3; i++) expect((await s.stop(T0 + i * HOUR, 'ok', { liveWork: true, hookActive: true })).action).toBe('allow')
      expect(s.guard()).toMatchObject({ blocksForPlan: 0, blocksInChain: 0 })

      const woken = await s.say(T0 + 9 * HOUR, TASK_DONE)
      expect(woken.user).toBe(false)
      expect(woken.context.join('\n')).toContain('the CI run of the release branch')
      expect(woken.context.join('\n')).toMatch(/check (?:its|the) result/i)
      expect(s.interaction()).toMatchObject({ state: 'running' })
      expect((await s.stop(T0 + 10 * HOUR, 'CI is green.', { liveWork: false })).action).toBe('block')
    }))
  }

  test('a session that wakes with no message resumes at its next tool call', () => running(async (repo, plan) => {
    const s = session(repo, 'opencode')
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    await s.plan(T0, 'pause', '--for', 'background', '--reason', 'the deploy')
    await s.tool(T0 + MIN, 'date')
    expect(s.interaction()).toMatchObject({ state: 'paused' })
    expect((await s.stop(T0 + 2 * MIN)).action).toBe('allow')
    await s.tool(T0 + HOUR)
    expect(s.interaction()).toMatchObject({ state: 'running' })
  }))

  test('the harness lists no running work and no orchestrator runs: one warning, then a renewed wait goes through', () => running(async (repo, plan) => {
    const s = session(repo)
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    await s.plan(T0, 'pause', '--for', 'background', '--reason', 'the build')
    const d = await s.stop(T0 + MIN, 'The build runs.', { liveWork: false })
    expect(d.action).toBe('block')
    expect(reasonOf(d)).toContain('no running work')
    expect(reasonOf(d)).toContain('Check the result and continue')
    expect(s.interaction()).toMatchObject({ state: 'running' })
    await s.plan(T0 + 2 * MIN, 'pause', '--for', 'background', '--reason', 'the deploy outside this machine')
    expect((await s.stop(T0 + 3 * MIN, 'The deploy runs.', { liveWork: false, hookActive: true })).action).toBe('allow')
  }))

  test('an empty list under an orchestrator is no warning', () => running(async (repo, plan) => {
    const s = session(repo, 'claude', ORCA)
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    await s.plan(T0, 'pause', '--for', 'background', '--reason', 'the worker on the other machine')
    expect((await s.stop(T0 + MIN, 'ok', { liveWork: false })).action).toBe('allow')
  }))

  test('it needs a reason, is no decision, and replaces no open question; a question replaces it', () => running(async (repo, plan) => {
    const s = session(repo)
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    expect((await s.plan(T0, 'pause', '--for', 'background')).code).toBe(1)
    expect((await s.plan(T0, 'pause', '--for', 'background', '--kind', 'decision', '--reason', 'x')).code).toBe(1)
    expect((await s.plan(T0, 'pause', '--for', 'lunch')).code).toBe(1)
    await s.plan(T0, 'pause', '--for', 'background', '--reason', 'CI')
    await s.plan(T0 + MIN, 'pause', '--kind', 'decision', '--reason', 'which cache?')
    const open = { state: 'paused', kind: 'decision', since: T0 + MIN, reason: 'which cache?' } as const
    expect(s.interaction()).toEqual(open)
    expect((await s.plan(T0 + 2 * MIN, 'pause', '--for', 'background', '--reason', 'CI')).text).toContain('a wait for work does not replace it')
    expect(s.interaction()).toEqual(open)
    // Finished work answers no question.
    await s.say(T0 + 3 * MIN, TASK_DONE)
    await s.tool(T0 + 3 * MIN)
    expect(s.interaction()).toEqual(open)
  }))

  test('a message of the user during the wait does not end it, "continue" does, and "wait" makes it the user\'s stop', () => running(async (repo, plan) => {
    const s = session(repo)
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    await s.plan(T0, 'pause', '--for', 'background', '--reason', 'CI')
    await s.stop(T0 + MIN, 'ok', { liveWork: true })
    await s.say(T0 + 2 * MIN, 'how far is it?')
    await s.tool(T0 + 2 * MIN)
    expect(s.interaction()).toMatchObject({ state: 'paused', on: 'background' })
    await s.say(T0 + 3 * MIN, 'wait')
    expect(s.interaction()).toMatchObject({ state: 'paused', kind: 'discussion' })
    expect(s.interaction()?.on).toBeUndefined()
    await s.say(T0 + 4 * MIN, 'continue')
    await s.plan(T0 + 5 * MIN, 'pause', '--for', 'background', '--reason', 'CI')
    await s.say(T0 + 6 * MIN, 'continue')
    expect(s.interaction()).toMatchObject({ state: 'running' })
  }))
})

describe('a harness that nothing wakes', () => {
  test('Codex and Pi are the ones without a wake', () => {
    expect([...SLEEPING].sort()).toEqual(['codex', 'pi'])
  })

  for (const h of SLEEPING) {
    test(`${h}: the command is refused and the turn goes on in the foreground, so no session is left hanging`, () => running(async (repo, plan) => {
      const s = session(repo, h)
      await s.plan(T0, 'register', plan, '--phase', 'implement')
      const r = await s.plan(T0, 'pause', '--for', 'background', '--reason', 'the build')
      expect(r.code).toBe(2)
      expect(r.text).toContain('Wait in the foreground')
      expect(s.interaction()?.state).not.toBe('paused')
      expect((await s.stop(T0 + MIN, 'Waiting for the build to finish.')).action).toBe('block')
    }))

    test(`${h}: an orchestrator wakes it, so the wait holds until its message arrives`, () => running(async (repo, plan) => {
      const s = session(repo, h, ORCA)
      await s.plan(T0, 'register', plan, '--phase', 'implement')
      expect((await s.plan(T0, 'pause', '--for', 'background', '--reason', 'the build')).code).toBe(0)
      expect((await s.stop(T0 + MIN)).action).toBe('allow')
      await s.say(T0 + HOUR, ORCA_WAKE)
      expect(s.interaction()).toMatchObject({ state: 'running' })
      expect((await s.stop(T0 + 2 * HOUR, 'Next task.')).action).toBe('block')
    }))

    test(`${h}: a wait declared under an orchestrator that is gone goes on in the foreground`, () => running(async (repo, plan) => {
      const led = session(repo, h, ORCA)
      await led.plan(T0, 'register', plan, '--phase', 'implement')
      await led.plan(T0, 'pause', '--for', 'background', '--reason', 'the build')
      const d = await session(repo, h).stop(T0 + MIN)
      expect(d.action).toBe('block')
      expect(reasonOf(d)).toContain('foreground')
    }))
  }
})

describe('buracle plan pause --for workers', () => {
  for (const args of [['--for', 'workers', '--reason', 'lanes A and B'], ['--kind', 'manual', '--reason', 'waiting for lane reports']]) {
    test(`${args.slice(0, 2).join(' ')}: the turn ends and a worker's report resumes the plan`, () => running(async (repo, plan) => {
      const s = session(repo, 'claude', ORCA)
      await s.plan(T0, 'register', plan, '--phase', 'implement')
      await s.plan(T0, 'pause', ...args)
      expect(s.interaction()).toMatchObject({ state: 'paused', kind: 'manual', on: 'workers' })
      expect((await s.stop(T0 + MIN, 'Lanes A and B run.')).action).toBe('allow')
      await s.say(T0 + HOUR, ORCA_WAKE)
      expect(s.interaction()).toMatchObject({ state: 'running' })
    }))
  }

  test('--for user says so even when the reason names workers', () => running(async (repo, plan) => {
    const s = session(repo)
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    await s.plan(T0, 'pause', '--kind', 'manual', '--reason', 'waiting for the workers of your cluster', '--for', 'user')
    expect(s.interaction()?.on).toBeUndefined()
    await s.say(T0 + MIN, TASK_DONE)
    expect(s.interaction()).toMatchObject({ state: 'paused', kind: 'manual' })
  }))
})

test('an orchestrator\'s wake line is not the user: it answers no step the user owes', () => running(async (repo, plan) => {
  expect(isUserText(ORCA_WAKE)).toBe(false)
  expect(isUserText('You have 1 orchestration message, what does that mean?')).toBe(true)
  const s = session(repo, 'claude', ORCA)
  await s.plan(T0, 'register', plan, '--phase', 'implement')
  await s.plan(T0, 'pause', '--kind', 'manual', '--reason', 'create the API key')
  const r = await s.say(T0 + MIN, ORCA_WAKE)
  expect({ user: r.user, context: r.context }).toEqual({ user: false, context: [] })
  expect(s.interaction()).toMatchObject({ state: 'paused', kind: 'manual' })
}))

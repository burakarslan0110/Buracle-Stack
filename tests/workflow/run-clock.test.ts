import { describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { postTool, preTool, prompt, sessionEnd, stop } from '../../src/adapters/shared/pipeline/index'
import { runFlow } from '../../src/cli/commands/flow'
import { runPlan } from '../../src/cli/commands/plan'
import { HARNESSES, type Harness, type ToolCall } from '../../src/core/events'
import { isUserText } from '../../src/core/policy/intents'
import { withEnv, withSandbox } from '../helpers/sandbox'
import { fakeDeps } from '../adapters/shared/pipeline/helpers'
import { ctxAt, makeRepo, memIO, planDoc } from './fixture'

const T0 = Date.UTC(2026, 11, 14, 9, 0, 0)
const MIN = 60_000
const HOUR = 60 * MIN
const ORCA = { ORCA_PANE_KEY: 'pane-1' }
const WAKE = 'You have 1 orchestration message. Run `orca orchestration check --run run_1 --terminal term_1`.'

interface Used { activeMs: number, pausedMs: number, reviews: number, fixRounds: number, longRuns: number }
interface Out { code: number, data: Record<string, unknown>, warnings: string, text: string }

/** One harness session, seen from its hooks and from the commands its agent runs. */
function session(repo: string, h: Harness = 'claude', sid = 'clock-session', env: Record<string, string> = {}) {
  const run = async (cmd: typeof runPlan, args: string[], at: number, json = true): Promise<Out> => {
    const io = memIO(json)
    const code = await cmd([...args, '--session', sid, '--harness', h], io, ctxAt(repo, at))
    return { code, data: json ? JSON.parse(io.out()) as Record<string, unknown> : {}, warnings: io.err(), text: io.out() }
  }
  const deps = {
    ...fakeDeps({ env }), harness: h, readOnly: () => false, routePrompt: async () => undefined, contextWarning: () => undefined,
    writeTargets: () => undefined, nativeOff: () => [], usage: () => undefined, fileChecks: {} as never, editBudgetMs: 0,
  }
  const tool = (over: Partial<ToolCall>): ToolCall => ({ harness: h, sessionId: sid, cwd: repo, tool: 'Bash', kind: 'bash', input: {}, command: 'ls', paths: [], ...over })
  return {
    plan: (at: number, ...args: string[]) => run(runPlan, args, at),
    planText: (at: number, ...args: string[]) => run(runPlan, args, at, false),
    flow: (at: number, ...args: string[]) => run(runFlow, args, at),
    used: async (at: number): Promise<Used> => (((await run(runPlan, ['budget'], at)).data['budget']) as { used: Used }).used,
    flowUsed: async (at: number): Promise<Used> => (((await run(runFlow, ['budget'], at)).data['budget']) as { used: Used }).used,
    say: (at: number, text: string) => prompt({ harness: h, sessionId: sid, cwd: repo, text, userText: isUserText(text), now: at }, deps),
    stop: (at: number, lastMessage: string, over: { backgroundWait?: boolean } = {}) => stop({ harness: h, sessionId: sid, cwd: repo, now: at, lastMessage, ...over }, deps),
    tool: async (at: number, over: Partial<ToolCall> = {}, subagent = false) => preTool({ call: tool(over), now: at, subagent, usage: false }, deps),
    answered: (at: number) => postTool({ sessionId: sid, cwd: repo, now: at, subagent: false, answered: true, entries: [] }, deps),
    end: (at: number) => sessionEnd({ harness: h, sessionId: sid, now: at }, deps),
  }
}

async function withPlan(doc: string, fn: (repo: string, plan: string) => Promise<void>): Promise<void> {
  await withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const repo = await makeRepo(root)
    mkdirSync(join(repo, 'docs', 'plan-build'), { recursive: true })
    const plan = join(repo, 'docs', 'plan-build', '2026-12-14-clock.md')
    writeFileSync(plan, doc)
    await fn(repo, plan)
  }))
}

const RUNNING = planDoc({ n: 3, approved: true, status: 'IN_PROGRESS' })
const DRAFT = planDoc({ n: 3 })

describe('a wait for workers is active time, a wait for the user is not', () => {
  for (const [how, args] of [
    ['the --for workers flag', ['--for', 'workers', '--reason', 'lanes A and B']],
    ['a reason that names the workers', ['--kind', 'manual', '--reason', 'waiting for lane reports']],
  ] as const) {
    test(`a pause by ${how} does not stop the clock`, () => withPlan(RUNNING, async (repo, plan) => {
      const s = session(repo)
      await s.plan(T0, 'register', plan, '--phase', 'implement')
      const paused = await s.plan(T0 + HOUR, 'pause', ...args)
      expect(paused.data['interaction']).toMatchObject({ state: 'paused', kind: 'manual', on: 'workers' })
      expect((await s.stop(T0 + HOUR, 'Lanes A and B run.')).decision.action).toBe('allow')
      await s.plan(T0 + 2 * HOUR, 'resume')
      expect(await s.used(T0 + 2 * HOUR)).toMatchObject({ activeMs: 2 * HOUR, pausedMs: 0 })
    }))
  }

  test('a manual step of the user stops it, and --for user says so even when the reason names workers', () => withPlan(RUNNING, async (repo, plan) => {
    const s = session(repo)
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    await s.plan(T0 + HOUR, 'pause', '--kind', 'manual', '--reason', 'waiting for the workers of your cluster', '--for', 'user')
    await s.plan(T0 + 2 * HOUR, 'resume')
    expect(await s.used(T0 + 2 * HOUR)).toMatchObject({ activeMs: HOUR, pausedMs: HOUR })
  }))

  test('a question replaces the wait for workers from its own time; a wait for workers replaces no question', () => withPlan(RUNNING, async (repo, plan) => {
    const s = session(repo)
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    await s.plan(T0, 'pause', '--for', 'workers', '--reason', 'lane A')
    const asked = await s.plan(T0 + HOUR, 'pause', '--kind', 'decision', '--reason', 'which cache?')
    expect(asked.data['interaction']).toEqual({ state: 'paused', kind: 'decision', since: T0 + HOUR, reason: 'which cache?' })
    const kept = await s.planText(T0 + 90 * MIN, 'pause', '--for', 'workers')
    expect(kept.text).toContain('a wait for workers does not replace it')
    await s.plan(T0 + 2 * HOUR, 'resume')
    expect(await s.used(T0 + 2 * HOUR)).toMatchObject({ activeMs: HOUR, pausedMs: HOUR })
    expect((await s.plan(T0 + 2 * HOUR, 'pause', '--for', 'workers', '--kind', 'decision')).code).toBe(1)
    expect((await s.plan(T0 + 2 * HOUR, 'pause', '--for', 'lunch')).code).toBe(1)
  }))

  test('"continue" ends a wait for workers and "wait" turns it into the user\'s stop', () => withPlan(RUNNING, async (repo, plan) => {
    const s = session(repo)
    const interaction = async (at: number) => (await s.plan(at, 'status')).data['interaction']
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    await s.plan(T0, 'pause', '--for', 'workers', '--reason', 'lane A')
    expect((await s.say(T0 + MIN, 'continue')).context.join('\n')).toContain('the plan is resumed')
    expect(await interaction(T0 + MIN)).toMatchObject({ state: 'running' })
    await s.plan(T0 + 2 * MIN, 'pause', '--for', 'workers', '--reason', 'lane A')
    await s.say(T0 + 3 * MIN, 'wait')
    expect(await interaction(T0 + 3 * MIN)).toMatchObject({ state: 'paused', kind: 'discussion', since: T0 + 3 * MIN })
  }))
})

describe('the end of a turn, in every harness', () => {
  for (const h of HARNESSES) {
    test(`${h}: the time until the user answers a plan approval is not active time`, () => withPlan(DRAFT, async (repo, plan) => {
      const s = session(repo, h)
      await s.plan(T0, 'register', plan)
      expect((await s.stop(T0 + 10 * MIN, 'The plan is ready. Do you approve it?')).decision.action).toBe('allow')
      await s.say(T0 + 3 * HOUR, 'yes, but use Redis')
      expect(await s.used(T0 + 3 * HOUR + 10 * MIN)).toMatchObject({ activeMs: 20 * MIN })
    }))
  }

  test('a turn that a finished background task or a worker\'s report wakes was a wait for work', () => withPlan(DRAFT, async (repo, plan) => {
    const s = session(repo, 'claude', 'woken', ORCA)
    await s.plan(T0, 'register', plan)
    await s.stop(T0, 'The reviewer reads the plan now.')
    await s.say(T0 + HOUR, '<task-notification>\n<task-id>b1</task-id>\n</task-notification>')
    await s.stop(T0 + HOUR, 'A second reviewer reads the plan now.')
    await s.say(T0 + 2 * HOUR, WAKE)
    expect(await s.used(T0 + 2 * HOUR)).toMatchObject({ activeMs: 2 * HOUR, pausedMs: 0 })
    // A question stays a wait for the user, whatever wakes the session.
    await s.stop(T0 + 2 * HOUR, 'Do you approve the plan?')
    await s.say(T0 + 3 * HOUR, WAKE)
    expect(await s.used(T0 + 3 * HOUR)).toMatchObject({ activeMs: 2 * HOUR, pausedMs: HOUR })
  }))

  test('a turn that ends while background work or workers run opens no wait', () => withPlan(DRAFT, async (repo, plan) => {
    const s = session(repo, 'claude', 'background', ORCA)
    await s.plan(T0, 'register', plan)
    await s.stop(T0, 'The benchmark runs in the background.', { backgroundWait: true })
    await s.say(T0 + HOUR, 'how far is it?')
    await s.stop(T0 + HOUR, 'Waiting for the workers to report.')
    await s.say(T0 + 2 * HOUR, 'and now?')
    expect(await s.used(T0 + 2 * HOUR)).toMatchObject({ activeMs: 2 * HOUR })
  }))

  test('the question tool stops the clock until the answer, and a closed session until its plan is registered again', () => withPlan(RUNNING, async (repo, plan) => {
    const s = session(repo)
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    await s.tool(T0 + 10 * MIN, { tool: 'AskUserQuestion', kind: 'ask_user', command: undefined })
    await s.answered(T0 + 2 * HOUR)
    expect(await s.used(T0 + 2 * HOUR)).toMatchObject({ activeMs: 10 * MIN })
    await s.end(T0 + 2 * HOUR)
    const next = session(repo, 'codex', 'next-day')
    await next.plan(T0 + 20 * HOUR, 'register', plan, '--phase', 'implement')
    expect(await next.used(T0 + 20 * HOUR + 5 * MIN)).toMatchObject({ activeMs: 15 * MIN })
  }))
})

describe('an orchestrator\'s wake line is not the user', () => {
  test('it answers no pause and gives no "answer the user" guidance', () => withPlan(RUNNING, async (repo, plan) => {
    expect(isUserText(WAKE)).toBe(false)
    expect(isUserText(` ${WAKE.replace('1 orchestration message', '3 orchestration messages')}\n\nThis is a reminder.`)).toBe(false)
    expect(isUserText('You have 1 orchestration message, what does that mean?')).toBe(true)
    const s = session(repo, 'claude', 'wake', ORCA)
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    await s.plan(T0, 'pause', '--kind', 'manual', '--reason', 'create the API key')
    const r = await s.say(T0 + MIN, WAKE)
    expect({ user: r.user, context: r.context }).toEqual({ user: false, context: [] })
  }))
})

describe('a spent budget is named while a long turn runs', () => {
  test('a tool call carries the hand-back once, then again after half an hour, and not to a subagent; a grant ends it', () => withPlan(RUNNING, async (repo, plan) => {
    const s = session(repo)
    const context = async (at: number, sub = false) => { const r = await s.tool(at, {}, sub); return r.action === 'allow' ? r.context.join('\n') : r.reason }
    await s.plan(T0, 'register', plan, '--phase', 'implement')
    expect(await context(T0 + 3 * HOUR)).toBe('')
    expect(await context(T0 + 3 * HOUR + MIN, true)).toBe('')
    const said = await context(T0 + 3 * HOUR + MIN)
    expect(said).toContain('the run budget of this standard plan is used (active time 3h01m is past the 3 h of a standard run)')
    expect(said).toContain('buracle plan pause --kind decision --reason "budget:')
    expect(await context(T0 + 3 * HOUR + 2 * MIN)).toBe('')
    expect(await context(T0 + 3 * HOUR + 31 * MIN)).toContain('the run budget of this standard plan is used')
    await s.plan(T0 + 3 * HOUR + 32 * MIN, 'budget', '--grant')
    expect(await context(T0 + 4 * HOUR + 10 * MIN)).toBe('')
  }))

  test('a plan with too many tasks is planning\'s to settle, not a spent run', () => withPlan(planDoc({ n: 7, extraFm: 'size: small' }), async (repo, plan) => {
    const s = session(repo)
    await s.plan(T0, 'register', plan)
    expect(await s.tool(T0 + MIN)).toEqual({ action: 'allow', context: [] })
  }))
})

describe('the bugfix budget: two hours, one review, one fix round, two long runs', () => {
  const inRepo = (fn: (s: ReturnType<typeof session>) => Promise<void>) => withSandbox(({ root }) => fn(session(root)))

  test('a count past the limit is refused with the hand-back, and one grant allows one more of each', () => inRepo(async s => {
    expect((await s.flow(T0, 'budget')).code).toBe(1)
    await s.flow(T0, 'start', 'bugfix', '--title', 'Login fails')
    for (const [flag, times, name] of [['--review', 1, 'review'], ['--fix-round', 1, 'fix round'], ['--long-run', 2, 'long runs']] as const) {
      for (let i = 0; i < times; i++) expect((await s.flow(T0 + MIN, 'budget', flag)).code).toBe(0)
      const past = await s.flow(T0 + MIN, 'budget', flag)
      expect(past.code).toBe(1)
      expect(JSON.stringify(past.data)).toContain(name)
      expect(JSON.stringify(past.data)).toContain('list every open point, and ask the user')
    }
    expect(await s.flowUsed(T0 + MIN)).toMatchObject({ reviews: 1, fixRounds: 1, longRuns: 2 })
    expect((await s.flow(T0 + 2 * MIN, 'budget', '--grant')).code).toBe(0)
    for (const flag of ['--review', '--fix-round', '--long-run']) {
      expect((await s.flow(T0 + 3 * MIN, 'budget', flag)).code).toBe(0)
      expect((await s.flow(T0 + 3 * MIN, 'budget', flag)).code).toBe(1)
    }
    expect((await s.flow(T0 + 3 * MIN, 'budget', '--review', '--grant')).code).toBe(1)
  }))

  test('after two active hours no new fix round or long run starts, but the first review still may', () => inRepo(async s => {
    await s.flow(T0, 'start', 'bugfix')
    expect((await s.tool(T0 + 2 * HOUR)).action === 'allow').toBe(true)
    const r = await s.tool(T0 + 2 * HOUR + MIN)
    expect(r.action === 'allow' ? r.context.join('\n') : '').toContain('the budget of this bugfix is used (active time 2h01m is past the 2h of a bugfix run)')
    expect((await s.flow(T0 + 2 * HOUR + MIN, 'phase', 'gate')).warnings).toContain('active time 2h01m is past the 2h')
    expect((await s.flow(T0 + 2 * HOUR + MIN, 'budget', '--fix-round')).code).toBe(1)
    expect((await s.flow(T0 + 2 * HOUR + MIN, 'budget', '--long-run')).code).toBe(1)
    expect((await s.flow(T0 + 2 * HOUR + MIN, 'budget', '--review')).code).toBe(0)
  }))

  test('its clock leaves out the user\'s time and keeps the workers\' time; a new bugfix starts at zero', () => inRepo(async s => {
    await s.flow(T0, 'start', 'bugfix')
    await s.stop(T0 + 10 * MIN, 'I need the log file. Can you send it?')
    await s.say(T0 + 5 * HOUR, 'here it is')
    await s.stop(T0 + 5 * HOUR + 10 * MIN, 'The reviewer reads the diff.')
    await s.say(T0 + 5 * HOUR + 40 * MIN, WAKE)
    expect(await s.flowUsed(T0 + 5 * HOUR + 40 * MIN)).toMatchObject({ activeMs: 50 * MIN })
    await s.flow(T0 + 6 * HOUR, 'end')
    expect((await s.flow(T0 + 6 * HOUR, 'budget')).code).toBe(1)
    await s.flow(T0 + 7 * HOUR, 'start', 'bugfix')
    expect(await s.flowUsed(T0 + 7 * HOUR)).toMatchObject({ activeMs: 0, reviews: 0 })
  }))

  test('research inside the bugfix runs on the same clock', () => inRepo(async s => {
    await s.flow(T0, 'start', 'bugfix')
    await s.flow(T0 + MIN, 'start', 'research')
    expect((await s.flow(T0 + HOUR, 'budget', '--long-run')).code).toBe(0)
    expect(await s.flowUsed(T0 + HOUR)).toMatchObject({ activeMs: HOUR, longRuns: 1 })
  }))
})

describe('the size large is the user\'s choice', () => {
  test('a file that says large counts as standard until `plan set size large` ran', () => withPlan(planDoc({ n: 3, extraFm: 'size: large' }), async (repo, plan) => {
    const s = session(repo)
    await s.plan(T0, 'register', plan)
    const before = await s.plan(T0, 'status')
    expect(before.data['budget']).toMatchObject({ size: 'standard', limits: { hours: 3, tasks: 16 } })
    expect(before.warnings).toContain('only the user chooses that size')
    const io = memIO(true)
    await runPlan(['validate', plan, '--strict'], io, ctxAt(repo, T0))
    expect(io.out()).toContain('only the user chooses that size')

    await s.plan(T0, 'set', 'size', 'large')
    const after = await s.plan(T0, 'status')
    expect(after.data['budget']).toMatchObject({ size: 'large', limits: { hours: 6, tasks: 30 } })
    expect(after.warnings).not.toContain('only the user chooses that size')
    await s.plan(T0, 'set', 'size', 'standard')
    writeFileSync(plan, planDoc({ n: 3, extraFm: 'size: large' }))
    expect((await s.plan(T0, 'status')).data['budget']).toMatchObject({ size: 'standard' })
  }))

  for (const h of HARNESSES) {
    test(`${h}: the agent's own command is held until the user says yes`, () => withPlan(DRAFT, async (repo, plan) => {
      const s = session(repo, h)
      await s.plan(T0, 'register', plan)
      const command = 'buracle plan set size large'
      const held = await s.tool(T0, { command })
      expect(held).toMatchObject({ action: 'deny', hook: 'H20' })
      expect(held.action === 'deny' ? held.reason : '').toContain('up to 6 active hours')
      await s.say(T0 + MIN, 'yes')
      expect((await s.tool(T0 + 2 * MIN, { command })).action).toBe('allow')
      expect((await s.tool(T0 + 2 * MIN, { command: 'buracle plan set size standard' })).action).toBe('allow')
    }))
  }
})

import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runFlow } from '../../src/cli/commands/flow'
import { runPlan } from '../../src/cli/commands/plan'
import { HARNESSES, type Harness } from '../../src/core/events'
import { prompt, stop } from '../../src/adapters/shared/pipeline/index'
import { userConfigFile } from '../../src/engine/paths'
import { analyzePlan } from '../../src/workflow/plan-file'
import { withEnv, withSandbox } from '../helpers/sandbox'
import { fakeDeps } from '../adapters/shared/pipeline/helpers'
import { ctxAt, g, makeRepo, memIO, planDoc, write } from './fixture'

const T0 = Date.UTC(2026, 9, 8, 9, 0, 0)
const MIN = 60_000
const HOUR = 60 * MIN

interface Budget {
  size: string
  sizeFrom: string
  limits: { hours: number, tasks: number, fullChecks: number, reviews: number, fixRounds: number, judgeRounds: number }
  used: { activeMs: number, wallMs: number, pausedMs: number, tasks: number, fullChecks: number, reviews: number, fixRounds?: number, judgeRounds?: number }
  phases: Array<{ id: string, ms: number }>
  over: string[]
}

interface Out { code: number, data: Record<string, unknown>, warnings: string[] }

/** One `buracle plan …` (or `buracle flow …`) run through the command's entry, in the given harness's session. */
function cli(repo: string, h: Harness = 'claude', sid = 'budget-session') {
  const call = async (cmd: typeof runPlan, args: string[], at: number, json = true): Promise<Out & { text: string }> => {
    const io = memIO(json)
    const session = args[0] === 'validate' ? [] : ['--session', sid, '--harness', h]
    const code = await cmd([...args, ...session], io, ctxAt(repo, at))
    const data = json ? JSON.parse(io.out()) as Record<string, unknown> : {}
    const warnings = io.err().split('\n').filter(l => l.includes('warning: ')).map(l => l.slice(l.indexOf('warning: ') + 9))
    return { code, data, warnings, text: io.out() }
  }
  return {
    plan: (at: number, ...args: string[]) => call(runPlan, args, at),
    planText: (at: number, ...args: string[]) => call(runPlan, args, at, false),
    flow: (at: number, ...args: string[]) => call(runFlow, args, at),
  }
}

function budgetOf(o: Out): Budget {
  return o.data['budget'] as Budget
}

async function planRepo(root: string, doc = planDoc({ n: 3, approved: true, status: 'APPROVED' })): Promise<{ repo: string, plan: string }> {
  const repo = await makeRepo(root)
  mkdirSync(join(repo, 'docs', 'plan-build'), { recursive: true })
  const plan = join(repo, 'docs', 'plan-build', '2026-10-08-rate-limit.md')
  writeFileSync(plan, doc)
  return { repo, plan }
}

describe('plan run size and budget', () => {
  test('set size writes the frontmatter and status shows that size\'s limits; without one the plan.size config decides', () => withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const { repo, plan } = await planRepo(root)
    const b = cli(repo)
    expect((await b.plan(T0, 'register', plan)).code).toBe(0)

    write(userConfigFile(), 'version: 1\nplan:\n  size: large\n')
    const byConfig = budgetOf(await b.plan(T0, 'status'))
    expect({ size: byConfig.size, from: byConfig.sizeFrom, judge: byConfig.limits.fixRounds }).toEqual({ size: 'large', from: 'config', judge: 2 })

    const set = await b.plan(T0, 'set', 'size', 'small')
    expect(set.code).toBe(0)
    expect(analyzePlan(readFileSync(plan, 'utf8')).size).toBe('small')
    const small = budgetOf(await b.plan(T0, 'status'))
    expect({ size: small.size, from: small.sizeFrom, tasks: small.limits.tasks, fullChecks: small.limits.fullChecks, fix: small.limits.fixRounds })
      .toEqual({ size: 'small', from: 'plan', tasks: 6, fullChecks: 3, fix: 1 })

    expect((await b.plan(T0, 'set', 'size', 'huge')).code).toBe(1)
  })))

  test('active time leaves out the time the run was paused; the phases carry their own durations', () => withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const { repo, plan } = await planRepo(root)
    const b = cli(repo)
    await b.plan(T0, 'register', plan, '--phase', 'implement')
    await b.flow(T0, 'start', 'plan-build')
    await b.flow(T0 + 30 * MIN, 'phase', 'implement')
    await b.plan(T0 + 1 * HOUR, 'pause', '--kind', 'decision', '--reason', 'waiting for a key')
    await b.plan(T0 + 3 * HOUR, 'resume')
    await b.flow(T0 + 3 * HOUR + 30 * MIN, 'phase', 'verify')

    const st = await b.plan(T0 + 4 * HOUR, 'status')
    const v = budgetOf(st)
    expect({ wall: v.used.wallMs, paused: v.used.pausedMs, active: v.used.activeMs }).toEqual({ wall: 4 * HOUR, paused: 2 * HOUR, active: 2 * HOUR })
    expect(v.phases.map(p => [p.id, p.ms])).toEqual([['implement', 3 * HOUR + 30 * MIN], ['verify', 30 * MIN]])
    expect((await b.planText(T0 + 4 * HOUR, 'status')).text).toContain('active 2h of 3h (wall 4h, waiting for the user 2h)')
  })))

  test('full-check runs and review launches are counted; passing a limit warns with the hand-back, the stop guard says the same', () => withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const { repo, plan } = await planRepo(root)
    const b = cli(repo)
    await b.plan(T0, 'register', plan)
    await b.plan(T0, 'set', 'size', 'small')

    for (let i = 1; i <= 3; i++) {
      const r = await b.plan(T0, 'budget', '--full-check')
      expect(budgetOf(r).used.fullChecks).toBe(i)
      expect(r.warnings).toEqual([])
    }
    const fourth = await b.plan(T0, 'budget', '--full-check')
    expect(fourth.warnings.join('\n')).toContain('4 full-check runs are more than the 3 of a small run')
    expect(fourth.warnings.join('\n')).toContain('buracle plan pause --kind decision --reason "budget:')

    expect((await b.plan(T0, 'review', 'start', '--role', 'plan')).warnings).toEqual([])
    expect((await b.plan(T0, 'review', 'start', '--role', 'changes')).warnings).toEqual([])
    const third = await b.plan(T0, 'review', 'start', '--role', 'changes')
    expect(third.warnings.join('\n')).toContain('review launch 3 is past the 2 of a small run')
    expect(budgetOf(await b.plan(T0, 'status')).used.reviews).toBe(3)
  })))

  test('the fix-round counter names the last round at the cap and warns past it', () => withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const { repo, plan } = await planRepo(root)
    const b = cli(repo)
    await b.plan(T0, 'register', plan)
    await b.plan(T0, 'set', 'size', 'small')
    const last = await b.planText(T0, 'set', 'iterations', '1')
    expect(last.text).toContain('This is the last fix round a small run allows')
    expect(last.warnings).toEqual([])
    const past = await b.plan(T0, 'set', 'iterations', '2')
    expect(past.warnings.join('\n')).toContain('fix round 2 is past the 1 of a small run')
  })))

  test('validate warns about a plan with more tasks than its size allows (budget-tasks), and not within it', () => withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const { repo, plan } = await planRepo(root, planDoc({ n: 7, extraFm: 'size: small' }))
    const b = cli(repo)
    const small = await b.plan(T0, 'validate', plan, '--strict')
    expect((small.data['findings'] as Array<{ code: string }>).map(f => f.code)).toContain('budget-tasks')
    writeFileSync(plan, readFileSync(plan, 'utf8').replace('size: small', 'size: standard'))
    const standard = await b.plan(T0, 'validate', plan, '--strict')
    expect((standard.data['findings'] as Array<{ code: string }>).map(f => f.code)).not.toContain('budget-tasks')
  })))
})

describe('a spent budget in the stop guard, in every harness', () => {
  for (const h of HARNESSES) {
    test(`${h}: the guard's block asks for a hand-back once the budget is spent, and not before`, () => withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
      const { repo, plan } = await planRepo(root, planDoc({ n: 2, approved: true, status: 'IN_PROGRESS' }))
      const sid = `stop-${h}`
      const b = cli(repo, h, sid)
      await b.plan(T0, 'register', plan, '--phase', 'implement')
      await b.plan(T0, 'set', 'size', 'small')
      const d = { ...fakeDeps(), harness: h, readOnly: () => false }

      const before = await stop({ harness: h, sessionId: sid, cwd: repo, now: T0 + HOUR }, d)
      expect(before.decision.action).toBe('block')
      expect(before.decision.action === 'block' ? before.decision.reason : '').not.toContain('run budget')

      const after = await stop({ harness: h, sessionId: sid, cwd: repo, now: T0 + 3 * HOUR }, d)
      const reason = after.decision.action === 'block' ? after.decision.reason : ''
      expect(reason).toContain('the run budget of this small plan is used (active time 3h is past the 2 h of a small run)')
      expect(reason).toContain('buracle plan pause --kind decision --reason "budget:')

      await b.plan(T0 + 3 * HOUR, 'pause', '--kind', 'decision', '--reason', 'budget: two tasks open')
      expect((await stop({ harness: h, sessionId: sid, cwd: repo, now: T0 + 3 * HOUR + MIN }, d)).decision.action).toBe('allow')

      // The user grants one more round: the guard holds the run again, without the hand-back note.
      await b.plan(T0 + 3 * HOUR + 2 * MIN, 'resume')
      await b.plan(T0 + 3 * HOUR + 2 * MIN, 'budget', '--grant')
      const granted = await stop({ harness: h, sessionId: sid, cwd: repo, now: T0 + 3 * HOUR + 10 * MIN }, d)
      expect(granted.decision.action).toBe('block')
      expect(granted.decision.action === 'block' ? granted.decision.reason : '').not.toContain('run budget')
    })))
  }
})

describe('review fixes: the tree a full check proved, paused time, fix tasks and waves', () => {
  test('the full-check run records the tree: a committed, a staged or an unstaged edit and a new file make it stale; a plan edit does not, and an unchanged tracked file is never read', () => withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const { repo, plan } = await planRepo(root, planDoc({ n: 1, done: 1, approved: true, status: 'COMPLETE', evidence: true }))
    const b = cli(repo)
    await b.plan(T0, 'register', plan, '--phase', 'verify')
    write(join(repo, 'src', 'limit.ts'), 'export const limit = 100\n')
    // A large tracked file the run never touches, with times well before the commit so git's stat cache trusts it.
    const weights = join(repo, 'data', 'weights.bin')
    write(weights, 'w'.repeat(4096))
    utimesSync(weights, (T0 - HOUR) / 1000, (T0 - HOUR) / 1000)
    await g(repo, 'add', '-A')
    await g(repo, 'commit', '-q', '-m', 'task 1')
    const tree = async () => ((await b.plan(T0, 'status')).data['budget'] as { tree: { state: string } }).tree.state
    expect(await tree()).toBe('unknown')

    await b.plan(T0, 'budget', '--full-check')
    expect(await tree()).toBe('unchanged')
    writeFileSync(plan, readFileSync(plan, 'utf8') + '\n| Final run | `bun test` | pass |\n')
    expect(await tree()).toBe('unchanged')

    // A worktree run commits every task, so git status is empty before and after; the same-sized edit still counts.
    write(join(repo, 'src', 'limit.ts'), 'export const limit = 200\n')
    await g(repo, 'commit', '-q', '-am', 'fix after the result review')
    expect(await tree()).toBe('changed')
    const approve = await b.plan(T0, 'approve-result')
    expect(approve.warnings.join('\n')).toContain('the tree changed after the last full-check run')

    await b.plan(T0, 'budget', '--full-check')
    expect(await tree()).toBe('unchanged')
    write(join(repo, 'src', 'new.ts'), 'export {}\n')
    expect(await tree()).toBe('changed')
    await b.plan(T0, 'budget', '--full-check')
    write(join(repo, 'README.md'), '# demo!\n')
    expect(await tree()).toBe('changed')

    // A staged edit counts.
    await b.plan(T0, 'budget', '--full-check')
    write(join(repo, 'src', 'limit.ts'), 'export const limit = 300\n')
    await g(repo, 'add', 'src/limit.ts')
    expect(await tree()).toBe('changed')

    // The fingerprint takes an unchanged tracked file from git's index: a file nobody can read still proves nothing changed.
    await b.plan(T0, 'budget', '--full-check')
    chmodSync(weights, 0o000)
    try {
      expect(await tree()).toBe('unchanged')
      const full = await b.plan(T0, 'budget', '--full-check')
      expect(full.code).toBe(0)
      expect(await tree()).toBe('unchanged')
    } finally {
      chmodSync(weights, 0o644)
    }
    write(join(repo, 'README.md'), '# demo!!\n')
    expect((await b.plan(T0, 'verify')).warnings.join('\n')).toContain('the tree changed after the last full-check run')
  })))

  test('a pause and a resume typed as prompts count as paused time, and so does a pause that a new session finds', () => withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const { repo, plan } = await planRepo(root)
    const b = cli(repo, 'codex', 'prompt-session')
    await b.plan(T0, 'register', plan, '--phase', 'implement')
    const d = { ...fakeDeps(), harness: 'codex' as const, routePrompt: async () => undefined, readOnly: () => false, contextWarning: () => undefined }
    const say = (text: string, at: number) => prompt({ harness: 'codex', sessionId: 'prompt-session', cwd: repo, text, now: at }, d)
    await say('wait', T0 + HOUR)
    await say('continue', T0 + 2 * HOUR)
    const used = budgetOf(await b.plan(T0 + 3 * HOUR, 'status')).used
    expect({ paused: used.pausedMs, active: used.activeMs }).toEqual({ paused: HOUR, active: 2 * HOUR })

    // The run pauses in this session; a new session registers the same plan two hours later.
    await b.plan(T0 + 3 * HOUR, 'pause', '--kind', 'decision', '--reason', 'which cache?')
    const next = cli(repo, 'codex', 'next-session')
    await next.plan(T0 + 5 * HOUR, 'register', plan, '--phase', 'implement')
    expect(budgetOf(await next.plan(T0 + 6 * HOUR, 'status')).used.pausedMs).toBe(3 * HOUR)
  })))

  test('fix tasks appended at the task cap during a fix round raise no hand-back; the task limit is a planning check', () => withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const { repo, plan } = await planRepo(root, planDoc({ n: 7, approved: true, status: 'IN_PROGRESS', extraFm: 'size: small' }))
    const b = cli(repo, 'claude', 'fix-round')
    await b.plan(T0, 'register', plan, '--phase', 'plan')
    expect(budgetOf(await b.plan(T0, 'status')).over.join('\n')).toContain('7 tasks are more than the 6 of a small run')
    await b.plan(T0, 'set', 'phase', 'implement')
    expect(budgetOf(await b.plan(T0, 'status')).over).toEqual([])
    const d = { ...fakeDeps(), harness: 'claude' as const, readOnly: () => false }
    const r = await stop({ harness: 'claude', sessionId: 'fix-round', cwd: repo, now: T0 + MIN }, d)
    expect(r.decision.action === 'block' ? r.decision.reason : '').not.toContain('run budget')
  })))

  test('validate warns about a Waves: line with more waves than the size allows (budget-waves)', () => withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const doc = planDoc({ n: 4, extraFm: 'size: small' }).replace('## Tasks', '## Approach\nTwo waves.\nWaves: 1-2 · 3-4\n\n## Tasks')
    const { repo, plan } = await planRepo(root, doc)
    const b = cli(repo)
    const codes = async () => ((await b.plan(T0, 'validate', plan, '--strict')).data['findings'] as Array<{ code: string }>).map(x => x.code)
    expect(await codes()).toContain('budget-waves')
    writeFileSync(plan, doc.replace('size: small', 'size: standard'))
    expect(await codes()).not.toContain('budget-waves')
  })))
})

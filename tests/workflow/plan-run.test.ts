import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stop } from '../../src/adapters/shared/pipeline/index'
import { runFlow } from '../../src/cli/commands/flow'
import { runPlan } from '../../src/cli/commands/plan'
import { HARNESSES, type Harness } from '../../src/core/events'
import { validatePlan } from '../../src/core/plan/format'
import { planRunFile } from '../../src/workflow/plan-run'
import { withEnv, withSandbox } from '../helpers/sandbox'
import { fakeDeps } from '../adapters/shared/pipeline/helpers'
import { ctxAt, g, makeRepo, memIO, planDoc, write } from './fixture'

const T0 = Date.UTC(2026, 9, 8, 9, 0, 0)
const HOUR = 3_600_000
const LIMIT = /budget|run size|(?:the|its) limit|too many|judge rounds|fix rounds|split the (?:goal|work)|active (?:time|hours)/i

interface Out { code: number, data: Record<string, unknown>, warnings: string[], err: string }

function cli(repo: string, h: Harness = 'claude', sid = 'run-session') {
  const call = async (cmd: typeof runPlan, args: string[], at: number): Promise<Out> => {
    const io = memIO(true)
    const code = await cmd([...args, ...(args[0] === 'validate' ? [] : ['--session', sid, '--harness', h])], io, ctxAt(repo, at))
    let data: Record<string, unknown> = {}
    try { data = JSON.parse(io.out()) as Record<string, unknown> } catch { /* a usage error prints no JSON */ }
    const warnings = io.err().split('\n').filter(l => l.includes('warning: ')).map(l => l.slice(l.indexOf('warning: ') + 9))
    return { code, data, warnings, err: io.err() }
  }
  return { plan: (at: number, ...args: string[]) => call(runPlan, args, at), flow: (at: number, ...args: string[]) => call(runFlow, args, at) }
}

async function planRepo(root: string, doc: string): Promise<{ repo: string, plan: string }> {
  const repo = await makeRepo(root)
  mkdirSync(join(repo, 'docs', 'plan-build'), { recursive: true })
  const plan = join(repo, 'docs', 'plan-build', '2026-10-08-rate-limit.md')
  writeFileSync(plan, doc)
  return { repo, plan }
}
const inPlan = (doc: string, fn: (repo: string, plan: string) => Promise<void>) => withSandbox(({ root }) => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
  const { repo, plan } = await planRepo(root, doc)
  await fn(repo, plan)
}))

describe('the tree a full check proved', () => {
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
    const tree = async () => ((await b.plan(T0, 'status')).data['tree'] as { state: string }).state
    expect(await tree()).toBe('unknown')

    await b.plan(T0, 'full-check')
    expect(await tree()).toBe('unchanged')
    writeFileSync(plan, readFileSync(plan, 'utf8') + '\n| Final run | `bun test` | pass |\n')
    expect(await tree()).toBe('unchanged')

    // A worktree run commits every task, so git status is empty before and after; the same-sized edit still counts.
    write(join(repo, 'src', 'limit.ts'), 'export const limit = 200\n')
    await g(repo, 'commit', '-q', '-am', 'fix after the result review')
    expect(await tree()).toBe('changed')
    const approve = await b.plan(T0, 'approve-result')
    expect(approve.warnings.join('\n')).toContain('the tree changed after the last full-check run')

    await b.plan(T0, 'full-check')
    expect(await tree()).toBe('unchanged')
    write(join(repo, 'src', 'new.ts'), 'export {}\n')
    expect(await tree()).toBe('changed')
    await b.plan(T0, 'full-check')
    write(join(repo, 'README.md'), '# demo!\n')
    expect(await tree()).toBe('changed')

    // A staged edit counts.
    await b.plan(T0, 'full-check')
    write(join(repo, 'src', 'limit.ts'), 'export const limit = 300\n')
    await g(repo, 'add', 'src/limit.ts')
    expect(await tree()).toBe('changed')

    // The fingerprint takes an unchanged tracked file from git's index: a file nobody can read still proves nothing changed.
    await b.plan(T0, 'full-check')
    chmodSync(weights, 0o000)
    try {
      expect(await tree()).toBe('unchanged')
      const full = await b.plan(T0, 'full-check')
      expect(full.code).toBe(0)
      expect(await tree()).toBe('unchanged')
    } finally {
      chmodSync(weights, 0o644)
    }
    write(join(repo, 'README.md'), '# demo!!\n')
    expect((await b.plan(T0, 'verify')).warnings.join('\n')).toContain('the tree changed after the last full-check run')
  })))

  test('a tally an earlier version wrote still names the last full check', () => inPlan(planDoc({ n: 1, done: 1, approved: true, status: 'COMPLETE', evidence: true }), async (repo, plan) => {
    const b = cli(repo)
    await b.plan(T0, 'register', plan, '--phase', 'verify')
    await b.plan(T0, 'full-check')
    const file = planRunFile(plan)
    const now = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ ...now, size: 'small', grants: 2, fullChecks: 4, reviews: 3, activeMs: 9 * HOUR }))
    expect((await b.plan(T0 + HOUR, 'status')).data['tree']).toMatchObject({ state: 'unchanged' })
  }))
})

describe('a run has no size, time or round limit', () => {
  test('40 tasks over nine days with many full checks, reviews and fix rounds: no command and no stop names a limit', () => inPlan(planDoc({ n: 40, done: 39, approved: true, status: 'IN_PROGRESS' }), async (repo, plan) => {
    for (const h of HARNESSES) {
      const b = cli(repo, h, `long-${h}`)
      const said: string[] = []
      const run = async (at: number, ...args: string[]): Promise<Out> => { const r = await b.plan(at, ...args); said.push(r.err, ...r.warnings, ...(args[0] === 'status' ? [JSON.stringify(Object.keys(r.data))] : [])); return r }
      await run(T0, 'register', plan, '--phase', 'implement')
      // One harness walks the whole run; the others only meet the plan at its end.
      for (let i = 1; i <= (h === 'claude' ? 9 : 0); i++) {
        const at = T0 + i * 24 * HOUR
        expect((await run(at, 'full-check')).code).toBe(0)
        expect((await run(at, 'set', 'iterations', String(i))).code).toBe(0)
        expect((await run(at, 'review', 'start', '--role', 'changes', '--handle', `r${i}`)).code).toBe(0)
        expect((await run(at, 'review', 'done', '--role', 'changes', '--verdict', 'needs_changes')).code).toBe(0)
        await run(at, 'status')
      }
      const d = (await stop({ harness: h, sessionId: `long-${h}`, cwd: repo, now: T0 + 10 * 24 * HOUR, lastMessage: 'Task 39 is done.' }, { ...fakeDeps(), harness: h, readOnly: () => false })).decision
      expect(d.action).toBe('block')
      said.push(d.action === 'block' ? d.reason : '')
      expect({ h, limits: said.filter(s => LIMIT.test(s)) }).toEqual({ h, limits: [] })
    }
  }))

  test('strict validation takes any number of tasks and criteria', () => {
    const tasks = (n: number): string => Array.from({ length: n }, (_, i) => `### Task ${i + 1}: t${i + 1}\n\n**Objective:** o (C1).\n\n- [ ] Task ${i + 1} done\n`).join('\n')
    const rows = Array.from({ length: 25 }, (_, i) => `| C${i + 1}${i === 0 ? ' (oracle)' : ''} | claim ${i + 1} | check | open |`).join('\n')
    const build = (n: number): string => `---\ncreated: 2026-10-08\nstatus: PENDING\napproved: false\nworktree: false\ntype: Build\nrounds: 0\n---\n# B\n\n## Acceptance Criteria\n| # | Criterion | Evidence | Status |\n|---|---|---|---|\n${rows}\n\n**False pass:** a cached copy. C1 catches it.\n\n## Tasks\n\n${tasks(n)}`
    for (const n of [1, 60]) expect({ n, found: validatePlan(build(n), { strict: true }) }).toEqual({ n, found: [] })
    expect(validatePlan(planDoc({ n: 60 }), { strict: true }).filter(f => LIMIT.test(f.message) || f.code === 'task-count')).toEqual([])
  })
})

describe('plans and commands of an earlier version', () => {
  for (const size of ['small', 'standard', 'large', 'huge']) {
    test(`a half-finished plan with \`size: ${size}\` goes on without an error or a warning about it`, () => inPlan(planDoc({ n: 9, done: 3, approved: true, status: 'IN_PROGRESS', extraFm: `size: ${size}` }), async (repo, plan) => {
      const b = cli(repo)
      const register = await b.plan(T0, 'register', plan, '--phase', 'implement')
      expect({ code: register.code, size: register.err.includes('size') }).toEqual({ code: 0, size: false })
      const status = await b.plan(T0, 'status')
      expect(status.data).toMatchObject({ status: 'IN_PROGRESS', tasks: { done: 3, total: 9 } })
      expect(status.data['budget']).toBeUndefined()
      expect((await b.plan(T0, 'validate', plan, '--strict')).err).not.toMatch(/\bsize\b/)
    }))
  }

  test('the removed commands say what replaced them and change nothing', () => inPlan(planDoc({ n: 2, approved: true, status: 'IN_PROGRESS' }), async (repo, plan) => {
    const b = cli(repo)
    await b.plan(T0, 'register', plan, '--phase', 'implement')
    const before = readFileSync(plan, 'utf8')
    const budget = await b.plan(T0, 'budget', '--full-check')
    expect(budget.code).toBe(1)
    expect(budget.err).toContain('buracle plan full-check')
    expect((await b.plan(T0, 'set', 'size', 'large')).code).toBe(1)
    expect((await b.flow(T0, 'budget', '--review')).code).toBe(1)
    expect(readFileSync(plan, 'utf8')).toBe(before)
  }))
})

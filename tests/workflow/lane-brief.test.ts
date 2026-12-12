import { describe, expect, test } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { runLanes } from '../../src/cli/commands/lanes'
import { groupLanes, openTasks } from '../../src/workflow/lane-brief'
import { withSandbox } from '../helpers/sandbox'
import { ctxAt, g, makeRepo, memIO } from './fixture'

const FIXTURE = join(import.meta.dir, '..', 'fixtures', 'lanes', '2026-12-13-rate-limit.md')

interface BriefJson { ok: boolean, base: string, baseCommit: string, outDir: string, lanes: Array<{ lane: number, tasks: number[], writes: string[], brief: string }>, kept: unknown[], env: Record<string, string> }

async function brief(cwd: string, ...argv: string[]): Promise<{ code: number, json: BriefJson, err: string }> {
  const io = memIO(true)
  const code = await runLanes(['brief', ...argv], io, ctxAt(cwd))
  return { code, json: io.json<BriefJson>(), err: io.err() }
}

describe('lane grouping', () => {
  test('open tasks with disjoint files are separate lanes; a shared file or a Depends on line joins them; ticked tasks are left out', () => {
    const tasks = openTasks(readFileSync(FIXTURE, 'utf8'))
    expect(tasks.map(t => t.n)).toEqual([2, 3, 4, 5, 6])
    expect(tasks.find(t => t.n === 5)?.dependsOn).toEqual([3])
    const g1 = groupLanes(tasks)
    expect(g1.lanes.map(l => l.tasks.map(t => t.n))).toEqual([[2], [3, 5], [4, 6]])
    expect(g1.lanes[1]?.writes).toEqual(['src/limit/middleware.ts', 'src/server.ts', 'tests/limit/middleware.test.ts'])
  })

  test('a task with no Files list keeps its whole group with the lead', () => {
    const tasks = openTasks(readFileSync(FIXTURE, 'utf8')).map(t => t.n === 3 ? { ...t, writes: [] } : t)
    const r = groupLanes(tasks)
    expect(r.lanes.map(l => l.tasks.map(t => t.n))).toEqual([[2], [4, 6]])
    expect(r.kept.map(k => k.task)).toEqual([3, 5])
  })
})

describe('buracle lanes brief', () => {
  test('writes one self-contained brief per lane, with the base, the write set and the report format', () => withSandbox(async sb => {
    const repo = await makeRepo(sb.root)
    await g(repo, 'switch', '-q', '-c', 'dev')
    const plan = join(repo, 'docs', 'plan-build', '2026-12-13-rate-limit.md')
    mkdirSync(join(repo, 'docs', 'plan-build'), { recursive: true })
    copyFileSync(FIXTURE, plan)
    const r = await brief(repo, plan, '--json')
    expect(r.code).toBe(0)
    const head = await g(repo, 'rev-parse', 'HEAD')
    expect(r.json).toMatchObject({ ok: true, base: 'dev', baseCommit: head, env: { BURACLE_ORCHESTRATED: 'worker' }, kept: [] })
    expect(r.json.outDir).toBe(join(realpathSync(join(repo, '.git')), 'buracle', 'lanes', 'rate-limit'))
    expect(r.json.lanes.map(l => l.tasks)).toEqual([[2], [3, 5], [4, 6]])
    const text = readFileSync(r.json.lanes[1]?.brief ?? '', 'utf8')
    for (const part of ['## Goal', '## Inputs', '## Your tasks', '## Where to work', '## Tool routing', '## Write set', '## Do not touch', '## Budget', '## Report']) expect(text).toContain(part)
    expect(text).toContain('### Task 3: Middleware')
    expect(text).toContain('### Task 5: Wire the middleware')
    expect(text).not.toContain('### Task 2:')
    expect(text).toContain(`\`dev\` at commit \`${head}\``)
    expect(text).toContain('- `src/server.ts`')
    expect(text).toContain("Other lanes' files: `README.md`, `src/config.ts`, `tests/config.test.ts`.")
    expect(text).toContain('status: done | blocked | no_progress')
    expect(text).toContain('BURACLE_ORCHESTRATED=worker')
    expect(text).toContain('Clients get a 429')
    // The briefs live in the common git dir: every worktree reads them and git never tracks them.
    expect(await g(repo, 'status', '--porcelain', '--untracked-files=all')).toBe('?? docs/plan-build/2026-12-13-rate-limit.md')
  }))

  test('--tasks narrows the lanes, --base must exist, and a plan with nothing to hand out is an error', () => withSandbox(async sb => {
    const repo = await makeRepo(sb.root)
    const r = await brief(repo, FIXTURE, '--tasks', '2,4', '--out', join(sb.root, 'briefs'), '--json')
    expect(r.json.lanes.map(l => l.tasks)).toEqual([[2], [4]])
    expect(existsSync(join(sb.root, 'briefs', 'lane-2.md'))).toBe(true)
    expect(r.err).not.toContain('only one independent lane')
    expect((await brief(repo, FIXTURE, '--base', 'nope', '--json')).json).toMatchObject({ ok: false, error: 'no_base' } as never)
    expect((await brief(repo, FIXTURE, '--tasks', '1', '--json')).json).toMatchObject({ ok: false, error: 'no_lanes' } as never)
  }))
})

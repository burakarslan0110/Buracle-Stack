import { describe, expect, test } from 'bun:test'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { runReviewScope } from '../../src/cli/commands/review-scope'
import { runWorktree } from '../../src/cli/commands/worktree'
import { planRegister } from '../../src/workflow/plan'
import { reviewScope } from '../../src/workflow/review-scope'
import { worktreeCreate, worktreeDetect } from '../../src/workflow/worktree'
import { withEnv, withSandbox } from '../helpers/sandbox'
import { SESSION, ctxAt, g, makeRepo, memIO, planDoc, write } from './fixture'

// A repository whose work branch is `dev`, two commits ahead of `main`, and a worktree something else made with a
// plain `git worktree add -b lane-1 <path> dev` (as an orchestrator does), with one commit of its own.
async function orchestratorWorktree(root: string): Promise<{ repo: string, wt: string }> {
  const repo = await makeRepo(root)
  await g(repo, 'switch', '-q', '-c', 'dev')
  for (const n of [1, 2]) {
    write(join(repo, `dev-${n}.txt`), `${n}\n`)
    await g(repo, 'add', '.')
    await g(repo, 'commit', '-q', '-m', `dev ${n}`)
  }
  await g(repo, 'switch', '-q', 'main')
  const wt = join(root, 'orchestrator', 'lane-1')
  await g(repo, 'worktree', 'add', '-q', '-b', 'lane-1', wt, 'dev')
  write(join(wt, 'lane.txt'), 'lane work\n')
  await g(wt, 'add', '.')
  await g(wt, 'commit', '-q', '-m', 'lane work')
  return { repo, wt: realpathSync(wt) }
}

async function cli(run: typeof runWorktree, cwd: string, ...argv: string[]): Promise<Record<string, unknown>> {
  const io = memIO(true)
  await run(argv, io, ctxAt(cwd))
  return io.json()
}

describe('a worktree Buracle Stack did not create', () => {
  test('worktree detect counts it as the work\'s worktree, with the base its branch was created from', () => withSandbox(async sb => {
    const { wt } = await orchestratorWorktree(sb.root)
    const d = (await worktreeDetect(ctxAt(wt), SESSION)).data
    expect(d).toMatchObject({ inWorktree: true, managed: false, path: wt, branch: 'lane-1', base: 'dev', baseSource: 'reflog', slug: null })
  }))

  test('review-scope diffs against the base the branch was created from, not the default branch', () => withSandbox(async sb => {
    const { wt } = await orchestratorWorktree(sb.root)
    const s = await cli(runReviewScope, wt, '--json')
    expect(s).toMatchObject({ mode: 'branch', base_ref: 'dev', diff_range: 'dev...lane-1', ahead: 1 })
    expect(s['warning']).toBeUndefined()
  }))

  test('worktree branch records the worktree\'s own branch and switches nothing', () => withSandbox(async sb => {
    const { wt } = await orchestratorWorktree(sb.root)
    const r = await cli(runWorktree, wt, 'branch', 'rate-limit', '--json')
    expect(r).toMatchObject({ created: false, switched: false, adopted: true, external: true, branch: 'lane-1', base: 'dev' })
    expect(await g(wt, 'branch', '--show-current')).toBe('lane-1')
    expect(await g(wt, 'branch', '--list', 'plan-build/*')).toBe('')
    expect(await cli(runReviewScope, wt, '--json')).toMatchObject({ base_ref: 'dev', diff_range: 'dev...lane-1', slug: 'rate-limit' })
  }))

  test('without a creation entry in the reflog, the closest of the default branches and the main checkout\'s branch is the base', () => withSandbox(async sb => {
    const { repo } = await orchestratorWorktree(sb.root)
    await g(repo, 'switch', '-q', 'dev')
    await g(repo, 'update-ref', 'refs/heads/lane-2', 'dev')
    const wt2 = join(sb.root, 'orchestrator', 'lane-2')
    await g(repo, 'worktree', 'add', '-q', wt2, 'lane-2')
    const d = (await worktreeDetect(ctxAt(wt2), undefined)).data
    expect(d).toMatchObject({ inWorktree: true, managed: false, branch: 'lane-2', base: 'dev', baseSource: 'closest' })
  }))

  test('review-scope from inside the worktree reviews that worktree, not the worktree of the session\'s plan', () => withSandbox(async sb => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
    const { repo, wt } = await orchestratorWorktree(sb.root)
    const plan = join(repo, 'docs', 'plans', '2026-10-08-rate-limit.md')
    write(plan, planDoc({ status: 'IN_PROGRESS', approved: true }))
    await planRegister(plan, undefined, ctxAt(repo), SESSION)
    const own = (await worktreeCreate('rate-limit', {}, ctxAt(repo), SESSION)).data
    expect(own['created']).toBe(true)
    const r = await reviewScope(undefined, ctxAt(wt), SESSION)
    expect(r.data).toMatchObject({ base_ref: 'dev', diff_range: 'dev...lane-1', branch: 'lane-1' })
    // From the main checkout the session's plan worktree is still the answer.
    expect((await reviewScope(undefined, ctxAt(repo), SESSION)).data).toMatchObject({ mode: 'worktree', slug: 'rate-limit' })
  })))

  test('the main checkout and a worktree of Buracle Stack\'s own keep their answers', () => withSandbox(async sb => {
    const { repo } = await orchestratorWorktree(sb.root)
    expect((await worktreeDetect(ctxAt(repo), undefined)).data).toMatchObject({ inWorktree: false })
    const created = await cli(runWorktree, repo, 'create', 'own', '--json')
    const own = (await worktreeDetect(ctxAt(String(created['path'])), undefined)).data
    expect(own).toMatchObject({ inWorktree: true, managed: true, slug: 'own', base: 'main' })
  }))
})

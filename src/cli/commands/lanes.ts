import type { CommandIO } from '../router'
import { parseCommandArgs, strFlag } from '../../workflow/args'
import { lanesBrief, type BriefOptions } from '../../workflow/lane-brief'
import { emit, processCtx, usageError, warnCwdGone, type WorkflowCtx } from '../../workflow/result'

export const name = 'lanes'
export const summary = 'Lane briefs for workers outside the harness (an orchestrator, another terminal)'
export const usage = `Usage: buracle lanes brief <plan-or-contract> [--tasks <n,n>] [--base <ref>] [--out <dir>] [--budget <text>] [--json]

  brief      write one self-contained brief per independent lane of the open tasks of a plan or a
             goal-build contract, for a worker that something outside the harness runs (an
             orchestrator, or the user in another terminal). Open tasks that write a common file
             (their **Files:** lists) or name each other under "Depends on:" share a lane, in task
             order; a task with no **Files:** list stays with the lead. Each brief holds the goal,
             the inputs, the task cards, a hint on tools, the write set, what not to touch,
             when to stop, the report format (done, blocked or no_progress, with evidence) and the
             base branch. Prints {lanes: [{lane, tasks, writes, brief}], kept, base, outDir}.
             --tasks    only these task numbers
             --base     the local branch the lanes start from and merge back into (default: the
                        current branch; a tag, a commit or a detached HEAD is refused)
             --out      the folder for the briefs (default: <git common dir>/buracle/lanes/<slug>/,
                        shared by every worktree and never committed); a lane-<k>.md left there
                        by an earlier run with more lanes is removed
             --budget   a limit for the workers, in your words (default: none)

A worker that runs a brief changes no plan state, registers no plan and asks no user: Buracle
Stack recognizes the brief in the worker's prompt, enforces that and never holds its turn, under any
orchestrator or none. BURACLE_ORCHESTRATED=worker in its environment does the same.
The lead verifies each report, merges the lane branches and ticks the boxes.
Exit codes: 0 ok · 1 error.`

export async function runLanes(argv: string[], io: CommandIO, ctx: WorkflowCtx): Promise<number> {
  const parsed = parseCommandArgs(argv, { tasks: 'string', base: 'string', out: 'string', budget: 'string' })
  const [sub, ...pos] = parsed.positional
  const out = (r: Parameters<typeof emit>[3]) => emit(io, io.flags.json, `buracle lanes${sub !== undefined ? ` ${sub}` : ''}`, r)
  const problems = [...parsed.errors]
  if (sub === undefined) problems.push('missing subcommand')
  else if (sub !== 'brief') problems.push(`unknown subcommand '${sub}'`)
  if (sub === 'brief' && pos[0] === undefined) problems.push('missing <plan-or-contract>')
  if (pos.length > 1) problems.push(`unexpected argument '${pos[1]}'`)
  if (problems.length > 0) return out(usageError(usage, problems))
  const o: BriefOptions = {}
  for (const k of ['tasks', 'base', 'out', 'budget'] as const) {
    const v = strFlag(parsed.flags, k)
    if (v !== undefined) o[k] = v
  }
  return out(await lanesBrief(pos[0], o, ctx))
}

export async function run(argv: string[], io: CommandIO): Promise<number> {
  const ctx = processCtx()
  warnCwdGone(io, 'buracle lanes', ctx)
  return runLanes(argv, io, ctx)
}

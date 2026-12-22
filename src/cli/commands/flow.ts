import { FLOW_BUDGETS } from '../../core/flow/budget'
import { FLOW_CATALOG, FLOW_WORKFLOWS } from '../../core/flow/catalog'
import { boolFlag, parseCommandArgs, strFlag, type FlagKind } from '../../workflow/args'
import { FLOW_COUNT_FLAGS, flowBudgetCmd, flowEndCmd, flowPhaseCmd, flowStartCmd, flowStepCmd } from '../../workflow/flow'
import { emit, isResult, needSession, processCtx, usageError, warnCwdGone, type CmdResult, type WorkflowCtx } from '../../workflow/result'
import type { CommandIO } from '../router'

export const name = 'flow'
export const summary = 'Record the progress of a running workflow (start, phase, step, budget, end)'
export const usage = `Usage: buracle flow start <workflow> [--title "<t>"] [--json]
       buracle flow phase <phase> [--note "<text>"] [--json]
       buracle flow step "<text>" [--done <n>] [--total <m>] [--json]
       buracle flow budget [--review | --fix-round | --long-run | --grant] [--json]
       buracle flow end [--outcome done|failed|cancelled] [--json]

  start   the workflow begins (idempotent while it is the one running; a workflow the
          person starts begins a new run, one a skill loads inside another nests:
          requirements > research)
  phase   the running workflow enters a phase (a catalogued workflow takes only its
          own phase ids, below; any other workflow takes any kebab-case id)
  step    what it is doing now, with an optional count (--done 2 --total 5)
  budget  what a workflow without a plan file has used of its budget. --review counts a
          reviewer launch, wherever the reviewer runs; --fix-round a round of fixes after
          the review or a failed final check; --long-run a measurement or test run of
          more than about ten minutes: run it before the work starts, and only when it
          is counted. A count past the limit is refused (exit 1): hand back to the user.
          --grant records one more round the user agreed to. Active time leaves out the
          time the run waited for the user; a wait for workers counts.
${Object.entries(FLOW_BUDGETS).map(([id, b]) => `          ${id}: ${b.hours} hours, ${b.reviews} review, ${b.fixRounds} fix round, ${b.longRuns} long runs`).join('\n')}
  end     the running workflow ended (default outcome: done)

Phases of the catalogued workflows:
${FLOW_WORKFLOWS.map(id => `  ${id.padEnd(13)} ${(FLOW_CATALOG[id]?.phases ?? []).map(p => p.id).join(' ')}`).join('\n')}

Session (every subcommand): --session <id> wins (harness from --harness or the environment);
otherwise the ids each harness sets, as for 'buracle plan'. The writers exit 2 without a
session. The record: ~/.buracle/sessions/<harness>/<session>/flow.json.

Exit codes: 0 ok · 1 error (usage, nothing running for phase, step or budget,
a spent budget) · 2 no session.`

const SESSION: Record<string, FlagKind> = { session: 'string', harness: 'string' }
const SPECS: Record<string, Record<string, FlagKind>> = {
  start: { title: 'string', ...SESSION },
  phase: { note: 'string', ...SESSION },
  step: { done: 'string', total: 'string', ...SESSION },
  budget: { review: 'bool', 'fix-round': 'bool', 'long-run': 'bool', grant: 'bool', ...SESSION },
  end: { outcome: 'string', ...SESSION },
}
const ALL: Record<string, FlagKind> = Object.assign({}, ...Object.values(SPECS)) as Record<string, FlagKind>

export async function runFlow(argv: string[], io: CommandIO, ctx: WorkflowCtx): Promise<number> {
  const parsed = parseCommandArgs(argv, ALL)
  const [sub, ...pos] = parsed.positional
  const out = (r: CmdResult) => emit(io, io.flags.json, `buracle flow${sub !== undefined ? ` ${sub}` : ''}`, r)
  if (sub === undefined) return out(usageError(usage, ['missing subcommand']))
  const spec = SPECS[sub]
  if (spec === undefined) return out(usageError(usage, [`unknown subcommand '${sub}'`]))
  const problems = [...parsed.errors]
  for (const f of Object.keys(parsed.flags)) if (spec[f] === undefined) problems.push(`--${f} does not apply to 'flow ${sub}'`)
  const maxPos = sub === 'start' || sub === 'phase' ? 1 : sub === 'step' ? Infinity : 0
  if (pos.length > maxPos) problems.push(`unexpected argument '${pos[maxPos as number] ?? ''}'`)
  if (problems.length > 0) return out(usageError(usage, problems))
  const flags = parsed.flags
  const sflags: { session?: string, harness?: string } = {}
  const sid = strFlag(flags, 'session')
  const h = strFlag(flags, 'harness')
  if (sid !== undefined) sflags.session = sid
  if (h !== undefined) sflags.harness = h

  const s = needSession(sflags, ctx.env)
  if (isResult(s)) return out(s)
  switch (sub) {
    case 'start': {
      const o: { workflow?: string, title?: string } = {}
      if (pos[0] !== undefined) o.workflow = pos[0]
      const title = strFlag(flags, 'title')
      if (title !== undefined) o.title = title
      return out(flowStartCmd(o, ctx, s))
    }
    case 'phase': {
      const o: { phase?: string, note?: string } = {}
      if (pos[0] !== undefined) o.phase = pos[0]
      const note = strFlag(flags, 'note')
      if (note !== undefined) o.note = note
      return out(flowPhaseCmd(o, ctx, s))
    }
    case 'step': {
      const o: { text?: string, done?: string, total?: string } = { text: pos.join(' ') }
      const done = strFlag(flags, 'done')
      const total = strFlag(flags, 'total')
      if (done !== undefined) o.done = done
      if (total !== undefined) o.total = total
      return out(flowStepCmd(o, ctx, s))
    }
    case 'budget': {
      const asked = [...Object.keys(FLOW_COUNT_FLAGS), 'grant'].filter(f => boolFlag(flags, f) === true)
      if (asked.length > 1) return out(usageError(usage, [`give one of ${asked.map(f => `--${f}`).join(', ')} at a time`]))
      const count = asked[0] !== undefined ? FLOW_COUNT_FLAGS[asked[0]] : undefined
      return out(flowBudgetCmd({ ...(count !== undefined ? { count } : {}), grant: asked[0] === 'grant' }, ctx, s))
    }
    default: {
      const outcome = strFlag(flags, 'outcome')
      return out(flowEndCmd(outcome !== undefined ? { outcome } : {}, ctx, s))
    }
  }
}

export async function run(argv: string[], io: CommandIO): Promise<number> {
  const ctx = processCtx()
  warnCwdGone(io, 'buracle flow', ctx)
  return runFlow(argv, io, ctx)
}

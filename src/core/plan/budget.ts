import { parseFrontmatter } from '../frontmatter'

/** The run sizes of plan-build and goal-build (frontmatter `size:`, default `plan.size`). */
export const RUN_SIZES = ['small', 'standard', 'large'] as const
export type RunSize = typeof RUN_SIZES[number]

export function normalizeSize(x: unknown): RunSize | undefined {
  if (typeof x !== 'string') return undefined
  const l = x.trim().toLowerCase()
  return (RUN_SIZES as readonly string[]).includes(l) ? l as RunSize : undefined
}

/** The budget a run size sets. `src/workflow/plan-budget.ts` measures a run against it. */
export interface Budget {
  /** Active hours: wall time since registration, minus the time the run waited for the user. A wait for workers counts. */
  hours: number
  tasks: number
  waves: number
  /** Full suite, type check and build together: once per wave, once on the final tree, once after a merge onto a moved base. */
  fullChecks: number
  /** Review launches (`buracle plan review start`), wherever the reviewer runs; the `reviews.companion` second opinion is not counted. */
  reviews: number
  /** plan-build loops from verify back to implement (`iterations`). */
  fixRounds: number
  /** goal-build judge rounds (`rounds`). */
  judgeRounds: number
}

export const BUDGETS: Readonly<Record<RunSize, Budget>> = {
  small: { hours: 2, tasks: 6, waves: 1, fullChecks: 3, reviews: 2, fixRounds: 1, judgeRounds: 2 },
  standard: { hours: 3, tasks: 16, waves: 3, fullChecks: 5, reviews: 3, fixRounds: 1, judgeRounds: 3 },
  large: { hours: 6, tasks: 30, waves: 5, fullChecks: 7, reviews: 4, fixRounds: 2, judgeRounds: 4 },
}

/** The judge-round cap of a goal-build run file: its own `size:`, else the configured default (passed in, never read here). */
export function judgeRoundCap(planText: string | undefined, defaultSize: unknown): number {
  const own = planText !== undefined && planText !== '' ? normalizeSize(parseFrontmatter(planText).data['size']) : undefined
  return BUDGETS[own ?? normalizeSize(defaultSize) ?? 'standard'].judgeRounds
}

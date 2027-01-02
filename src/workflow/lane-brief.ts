import { readdirSync, unlinkSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { filePaths, pathCovered } from '../core/plan/authoring'
import { parsePlan, planOutline } from '../core/plan/format'
import { ORCHESTRATED_ENV } from '../core/policy/orchestrator'
import { atomicWriteSync, ensureDirSync, readTextSync } from '../engine/fsx'
import { git, repoFacts } from './gitx'
import { slugFromPlanPath } from './plan-file'
import { fail, ok, type CmdResult, type WorkflowCtx } from './result'

/**
 * Lane briefs for external workers: the lead turns the independent open tasks of a plan or a goal-build contract into
 * one self-contained brief per lane, something outside the harness (an orchestrator, or the user in another terminal)
 * runs each, and the report comes back as text. The lead integrates the lanes and ticks the boxes.
 */

export interface BriefTask { n: number, title: string, writes: string[], dependsOn: number[], card: string }
export interface LaneGroup { tasks: BriefTask[], writes: string[] }
export interface Grouping { lanes: LaneGroup[], kept: Array<{ task: number, reason: string }> }

const DEPENDS = /^\s*(?:[-*+]\s+)?\**depends on\**\s*:?\**\s*(.*)$/i

/** The open tasks of a plan, with the files each writes, the open tasks it names under "Depends on:", and its card text. */
export function openTasks(markdown: string): BriefTask[] {
  const plan = parsePlan(markdown)
  const outline = planOutline(markdown)
  const open = new Set(plan.tasks.filter(t => !t.done).map(t => t.n))
  const out: BriefTask[] = []
  for (const t of plan.tasks) {
    if (t.done) continue
    const card = outline.cards.find(c => c.n === t.n)
    const lines = card !== undefined ? outline.lines.slice(card.head, card.end) : []
    const deps = new Set<number>()
    for (const line of lines) {
      const m = DEPENDS.exec(line)
      if (m === null) continue
      for (const d of (m[1] ?? '').matchAll(/\d+/g)) if (Number(d[0]) !== t.n && open.has(Number(d[0]))) deps.add(Number(d[0]))
    }
    // A Files entry may carry a rename (a -> b), a note after the path, a ./ prefix or backticks: filePaths reads the paths.
    out.push({ n: t.n, title: t.title, writes: [...new Set(t.files.flatMap(f => filePaths(f.path)))], dependsOn: [...deps].sort((a, b) => a - b), card: lines.join('\n').trim() })
  }
  return out
}

function writesOverlap(a: readonly string[], b: readonly string[]): boolean {
  return a.some(p => pathCovered(p, b)) || b.some(p => pathCovered(p, a))
}

/**
 * Lanes from open tasks: tasks that write a common file, or where one depends on another, share a lane, in task
 * order. A task with no `**Files:**` list has an unknown write set, so its whole group stays with the lead.
 */
export function groupLanes(tasks: readonly BriefTask[]): Grouping {
  const parent = new Map<number, number>(tasks.map(t => [t.n, t.n]))
  const find = (n: number): number => {
    let r = n
    while (parent.get(r) !== r) r = parent.get(r) as number
    parent.set(n, r)
    return r
  }
  const join2 = (a: number, b: number): void => { const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb)) }
  for (const [i, t] of tasks.entries()) {
    for (const d of t.dependsOn) if (parent.has(d)) join2(t.n, d)
    // Write sets overlap when a path of one is the same file as, or inside a folder of, the other (pathCovered).
    for (const u of tasks.slice(0, i)) if (writesOverlap(t.writes, u.writes)) join2(t.n, u.n)
  }
  const groups = new Map<number, BriefTask[]>()
  for (const t of tasks) {
    const r = find(t.n)
    groups.set(r, [...(groups.get(r) ?? []), t])
  }
  const out: Grouping = { lanes: [], kept: [] }
  for (const g of [...groups.values()].sort((a, b) => (a[0]?.n ?? 0) - (b[0]?.n ?? 0))) {
    const unknown = g.filter(t => t.writes.length === 0)
    if (unknown.length > 0) {
      const why = `Task ${unknown.map(t => t.n).join(', ')} has no **Files:** list, so its write set is unknown`
      for (const t of g) out.kept.push({ task: t.n, reason: why })
      continue
    }
    out.lanes.push({ tasks: g, writes: [...new Set(g.flatMap(t => t.writes))].sort() })
  }
  return out
}

function section(markdown: string, names: readonly string[], max = 1500): string | undefined {
  const o = planOutline(markdown)
  const s = o.sections.find(x => names.includes(x.text.toLowerCase()))
  if (s === undefined) return undefined
  const text = o.lines.slice(s.line + 1, s.end).join('\n').replace(/<!--[\s\S]*?-->/g, '').trim()
  if (text === '') return undefined
  return text.length <= max ? text : `${text.slice(0, max).trimEnd()}… (the rest is in the plan file)`
}

export interface BriefFacts {
  planPath: string
  slug: string
  type: string
  base: string
  baseCommit: string
  leadCheckout: string
  budget?: string
  goal?: string
  context?: string
}

const WHEN_TO_STOP = 'Work until the lane is done. When the same failure comes back and you found out nothing new about it, stop and report `no_progress` with what you tried; when only somebody else can remove the obstacle, report `blocked`.'

/** The text of one brief. Harness-neutral and orchestrator-neutral: it names no harness's tool. */
export function briefText(f: BriefFacts, lane: LaneGroup, n: number, total: number, others: readonly LaneGroup[]): string {
  const tasks = lane.tasks.map(t => t.n)
  const what = f.type === 'Build' ? 'goal-build contract' : 'plan'
  const otherFiles = [...new Set(others.flatMap(o => o.writes))].sort()
  const out = [
    `# Lane ${n} of ${total}: ${f.slug}, Task${tasks.length > 1 ? 's' : ''} ${tasks.join(', ')}`,
    '',
    `For the runner: start one fresh agent session with this whole file as its task, in a Git worktree of its own made from \`${f.base}\`. Hand the file over unchanged, because Buracle Stack recognizes the worker by it. The end of its turn, or its report message, is the result; hand that text back to the lead.`,
    '',
    '## Goal',
    '',
    `You run one lane of a ${what} for a lead session. You do not see the lead's conversation: this brief is all you get. Carry out the task${tasks.length > 1 ? 's' : ''} below, in order, until each Definition of Done holds, commit the work, and report.`,
    ...(f.goal !== undefined ? ['', `The ${what}'s goal:`, '', f.goal] : []),
    '',
    '## Inputs',
    '',
    `- The ${what} (read it, never edit it): \`${f.planPath}\`. Read its Context and Approach sections before you start.`,
    `- Base: \`${f.base}\` at commit \`${f.baseCommit}\`.`,
    ...(f.context !== undefined ? ['- Context from the plan:', '', f.context] : []),
    '',
    '## Your tasks',
    '',
    ...lane.tasks.flatMap(t => [t.card, '']),
    '## Where to work',
    '',
    `- A Git worktree of your own on a branch created from \`${f.base}\`. When your runner started you in one, stay there: \`buracle worktree detect --json\` prints \`inWorktree: true\`, the path and the base.`,
    `- When you are in the lead's checkout (\`${f.leadCheckout}\`) or in no worktree of your own, do not edit there: create one with \`buracle worktree create ${f.slug}-${n} --base ${f.base} --json\` and work under the path it prints. When that fails, report \`blocked\`.`,
    '- Commit your work on your branch as each task finishes. `git status --porcelain` is empty when you report.',
    '',
    '## Tools',
    '',
    'Your tools are your choice. codegraph (projectPath: your worktree root) shows callers fast, semble (repo: your worktree root) finds code by intent, and context7 has the docs of a library API you are not sure of.',
    '',
    '## Write set',
    '',
    'You may create, change or delete only these paths:',
    '',
    ...lane.writes.map(w => `- \`${w}\``),
    '',
    'A change you need anywhere else goes into your report as a request, with the reason.',
    '',
    '## Do not touch',
    '',
    `- The ${what} file and its boxes: the lead ticks them.`,
    ...(otherFiles.length > 0 ? [`- Other lanes' files: ${otherFiles.map(p => `\`${p}\``).join(', ')}.`] : []),
    '- Plan and workflow state: no `buracle plan` or `buracle flow` command that changes state (register, pause, resume, set, complete, verify, approve-result; flow start, phase, end) and no `buracle worktree cleanup`. Read-only ones such as `buracle plan status` are fine.',
    '- Memory writes, other branches, and git history: no merge, rebase, reset, push or force.',
    '- The user: never ask the user and never wait for an answer. A question goes into a `blocked` report with its options and your recommendation.',
    '',
    '## When to stop',
    '',
    WHEN_TO_STOP,
    ...(f.budget !== undefined ? ['', `Limit the lead set: ${f.budget}`] : []),
    '',
    '## Report',
    '',
    'End your turn with this report as your last message, and send the same text the way your runner collects results when it has its own report command. At most about 400 words: point at files and lines, paste no code, diffs or logs.',
    '',
    '```text',
    'status: done | blocked | no_progress',
    `lane: ${n} (Task${tasks.length > 1 ? 's' : ''} ${tasks.join(', ')})`,
    'worktree: <path>   branch: <branch>   commits: <hashes>',
    'summary: <what changed and why, in two to four sentences>',
    'evidence:',
    '- <claim>: <path:line>, or <command> → <result>',
    'requests: <changes needed outside the write set, or none>',
    'open: <for blocked: the question, its options and your recommendation>',
    '```',
    '',
  ]
  return out.join('\n')
}

export interface BriefOptions { base?: string, out?: string, tasks?: string, budget?: string }

function parseTaskList(s: string): number[] | undefined {
  const parts = s.split(',').map(x => x.trim()).filter(x => x !== '')
  if (parts.length === 0 || parts.some(p => !/^\d+$/.test(p))) return undefined
  return [...new Set(parts.map(Number))]
}

/** `buracle lanes brief <plan>`: write one brief per independent lane of the plan's open tasks. */
export async function lanesBrief(pathArg: string | undefined, o: BriefOptions, ctx: WorkflowCtx): Promise<CmdResult> {
  if (pathArg === undefined) return fail('usage', 'missing <plan>: buracle lanes brief <plan-or-contract> [--tasks 2,3] [--base <ref>] [--out <dir>]')
  const planPath = resolve(ctx.cwd, pathArg)
  const r = readTextSync(planPath)
  if (!r.ok) return fail(r.code === 'missing' ? 'plan_missing' : 'plan_unreadable', r.error, { path: planPath })
  const plan = parsePlan(r.value)
  if (plan.tasks.length === 0) return fail('no_tasks', `${planPath} has no task cards under ## Tasks`, { path: planPath })
  const only = o.tasks !== undefined ? parseTaskList(o.tasks) : undefined
  if (o.tasks !== undefined && only === undefined) return fail('usage', `--tasks takes task numbers separated by commas (got '${o.tasks}')`)
  const facts = await repoFacts(ctx.cwd)
  if (facts === undefined) return fail('not_a_repo', `not a git repository: ${ctx.cwd}`)
  if (facts.head === undefined) return fail('no_commits', 'the repository has no commits yet; commit once before handing out lanes')
  const base = o.base?.trim() || facts.branch || facts.head
  const sha = await git(ctx.cwd, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { readOnly: true })
  if (!sha.ok || sha.out === '') return fail('no_base', `--base '${base}' is not a branch, tag or commit of this repository`)
  // A worker without a worktree of its own runs `buracle worktree create --base <base>`, which takes a local branch only.
  const local = (await git(ctx.cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${base}`], { readOnly: true })).ok
  if (!local) {
    const what = o.base?.trim() ? `--base '${base}' is not a local branch` : 'HEAD is detached'
    return fail('no_base', `${what}: lanes start from a local branch, which their worktrees are made from and merged back into. Create one (git branch <name> ${base}) and pass --base <name>`)
  }
  let tasks = openTasks(r.value)
  const warnings: string[] = []
  if (only !== undefined) {
    const missing = only.filter(n => !tasks.some(t => t.n === n))
    if (missing.length > 0) warnings.push(`Task ${missing.join(', ')} is not an open task of the plan; left out`)
    tasks = tasks.filter(t => only.includes(t.n)).map(t => ({ ...t, dependsOn: t.dependsOn.filter(d => only.includes(d)) }))
  }
  const grouping = groupLanes(tasks)
  if (grouping.lanes.length === 0) {
    return fail('no_lanes', tasks.length === 0 ? 'no open task to hand out' : 'no task can be handed out: each open task lacks a **Files:** list', { kept: grouping.kept })
  }
  if (plan.header.status === 'PENDING' && plan.header.type !== 'Build') warnings.push('the plan is PENDING: hand lanes out only after the user approved it')
  if (grouping.lanes.length === 1) warnings.push('only one independent lane: running it yourself is usually cheaper than a worker')
  if (grouping.lanes.length > 4) warnings.push(`${grouping.lanes.length} lanes: run at most about 4 at once and start the rest as lanes finish`)
  const slug = slugFromPlanPath(planPath)
  const outDir = o.out !== undefined ? resolve(ctx.cwd, o.out) : join(facts.commonDir, 'buracle', 'lanes', slug)
  const goal = section(r.value, ['goal', 'behavior contract'])
  const context = section(r.value, ['context'])
  const bf: BriefFacts = {
    planPath, slug, type: plan.header.type, base, baseCommit: sha.out, leadCheckout: facts.top,
    ...(o.budget !== undefined && o.budget.trim() !== '' ? { budget: o.budget.trim() } : {}), ...(goal !== undefined ? { goal } : {}), ...(context !== undefined ? { context } : {}),
  }
  ensureDirSync(outDir)
  const total = grouping.lanes.length
  const lanes = grouping.lanes.map((lane, i) => {
    const file = join(outDir, `lane-${i + 1}.md`)
    atomicWriteSync(file, briefText(bf, lane, i + 1, total, grouping.lanes.filter(x => x !== lane)))
    return { lane: i + 1, tasks: lane.tasks.map(t => t.n), writes: lane.writes, brief: file }
  })
  // A run with fewer lanes than the last one leaves no old brief behind to be handed out by mistake.
  const stale: string[] = []
  for (const name of readdirSync(outDir)) {
    const m = /^lane-(\d+)\.md$/.exec(name)
    if (m === null || Number(m[1]) <= total) continue
    try { unlinkSync(join(outDir, name)); stale.push(name) } catch (e) { warnings.push(`could not remove the old brief ${name}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  const shown = (p: string): string => { const rel = relative(ctx.cwd, p); return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel : p }
  const lines = [
    `${total} lane brief(s) for ${shown(planPath)} from ${base} (${sha.out.slice(0, 9)}) in ${outDir}:`,
    ...lanes.map(l => `  lane ${l.lane}: Task ${l.tasks.join(', ')} → ${l.brief} (writes ${l.writes.join(', ')})`),
    ...grouping.kept.map(k => `  kept by the lead: Task ${k.task} (${k.reason})`),
    `Give each brief, unchanged and whole, to a worker session of its own; collect each report, verify it, merge the lane branches and tick the boxes yourself.`,
  ]
  return ok({ ok: true, plan: planPath, type: plan.header.type, base, baseCommit: sha.out, outDir, lanes, kept: grouping.kept, removed: stale, env: { [ORCHESTRATED_ENV]: 'worker' } }, lines, warnings)
}

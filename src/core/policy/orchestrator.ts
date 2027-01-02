import { reportsWaiting } from './intents'
import { fold } from './text'

/**
 * Orchestrators that run a coding agent as a worker in one of their panes. Such a host treats the end of a turn as
 * the worker's signal and sends its own task and wake messages, so Buracle Stack must not force another round after
 * a turn ends there. Each orchestrator names the variables it sets in the worker's environment:
 *
 * - Orca sets `ORCA_PANE_KEY` and `ORCA_AGENT_PANE` in every agent pane it starts (Orca's agent pane environment).
 * - herdr sets `HERDR_PANE_ID` in each pane (herdr.dev/tui/docs/agent-automation).
 * - t3code sets `T3CODE_THREAD_ID` for the sessions it starts per thread (Claude Code, Pi and ACP agents) and for its
 *   terminals. One Codex or OpenCode server carries many t3code threads, so its hooks do not see the variable; there
 *   the user sets `BURACLE_ORCHESTRATED=1` in the provider's environment variables, and the host continuation flag
 *   (`StopInput.hookActive`) still covers a continued turn.
 */
export const ORCHESTRATOR_MARKERS: ReadonlyArray<{ orchestrator: string, variable: string }> = [
  { orchestrator: 'orca', variable: 'ORCA_PANE_KEY' },
  { orchestrator: 'orca', variable: 'ORCA_AGENT_PANE' },
  { orchestrator: 'herdr', variable: 'HERDR_PANE_ID' },
  { orchestrator: 't3code', variable: 'T3CODE_THREAD_ID' },
]

/**
 * The neutral marker: set it in a session's environment to say that something outside the harness runs the session
 * (an orchestrator without a marker, or the user with several terminals). `worker` marks a session that runs one
 * lane brief for a lead; `lead` marks the session that hands the briefs out; any other value (`1`, `true`) marks the
 * session as orchestrated with no role. `0`, `false`, `no` or `off` says the session is not orchestrated, even where
 * an orchestrator's marker is set.
 */
export const ORCHESTRATED_ENV = 'BURACLE_ORCHESTRATED'

/** The role an orchestrated session plays; `unknown` when only an orchestrator's marker or a bare mark says so. */
export type OrchestratedRole = 'worker' | 'lead' | 'unknown'

export interface Orchestration {
  /** The orchestrator whose marker is set, or `marked` for the neutral variable alone. */
  by: string
  role: OrchestratedRole
}

const OFF = new Set(['0', 'false', 'no', 'off'])

function filled(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  const v = env[name]
  return typeof v === 'string' && v.trim() !== '' ? v.trim().toLowerCase() : undefined
}

/** How the session is orchestrated, read from `env`; undefined when it runs on its own. */
export function orchestration(env: Readonly<Record<string, string | undefined>>): Orchestration | undefined {
  if (env === null || typeof env !== 'object') return undefined
  const mark = filled(env, ORCHESTRATED_ENV)
  if (mark !== undefined && OFF.has(mark)) return undefined
  const role: OrchestratedRole = mark === 'worker' ? 'worker' : mark === 'lead' ? 'lead' : 'unknown'
  for (const m of ORCHESTRATOR_MARKERS) {
    if (filled(env, m.variable) !== undefined) return { by: m.orchestrator, role }
  }
  return mark !== undefined ? { by: 'marked', role } : undefined
}

/** The orchestrator whose marker is set (`marked` for the neutral variable alone), or undefined when the session runs on its own. */
export function orchestratedSession(env: Readonly<Record<string, string | undefined>>): string | undefined {
  return orchestration(env)?.by
}

/**
 * How a session is orchestrated when a prompt may have handed it a lane brief (`lane`, from its session state). A role
 * the environment names (`worker`, `lead`, or `0` for none) wins over the brief.
 */
export function laneOrchestration(env: Readonly<Record<string, string | undefined>>, lane: boolean): Orchestration | undefined {
  const orch = orchestration(env)
  return lane && roleOpen(env) ? { by: orch?.by ?? 'marked', role: 'worker' } : orch
}

/** Whether the environment leaves the role open: no mark, or one that names no role. */
export function roleOpen(env: Readonly<Record<string, string | undefined>>): boolean {
  const orch = orchestration(env)
  return orch !== undefined ? orch.role === 'unknown' : (env[ORCHESTRATED_ENV] ?? '').trim() === ''
}

/** True when the session is a lane worker: `BURACLE_ORCHESTRATED=worker`, or a lane brief in its prompt (`lane`). */
export function laneWorker(env: Readonly<Record<string, string | undefined>>, lane = false): boolean {
  return laneOrchestration(env, lane)?.role === 'worker'
}

/**
 * A worker cannot get the user's yes: the line its denials and holds end with. A session with no known role reads
 * it as a condition, because the same marker sits on the coordinator's pane.
 */
export function coordinatorLine(role: OrchestratedRole): string {
  const how = 'send the question, with its options and your recommendation, to the coordinator that dispatched you as your report (status `blocked`) and end the turn; never wait here for an answer'
  return role === 'worker'
    ? `This session is a dispatched worker, so the user cannot answer it here: ${how}.`
    : `This session runs under an orchestrator. If you are a dispatched worker, the user cannot answer you here: ${how}.`
}

// What every lane brief has (`briefText` in `src/workflow/lane-brief.ts`): its heading, the role sentence and the report.
const BRIEF_PARTS = [
  /^# Lane \d+ of \d+: \S+, Tasks? \d+(?:, \d+)*$/m,
  /^You run one lane of a (?:plan|goal-build contract) for a lead session\./m,
  /^status: done \| blocked \| no_progress$/m,
]

/**
 * True for a prompt that hands over a whole lane brief, whoever sent it: an orchestrator, with its own text around the
 * brief, or the user in another terminal. Most runners cannot set `BURACLE_ORCHESTRATED=worker` for one worker, so the
 * brief itself says what the session is.
 */
export function isLaneBrief(prompt: string): boolean {
  if (typeof prompt !== 'string') return false
  const text = prompt.replace(/\r\n?/g, '\n')
  return BRIEF_PARTS.every(p => p.test(text))
}

function endsWithQuestion(message: string): boolean {
  return /[?？]\s*(?:[*_)"'\]]+)?\s*$/.test(message.trim())
}

// The wait must name the workers: a wait word, then (within the sentence, with no "you" or "your" between) workers,
// lanes or agents; a "once/when/after/until" cue, then workers, then their report or finish; or workers still running.
// A wait for the user ("Waiting for your approval.") or for anything else does not count.
const WORKER = String.raw`\b(?:workers?|lanes?|(?:sub)?agents?)\b`
const NOT_USER = String.raw`(?:(?!\byour?\b)[^.!?\n])`
const WAITS_ON_WORKERS = new RegExp([
  String.raw`\bwait(?:s|ing)?\b${NOT_USER}{0,60}?${WORKER}`,
  String.raw`\b(?:once|when|after|until)\b${NOT_USER}{0,40}?${WORKER}${NOT_USER}{0,30}?\b(?:report|finish|complete|return|are done)`,
  String.raw`${WORKER}${NOT_USER}{0,20}?\b(?:are|is) (?:still )?running\b`,
].join('|'), 'i')

// The same in Turkish (category D matching data), on the folded text (fold: dotless and dotted i to i, no diacritics):
// the workers, lanes, agents or subagents, then within the sentence a wait, a finish or report cue, or a run in the
// background; or a wait word, then the workers. Words for the user (you, your approval) between them do not count.
const WORKER_TR = String.raw`\b(?:isci\w*|kulvar\w*|(?:alt )?ajan\w*)`
const NOT_USER_TR = String.raw`(?:(?!\b(?:siz|sen|onay)\w*)[^.!?\n])`
const DONE_TR = String.raw`(?:bekl\w*|bitince|bitirince|tamamlaninca|tamamlayinca|donunce|bitmesini|tamamlanmasini|sonuclanmasini|rapor(?:lari|u)? (?:verince|gelince|edince|dondugunde)|raporlayinca|arka planda (?:calisiyor|suruyor|devam ediyor))`
const WAITS_ON_WORKERS_TR = new RegExp([
  String.raw`${WORKER_TR}${NOT_USER_TR}{0,60}?\b${DONE_TR}`,
  String.raw`\bbekl\w*${NOT_USER_TR}{0,40}?${WORKER_TR}`,
].join('|'))

/**
 * An orchestrated session whose last message says it waits for its workers, lanes or their reports, and asks
 * nothing: the orchestrator wakes it when they report, so the stop guard treats the stop as a wait for background
 * work, the way it treats a wait for the harness's own subagents. A waiting phrase alone is not enough.
 */
export function waitsOnWorkers(lastMessage: string | undefined): boolean {
  if (typeof lastMessage !== 'string' || lastMessage.trim() === '' || endsWithQuestion(lastMessage)) return false
  return (reportsWaiting(lastMessage) && WAITS_ON_WORKERS.test(lastMessage)) || WAITS_ON_WORKERS_TR.test(fold(lastMessage))
}

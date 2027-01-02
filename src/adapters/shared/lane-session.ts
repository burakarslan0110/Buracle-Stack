import type { Harness } from '../../core/events'
import { isLaneBrief, laneOrchestration, roleOpen, type Orchestration } from '../../core/policy/orchestrator'
import { isValidSessionId } from '../../engine/paths'
import { loadState, updateState } from '../../workflow/session-store'

// A session is a lane worker when BURACLE_ORCHESTRATED=worker says so, or when a prompt handed it a lane brief. The
// prompt step records the brief in the session state, and the guards read the role from there, under any orchestrator
// and under none. A role the environment names (`worker`, `lead`, or `0` for none) always wins.

type Env = Readonly<Record<string, string | undefined>>

/** How the session is orchestrated: its environment, and the lane brief a prompt handed it. */
export function sessionOrchestration(h: Harness, sid: string | undefined, env: Env): Orchestration | undefined {
  return laneOrchestration(env, roleOpen(env) && isValidSessionId(sid) && loadState(h, sid).lane === true)
}

/** True when the session runs a lane brief for a lead. */
export function laneWorkerSession(h: Harness, sid: string | undefined, env: Env): boolean {
  return sessionOrchestration(h, sid, env)?.role === 'worker'
}

/** Reads one prompt: a lane brief makes the session that lane's worker; a workflow the user starts here ends the role. */
export function noteLane(h: Harness, sid: string, env: Env, prompt: string, startsWorkflow: boolean): void {
  if (!roleOpen(env)) return
  const brief = isLaneBrief(prompt)
  if (!brief && !startsWorkflow) return
  const had = loadState(h, sid).lane === true
  if (brief && !had) updateState(h, sid, s => ({ ...s, lane: true }))
  else if (!brief && had) updateState(h, sid, ({ lane: _lane, ...s }) => s)
}

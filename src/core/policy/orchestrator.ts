/**
 * Orchestrators that run a coding agent as a worker in one of their panes. Such a host treats the end of a turn as
 * the worker's signal and sends its own task and wake messages, so Buracle Stack must not force another round after
 * a turn ends there. Each orchestrator names the variables it sets in the worker's environment:
 *
 * - Orca sets `ORCA_PANE_KEY` and `ORCA_AGENT_PANE` in every agent pane it starts (Orca's agent pane environment).
 * - herdr sets `HERDR_PANE_ID` in each pane (herdr.dev/tui/docs/agent-automation).
 *
 * t3code documents no such variable; the host continuation flag (`StopInput.hookActive`) covers it instead.
 */
export const ORCHESTRATOR_MARKERS: ReadonlyArray<{ orchestrator: string, variable: string }> = [
  { orchestrator: 'orca', variable: 'ORCA_PANE_KEY' },
  { orchestrator: 'orca', variable: 'ORCA_AGENT_PANE' },
  { orchestrator: 'herdr', variable: 'HERDR_PANE_ID' },
]

/** The orchestrator whose marker is set and non-empty in `env`, or undefined when the session runs on its own. */
export function orchestratedSession(env: Readonly<Record<string, string | undefined>>): string | undefined {
  for (const m of ORCHESTRATOR_MARKERS) {
    const v = env[m.variable]
    if (typeof v === 'string' && v.trim() !== '') return m.orchestrator
  }
  return undefined
}

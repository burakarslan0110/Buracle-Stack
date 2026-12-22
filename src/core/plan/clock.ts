/**
 * The clock of a run (a plan run's tally, a bugfix's flow entry). Only the time the run waited for the user is left out
 * of the active time. A wait for workers, subagents or a long command is part of what the run costs, so it counts.
 *
 * `pausedBy` says what opened the wait: `question` (the question tool, or a turn that ended with a question) or `turn`
 * (a turn that ended without one). A wait without it is a plan pause (`buracle plan pause`), which only a resume ends.
 */
export type WaitBy = 'question' | 'turn'

export interface RunClock {
  pausedMs: number
  pausedSince?: number
  pausedBy?: WaitBy
}

/** Who ended a wait: the user, or work that finished on its own (a background task, a worker's report). */
export type Waker = 'user' | 'work'

/** The run waits for the user from `now` on; a wait that is open already stays as it is. */
export function openWait<T extends RunClock>(c: T, by: WaitBy, now: number): T {
  return c.pausedSince !== undefined ? c : { ...c, pausedSince: now, pausedBy: by }
}

/**
 * The session works again. A turn that ended without a question and that finished work woke was a wait for that work,
 * so its time stays active; every other wait was for the user. A plan pause is left alone.
 */
export function closeWait<T extends RunClock>(c: T, waker: Waker, now: number): T {
  if (c.pausedSince === undefined || c.pausedBy === undefined) return c
  const { pausedSince, pausedBy, ...rest } = c
  const waited = pausedBy === 'turn' && waker === 'work' ? 0 : Math.max(0, now - pausedSince)
  return { ...rest, pausedMs: c.pausedMs + waited } as T
}

export interface ClockTimes { wallMs: number, pausedMs: number, activeMs: number }

export function clockTimes(c: RunClock, startedAt: number, now: number): ClockTimes {
  const pausedMs = c.pausedMs + (c.pausedSince !== undefined ? Math.max(0, now - c.pausedSince) : 0)
  const wallMs = Math.max(0, now - startedAt)
  return { wallMs, pausedMs, activeMs: Math.max(0, wallMs - pausedMs) }
}

/** The wait fields of a stored record, or none when they are missing or broken. */
export function parseClock(o: Readonly<Record<string, unknown>>): RunClock {
  const ms = o['pausedMs']
  const out: RunClock = { pausedMs: typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.floor(ms) : 0 }
  const since = o['pausedSince']
  if (typeof since === 'number' && Number.isFinite(since)) {
    out.pausedSince = since
    if (o['pausedBy'] === 'question' || o['pausedBy'] === 'turn') out.pausedBy = o['pausedBy']
  }
  return out
}

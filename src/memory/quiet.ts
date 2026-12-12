import { mkdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { isHarness, type Harness } from '../core/events'
import { memCaptureOff } from '../core/memory/spool'
import { atomicWriteSync, readJsonSafeSync } from '../engine/fsx'
import { log } from '../engine/log'
import * as paths from '../engine/paths'
import { locksDir } from './layout'
import { spawnCliLater } from './spawn'

/**
 * How long a session must be quiet (no prompt, no turn, no spool write) before the finalizer armed at its last turn end
 * takes it, as OpenCode's in-process idle finalize does. A host whose session ends with no end event (AGY has none; a
 * terminal closed or killed sends none on any host) is still finalized then, not hours later by the pending scan.
 */
export const QUIET_FINALIZE_MS = 10 * 60_000

/** The longest one armed finalizer keeps waiting for a session that never goes quiet; the next turn end arms a new one. */
export const QUIET_WAIT_MAX_MS = 6 * 3600_000

export const QUIET_FINALIZE_ENV = 'BURACLE_QUIET_FINALIZE_MS'

export interface QuietMarker { pid: number, armedMs: number, dueMs: number }

export function quietMarkerFile(h: Harness, sid: string): string {
  return join(locksDir(), `quiet-${h}-${sid}.json`)
}

export function readQuietMarker(h: Harness, sid: string): QuietMarker | undefined {
  const r = readJsonSafeSync<QuietMarker>(quietMarkerFile(h, sid))
  const v = r.ok ? r.value : undefined
  return v !== null && v !== undefined && typeof v === 'object' && Number.isInteger(v.pid) && typeof v.armedMs === 'number' && typeof v.dueMs === 'number' ? v : undefined
}

export function clearQuietMarker(h: Harness, sid: string, pid?: number): void {
  const m = readQuietMarker(h, sid)
  if (m !== undefined && pid !== undefined && m.pid !== pid) return
  try { unlinkSync(quietMarkerFile(h, sid)) } catch {  }
}

/** The quiet time, from `BURACLE_QUIET_FINALIZE_MS` when it holds a whole number of milliseconds (0 turns the arm off). */
export function quietFinalizeMs(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const raw = env[QUIET_FINALIZE_ENV]
  return raw !== undefined && /^\d{1,9}$/.test(raw) ? Number(raw) : QUIET_FINALIZE_MS
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return (e as { code?: string }).code === 'EPERM' }
}

/**
 * A turn of the session ended: arms one detached finalizer that wakes when the session has been quiet for the quiet
 * time (`mem finalize --when-quiet`). One per session: while an armed one is alive, a later turn end leaves it, and it
 * waits again on waking when the session was not quiet. Nothing is armed when capture is off, for the memory's own
 * model-call children, or under BURACLE_NO_AUTOSTART=1 (no background start at all).
 */
export function armQuietFinalizer(h: Harness, sid: string, opts: { nowMs?: number, delayMs?: number, armedMs?: number } = {}): number | undefined {
  if (memCaptureOff(process.env) || process.env['BURACLE_NO_AUTOSTART'] === '1' || process.env['BURACLE_MEMORY_RUNNER'] === '1') return undefined
  if (!paths.isValidSessionId(sid) || !isHarness(h)) return undefined
  const quiet = quietFinalizeMs()
  if (quiet <= 0) return undefined
  const now = opts.nowMs ?? Date.now()
  const prev = readQuietMarker(h, sid)
  if (prev !== undefined && prev.pid !== process.pid && processAlive(prev.pid)) return undefined
  const delay = Math.max(1000, opts.delayMs ?? quiet)
  try { mkdirSync(locksDir(), { recursive: true }) } catch {  }
  const pid = spawnCliLater(delay / 1000, ['mem', 'finalize', '--harness', h, '--session', sid, '--when-quiet'], { BURACLE_FINALIZER: '1' })
  if (pid === undefined) return undefined
  const marker: QuietMarker = { pid, armedMs: opts.armedMs ?? now, dueMs: now + delay }
  try { atomicWriteSync(quietMarkerFile(h, sid), JSON.stringify(marker) + '\n') } catch (e) { log('warn', 'memory: the quiet finalizer marker was not written', { h, sid, error: e }) }
  return pid
}


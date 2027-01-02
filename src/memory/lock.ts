import { closeSync, mkdirSync, openSync, readFileSync, utimesSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { breakStaleLock, lockSnapshot, lockToken, lookUpProcess, releaseLockFile } from '../engine/lockfile'

export interface LockOptions {
  timeoutMs?: number
  staleMs?: number
  heartbeat?: boolean
}

function ownerAlive(text: string): boolean {
  try {
    const info = JSON.parse(text) as { pid?: unknown }
    if (typeof info.pid !== 'number') return true
    try { process.kill(info.pid, 0); return true } catch (e) { return (e as { code?: string }).code === 'EPERM' }
  } catch {
    return true
  }
}

/** What the process table said about the holder of a lock, for a moment: a waiter asks many times a second. */
const sleepers = new Map<string, { at: number, same: boolean }>()
const SLEEPER_MS = 2_000

/**
 * Whether a lock that is too old still belongs to its holder. A holder with a heartbeat goes silent only when it stands
 * still (the computer slept, the process was stopped): it goes on writing when it wakes, so its lock holds. A process that
 * started after the lock was taken has only inherited the number. Without an answer from the process table it holds too.
 */
function onlyAsleep(text: string): boolean {
  let info: { pid?: unknown, at?: unknown, beat?: unknown }
  try { info = JSON.parse(text) as typeof info } catch { return false }
  if (info.beat !== true || typeof info.pid !== 'number' || typeof info.at !== 'string' || !ownerAlive(text)) return false
  const known = sleepers.get(text)
  if (known !== undefined && Math.abs(Date.now() - known.at) < SLEEPER_MS) return known.same
  const startedAt = lookUpProcess(info.pid)?.startedAt
  const same = startedAt === undefined || startedAt <= Date.parse(info.at) + 2_000
  if (sleepers.size > 50) sleepers.clear()
  sleepers.set(text, { at: Date.now(), same })
  return same
}

/** The one answer to "is this lock taken?", for those who want the lock and for those who only look. */
function stillHeld(seen: { text: string, mtimeMs: number }, staleMs: number, nowMs: number): boolean {
  return ownerAlive(seen.text) && (nowMs - seen.mtimeMs <= staleMs || onlyAsleep(seen.text))
}

function touchOwn(path: string, text: string): void {
  try {
    if (readFileSync(path, 'utf8') !== text) return
    const now = new Date()
    utimesSync(path, now, now)
  } catch {  }
}

export function tryLock(path: string, staleMs = 60_000, opts: { heartbeat?: boolean } = {}): (() => void) | undefined {
  mkdirSync(dirname(path), { recursive: true })
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600)
      const text = JSON.stringify({ pid: process.pid, at: new Date().toISOString(), token: lockToken(), ...(opts.heartbeat === true ? { beat: true } : {}) })
      try { writeSync(fd, text) } finally { closeSync(fd) }
      let released = false
      const timer = opts.heartbeat === true ? setInterval(() => touchOwn(path, text), Math.max(250, Math.floor(staleMs / 3))) : undefined
      timer?.unref?.()
      return () => {
        if (released) return
        released = true
        if (timer !== undefined) clearInterval(timer)
        releaseLockFile(path, text)
      }
    } catch (e) {
      const code = (e as { code?: string }).code
      if (code !== 'EEXIST') throw e
      const seen = lockSnapshot(path)
      if (seen === undefined) continue
      if (!stillHeld(seen, staleMs, Date.now())) {
        if (breakStaleLock(path, seen) === 'broken') continue
      }
      return undefined
    }
  }
  return undefined
}

export async function acquireLock(path: string, opts: LockOptions = {}): Promise<(() => void) | undefined> {
  const timeout = opts.timeoutMs ?? 2000
  const stale = opts.staleMs ?? 60_000
  const start = Date.now()
  for (;;) {
    const release = tryLock(path, stale, opts.heartbeat === true ? { heartbeat: true } : {})
    if (release) return release
    if (Date.now() - start >= timeout) return undefined
    await Bun.sleep(15)
  }
}

export function lockHeld(path: string, staleMs: number, nowMs: number = Date.now()): boolean {
  const seen = lockSnapshot(path)
  return seen !== undefined && stillHeld(seen, staleMs, nowMs)
}

export function removeDeadLock(path: string, minAgeMs: number, nowMs: number = Date.now()): boolean {
  const seen = lockSnapshot(path)
  if (seen === undefined || nowMs - seen.mtimeMs < minAgeMs || ownerAlive(seen.text)) return false
  return breakStaleLock(path, seen) === 'broken'
}

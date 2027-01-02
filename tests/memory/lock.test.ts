import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lockTestHooks } from '../../src/engine/lockfile'
import { RESTORE_HOLD_STALE_MS, restoreHolder } from '../../src/memory/cortex'
import { brainHoldFile } from '../../src/memory/layout'
import { lockHeld, removeDeadLock, tryLock } from '../../src/memory/lock'
import { withSandbox } from '../helpers/sandbox'

const DEAD_PID = 2_000_000_000

describe('locks', () => {
  test('a heartbeat keeps the lock held past staleMs; without one it is broken by age', async () => {
    await withSandbox(async sb => {
      const beat = join(sb.root, 'locks', 'beat.lock')
      const release = tryLock(beat, 300, { heartbeat: true })
      expect(release).toBeDefined()
      await Bun.sleep(700)
      expect(tryLock(beat, 300)).toBeUndefined()
      expect(lockHeld(beat, 300)).toBe(true)
      release?.()
      expect(existsSync(beat)).toBe(false)

      const still = join(sb.root, 'locks', 'still.lock')
      const first = tryLock(still, 300)
      expect(first).toBeDefined()
      await Bun.sleep(500)
      const second = tryLock(still, 300)
      expect(second).toBeDefined()
      second?.()
      first?.()
    })
  })

  test('a holder that stands still keeps its lock whatever its age; a dead one, or a process that only got its number, does not', async () => {
    await withSandbox(async sb => {
      const path = join(sb.root, 'locks', 'asleep.lock')
      const child = Bun.spawn([process.execPath, '-e', `const { tryLock } = await import(${JSON.stringify(join(import.meta.dir, '../../src/memory/lock.ts'))}); console.log(tryLock(${JSON.stringify(path)}, 300, { heartbeat: true }) !== undefined); setInterval(() => {}, 1000)`], { stdout: 'pipe', stderr: 'inherit', env: { ...process.env } })
      try {
        const first = await child.stdout.getReader().read()
        expect(new TextDecoder().decode(first.value).trim()).toBe('true')
        child.kill('SIGSTOP')
        await Bun.sleep(700)
        expect(Date.now() - statSync(path).mtimeMs).toBeGreaterThan(300)
        expect(tryLock(path, 300)).toBeUndefined()
        expect(tryLock(path, 300, { heartbeat: true })).toBeUndefined()
        child.kill('SIGKILL')
        await child.exited
        const mine = tryLock(path, 300, { heartbeat: true })
        expect(mine).toBeDefined()
        mine?.()
      } finally {
        child.kill('SIGKILL')
      }
      // This process is alive but started long after that lock was taken: the number was given out again.
      const old = new Date(Date.now() - 400 * 86_400_000)
      writeFileSync(path, JSON.stringify({ pid: process.pid, at: old.toISOString(), token: 'old', beat: true }))
      utimesSync(path, old, old)
      const again = tryLock(path, 300)
      expect(again).toBeDefined()
      again?.()
    })
  })

  test('removeDeadLock removes an old lock of a dead owner and keeps young or live ones', async () => {
    await withSandbox(async sb => {
      const dir = join(sb.root, 'locks')
      mkdirSync(dir, { recursive: true })
      const old = new Date(Date.now() - 2 * 86_400_000)
      const dead = join(dir, 'dead.lock')
      writeFileSync(dead, JSON.stringify({ pid: DEAD_PID, at: old.toISOString(), token: 'x' }))
      utimesSync(dead, old, old)
      const young = join(dir, 'young.lock')
      writeFileSync(young, JSON.stringify({ pid: DEAD_PID, at: new Date().toISOString(), token: 'y' }))
      const live = join(dir, 'live.lock')
      writeFileSync(live, JSON.stringify({ pid: process.pid, at: old.toISOString(), token: 'z' }))
      utimesSync(live, old, old)
      expect(removeDeadLock(dead, 86_400_000)).toBe(true)
      expect(removeDeadLock(young, 86_400_000)).toBe(false)
      expect(removeDeadLock(live, 86_400_000)).toBe(false)
      expect([existsSync(dead), existsSync(young), existsSync(live)]).toEqual([false, true, true])
    })
  })

  test('without an answer from the process table a living holder keeps its lock, for those who want it and those who look', async () => {
    await withSandbox(async sb => {
      const path = join(sb.root, 'locks', 'unknown.lock')
      const release = tryLock(path, 60_000, { heartbeat: true })
      const old = new Date(Date.now() - 3600_000)
      utimesSync(path, old, old)
      lockTestHooks.lookUpProcess = () => undefined
      try {
        expect(lockHeld(path, 300)).toBe(true)
        expect(tryLock(path, 300)).toBeUndefined()
      } finally { delete lockTestHooks.lookUpProcess }
      release?.()
      expect(lockHeld(path, 300)).toBe(false)
    })
  })

  test('a restore that stands still for an hour still keeps every reader out of the brain', async () => {
    await withSandbox(async sb => {
      const db = join(sb.root, 'brain.db')
      const release = tryLock(brainHoldFile(db), RESTORE_HOLD_STALE_MS, { heartbeat: true })
      const old = new Date(Date.now() - 3600_000)
      utimesSync(brainHoldFile(db), old, old)
      expect(restoreHolder(db)).toBe(process.pid)
      release?.()
      expect(restoreHolder(db)).toBeUndefined()
    })
  })
})

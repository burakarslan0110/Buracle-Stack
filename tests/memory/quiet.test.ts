import { describe, expect, test } from 'bun:test'
import { utimesSync } from 'node:fs'
import { join } from 'node:path'
import type { Harness } from '../../src/core/events'
import { HARNESSES } from '../../src/core/events'
import { harnessProfile } from '../../src/core/harness/index'
import { createMemoryBridge } from '../../src/adapters/shared/pi-family/memory'
import { memoryBridge } from '../../src/adapters/opencode/runtime/memory-bridge'
import { finalizeWhenQuiet } from '../../src/memory/finalize'
import { locksDir, sessionRecordFile } from '../../src/memory/layout'
import { acquireLock } from '../../src/memory/lock'
import { QUIET_WAIT_MAX_MS, quietMarkerFile, readQuietMarker } from '../../src/memory/quiet'
import { atomicWriteSync } from '../../src/engine/fsx'
import { readSessionRecord, sessionStart } from '../../src/memory/session-record'
import { appendSpool, spoolFiles } from '../../src/memory/spool'
import { listAll, projectRef } from '../../src/memory/store'
import { run } from '../../src/engine/proc'
import { withEnv, withSandbox } from '../helpers/sandbox'
import { REPO } from '../helpers/wire'
import { withBrain } from './helpers'

const SID = '0199a213-81c0-7800-8aa1-bbab2a035c01'
const MIN = 60_000

/** The pid is a live process (the armed `sh` waiter). */
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

function stopWaiter(h: Harness, sid: string): void {
  const m = readQuietMarker(h, sid)
  if (m !== undefined) { try { process.kill(m.pid, 'SIGKILL') } catch {  } }
}

/** Ages every file of the session (record and active spool) to `ms` ago: the session has been quiet that long. */
function quietFor(h: Harness, sid: string, ms: number): void {
  const t = new Date(Date.now() - ms)
  for (const f of [sessionRecordFile(h, sid), ...spoolFiles(h, sid).active]) { try { utimesSync(f, t, t) } catch {  } }
}

describe('the quiet finalizer', () => {
  test('on waking: a session still in use waits for the rest of the quiet time; a quiet one is finalized; a finalized one needs nothing', async () => {
    await withBrain(async ({ repo }) => {
      await sessionStart('codex', SID, repo)
      appendSpool('codex', SID, [{ ts: Date.now(), ev: 'prompt', excerpt: 'Move the orders service.' }, { ts: Date.now() + 1, ev: 'stop', excerpt: 'Moved the orders service to CockroachDB.' }])
      quietFor('codex', SID, 4 * MIN)
      const rearmed: number[] = []
      const rearm = (_h: Harness, _s: string, o: { delayMs?: number } = {}) => { rearmed.push(o.delayMs ?? 0); return 4242 }
      const busy = await finalizeWhenQuiet('codex', SID, { quietMs: 10 * MIN, rearm, pending: false })
      expect(busy.state).toBe('waiting')
      expect(rearmed).toHaveLength(1)
      expect(Math.abs((rearmed[0] ?? 0) - 6 * MIN)).toBeLessThan(5_000)
      expect(readSessionRecord('codex', SID)?.status).toBe('active')
      quietFor('codex', SID, 11 * MIN)
      const quiet = await finalizeWhenQuiet('codex', SID, { quietMs: 10 * MIN, rearm, pending: false })
      expect(quiet.state).toBe('finalized')
      expect(readSessionRecord('codex', SID)?.status).toBe('ended')
      expect((await listAll(projectRef('demo'))).some(i => i.kind === 'session')).toBe(true)
      expect((await finalizeWhenQuiet('codex', SID, { quietMs: 10 * MIN, rearm, pending: false })).state).toBe('settled')
      expect(rearmed).toHaveLength(1)
    })
  }, 60_000)

  test('the woken finalizer (`mem finalize --when-quiet`, detached) is bounded by the same watchdog as the session-end one', async () => {
    await withBrain(async ({ repo }) => {
      await sessionStart('codex', SID, repo)
      appendSpool('codex', SID, [{ ts: Date.now(), ev: 'stop', excerpt: 'Done.' }])
      // Another finalizer holds the session: this one would wait up to 30 s for the lock.
      const release = await acquireLock(join(locksDir(), `finalize-codex-${SID}.lock`), { heartbeat: true })
      try {
        const t = Date.now()
        const r = await run([process.execPath, join(REPO, 'src', 'cli', 'main.ts'), 'mem', 'finalize', '--harness', 'codex', '--session', SID, '--when-quiet'], {
          cwd: repo, timeoutMs: 25_000,
          env: { ...process.env, BURACLE_FINALIZER: '1', BURACLE_FINALIZER_WATCHDOG_MS: '1500', BURACLE_QUIET_FINALIZE_MS: '0', BURACLE_NO_AUTOSTART: '1' },
        })
        expect(r.timedOut).toBe(false)
        expect(r.code).toBe(1)
        expect(Date.now() - t).toBeLessThan(15_000)
      } finally { release?.() }
    })
  }, 30_000)

  test('a session that never goes quiet is not waited for past the bound; the next turn end arms a new wait', async () => {
    await withBrain(async ({ repo }) => {
      await sessionStart('codex', SID, repo)
      appendSpool('codex', SID, [{ ts: Date.now(), ev: 'stop', excerpt: 'Done.' }])
      const now = Date.now()
      // The waiter armed at the first turn end, as `armQuietFinalizer` records it.
      atomicWriteSync(quietMarkerFile('codex', SID), JSON.stringify({ pid: process.pid, armedMs: now, dueMs: now + 10 * MIN }))
      const kept: number[] = []
      const r = await finalizeWhenQuiet('codex', SID, { nowMs: now, quietMs: 10 * MIN, pending: false, rearm: (_h, _s, o = {}) => { kept.push(o.armedMs ?? -1); return 4242 } })
      expect(r.state).toBe('waiting')
      expect(kept).toEqual([now])
      atomicWriteSync(quietMarkerFile('codex', SID), JSON.stringify({ pid: process.pid, armedMs: now, dueMs: now + 10 * MIN }))
      const late = await finalizeWhenQuiet('codex', SID, { nowMs: now + QUIET_WAIT_MAX_MS + 1, quietMs: QUIET_WAIT_MAX_MS * 2, pending: false, rearm: () => { throw new Error('no new wait past the bound') } })
      expect(late.state).toBe('stopped')
      expect(readQuietMarker('codex', SID)).toBeUndefined()
    })
  })
})

/**
 * Every harness, from its own entry: a turn end spools a `turn` or `stop` entry, and that arms one detached waiter.
 * Command hooks run as the host runs them (`buracle hook <harness> Stop` with the host's payload); the in-process
 * hosts call their own memory bridge, the code their bundles carry. The payloads carry no assistant text, and AGY's turn
 * was cancelled: every main-session turn end arms the waiter, not only one with an answer to spool.
 */
const STOP_PAYLOAD: Partial<Record<Harness, (sid: string, cwd: string) => Record<string, unknown>>> = {
  claude: (sid, cwd) => ({ session_id: sid, cwd, hook_event_name: 'Stop', stop_hook_active: false }),
  codex: (sid, cwd) => ({ session_id: sid, cwd, hook_event_name: 'Stop', stop_hook_active: false }),
  qwen: (sid, cwd) => ({ session_id: sid, cwd, hook_event_name: 'Stop', stop_hook_active: false }),
  agy: (sid, cwd) => ({ conversationId: sid, cwd, workspacePaths: [cwd], terminationReason: 'USER_CANCELLED', fullyIdle: true }),
}

const IN_PROCESS: Partial<Record<Harness, (sid: string) => Promise<void> | void>> = {
  opencode: sid => memoryBridge.append(sid, [{ ts: Date.now(), ev: 'turn' }]),
  omp: sid => createMemoryBridge({ harness: 'omp', cli: () => undefined }).appendSpool(sid, [{ ts: Date.now(), ev: 'turn' }]),
  pi: sid => createMemoryBridge({ harness: 'pi', cli: () => undefined }).appendSpool(sid, [{ ts: Date.now(), ev: 'turn' }]),
}

describe('per harness: a turn end arms the quiet finalizer through the harness\'s own entry', () => {
  test('the table covers every harness, each by its command hook or its in-process bridge', () => {
    for (const h of HARNESSES) expect(STOP_PAYLOAD[h] !== undefined || IN_PROCESS[h] !== undefined).toBe(true)
    for (const h of HARNESSES) expect(harnessProfile(h).events.map.stop).not.toBeNull()
  })

  for (const h of HARNESSES) {
    test(h, async () => {
      await withSandbox(async sb => {
        await withEnv({ BURACLE_NO_CAPTURE: undefined, BURACLE_NO_AUTOSTART: undefined, BURACLE_QUIET_FINALIZE_MS: String(60 * MIN) }, async () => {
          const sid = SID.replace(/01$/, String(10 + HARNESSES.indexOf(h)))
          try {
            const payload = STOP_PAYLOAD[h]
            if (payload !== undefined) {
              const r = await run([process.execPath, join(REPO, 'src', 'cli', 'main.ts'), 'hook', h, 'Stop'], { stdin: JSON.stringify(payload(sid, sb.root)), cwd: sb.root, env: { ...process.env }, timeoutMs: 30_000 })
              expect(r.code).toBe(0)
            } else await (IN_PROCESS[h] as (sid: string) => Promise<void> | void)(sid)
            const m = readQuietMarker(h, sid)
            expect(m).toBeDefined()
            expect(alive(m?.pid ?? -1)).toBe(true)
            expect((m?.dueMs ?? 0) - (m?.armedMs ?? 0)).toBe(60 * MIN)
            // A second turn end leaves the armed waiter alone: one per session.
            appendSpool(h, sid, [{ ts: Date.now(), ev: 'turn' }])
            expect(readQuietMarker(h, sid)?.pid).toBe(m?.pid)
          } finally { stopWaiter(h, sid) }
        })
      })
    }, 60_000)
  }

  test('nothing is armed under BURACLE_NO_AUTOSTART=1, with capture off, or for the memory\'s own model-call child', async () => {
    await withSandbox(async () => {
      for (const env of [{ BURACLE_NO_CAPTURE: undefined, BURACLE_NO_AUTOSTART: '1' }, { BURACLE_NO_CAPTURE: '1', BURACLE_NO_AUTOSTART: undefined }, { BURACLE_NO_CAPTURE: undefined, BURACLE_NO_AUTOSTART: undefined, BURACLE_MEMORY_RUNNER: '1' }]) {
        await withEnv(env, () => {
          appendSpool('codex', SID, [{ ts: Date.now(), ev: 'stop' }])
          expect(readQuietMarker('codex', SID)).toBeUndefined()
        })
      }
    })
  })
})

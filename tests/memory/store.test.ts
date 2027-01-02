import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MemItem } from '../../src/core/memory/brain'
import { observationId, type Observation } from '../../src/core/memory/observation'
import { closeAllCortex, CortexClient, CortexError, cortexFor } from '../../src/memory/cortex'
import { brainDbFile, brainLockFile } from '../../src/memory/layout'
import { tryLock } from '../../src/memory/lock'
import { bucketCounts, bucketExists, deleteItem, getStored, listAll, listObservations, personRef, projectRef, refKey, saveItem, saveObservation, searchLayer, storedSave, withBrainLock } from '../../src/memory/store'
import { withEnv, withSandbox } from '../helpers/sandbox'
import { REAL_CORTEXDB } from './helpers'

afterEach(async () => { await closeAllCortex() })

function item(over: Partial<MemItem> & Pick<MemItem, 'id' | 'title'>): MemItem {
  return {
    kind: 'decision', layer: 'project', summary: '', body: '', tags: [], sources: [], about: [], status: 'active', review: 'pending',
    importance: 3, created: '2026-10-13T10:00:00Z', updated: '2026-10-13T10:00:00Z', author: 'agent', version: 1, history: [], ...over,
  }
}

describe('store', () => {
  test('a live holder keeps the brain lock past staleMs (heartbeat); a waiter gets it only after the release, and a lock wait fails as busy', async () => {
    await withSandbox(async () => {
      const ref = projectRef('alpha')
      const lock = brainLockFile(refKey(ref))
      let released = false
      // The holder keeps the lock until the test lets go, so a slow runner cannot end it early.
      let letGo!: () => void
      const gate = new Promise<void>(resolve => { letGo = resolve })
      const holder = withBrainLock(ref, async () => { await gate; released = true }, { staleMs: 300 })
      await Bun.sleep(100)
      const attempts: boolean[] = []
      for (let n = 0; n < 7; n++) { attempts.push(tryLock(lock, 300) !== undefined); await Bun.sleep(100) }
      expect(attempts).toEqual([false, false, false, false, false, false, false])
      await expect(withBrainLock(ref, async () => 'never', { timeoutMs: 50, staleMs: 300 })).rejects.toMatchObject({ code: 'busy', message: 'the memory of alpha is busy; try again' })
      letGo()
      await holder
      expect(released).toBe(true)
      const release = tryLock(lock, 300)
      expect(release).toBeDefined()
      release?.()
    })
  })

  test('a saved memory reads back whole, with its body and metadata', async () => {
    await withSandbox(async () => {
      const ref = projectRef('alpha')
      await saveItem(ref, item({ id: 'decision-use-cortexdb', title: 'Use CortexDB per project', summary: 'One file per project', body: 'Nothing leaks.', tags: ['memory'], sources: ['src/memory/store.ts:10'] }))
      const got = await getStored(ref, 'decision-use-cortexdb')
      expect(got?.item.title).toBe('Use CortexDB per project')
      expect(got?.item.summary).toBe('One file per project')
      expect(got?.item.body).toBe('Nothing leaks.')
      expect(got?.item.tags).toEqual(['memory'])
      expect(got?.item.sources).toEqual(['src/memory/store.ts:10'])
      expect(got?.item.layer).toBe('project')
      const all = await listAll(ref)
      expect(all.map(i => i.id)).toEqual(['decision-use-cortexdb'])
    })
  })

  test('search reaches Turkish inflections and the dotless i through the terms line', async () => {
    await withSandbox(async () => {
      const ref = personRef()
      await saveItem(ref, { ...item({ id: 'preference-short-answers', title: 'Kullanıcının yanıtları kısa olmalı', kind: 'preference' }), layer: 'person' })
      for (const q of ['yanıt', 'yanit', 'kullanici', 'KULLANICI', 'kısa']) {
        const hits = await searchLayer(ref, q, 10)
        expect(hits.map(h => h.item.id)).toEqual(['preference-short-answers'])
      }
    })
  })

  test('one project never answers for another', async () => {
    await withSandbox(async () => {
      await saveItem(projectRef('alpha'), item({ id: 'gotcha-canary', title: 'Canary only in alpha', kind: 'gotcha' }))
      expect(await listAll(projectRef('beta'))).toEqual([])
      expect(await searchLayer(projectRef('beta'), 'canary', 10)).toEqual([])
      expect(await getStored(projectRef('beta'), 'gotcha-canary')).toBeUndefined()
      expect(await bucketExists(projectRef('beta'))).toBe(false)
    })
  })

  test('superseding hides the old memory from search and marks it superseded', async () => {
    await withSandbox(async () => {
      const ref = projectRef('alpha')
      await saveItem(ref, item({ id: 'decision-orders-on-postgres', title: 'Orders live in PostgreSQL' }))
      await saveItem(ref, item({ id: 'decision-orders-on-cockroach', title: 'Orders live in CockroachDB' }), {}, { supersedes: ['decision-orders-on-postgres'] })
      expect((await searchLayer(ref, 'orders', 10)).map(h => h.item.id)).toEqual(['decision-orders-on-cockroach'])
      const old = await getStored(ref, 'decision-orders-on-postgres')
      expect(old?.item.status).toBe('superseded')
      expect(old?.item.supersededBy).toBe('decision-orders-on-cockroach')
    })
  })

  test('delete removes a memory and reports a missing one', async () => {
    await withSandbox(async () => {
      const ref = projectRef('alpha')
      await saveItem(ref, item({ id: 'decision-x', title: 'X' }))
      expect(await deleteItem(ref, 'decision-x')).toBe(true)
      expect(await deleteItem(ref, 'decision-x')).toBe(false)
      expect(await getStored(ref, 'decision-x')).toBeUndefined()
    })
  })

  test('the child gets only CORTEXDB_PATH of the CortexDB variables', async () => {
    await withSandbox(async (sb) => {
      await withEnv({ CORTEXDB_REMOTE: 'brain.example:47821', CORTEXDB_EMBED_BASE_URL: 'http://embed.example' }, async () => {
        const { cortexEnv } = await import('../../src/memory/cortex')
        const env = cortexEnv(`${sb.home}/x.db`)
        expect(env['CORTEXDB_PATH']).toBe(`${sb.home}/x.db`)
        expect(env['CORTEXDB_REMOTE']).toBeUndefined()
        expect(env['CORTEXDB_EMBED_BASE_URL']).toBeUndefined()
      })
    })
  })

  /** A CortexDB that exits with code 1 before it answers, as the loser of a start race does, the first `losses` times. */
  function racingCortex(root: string, losses: number, after: 'start' | 'call' = 'start'): { bin: string, starts: () => number } {
    const count = join(root, 'starts.txt')
    const bin = join(root, 'racing-cortexdb.ts')
    const fake = join(import.meta.dir, '..', 'fixtures', 'cortexdb', 'fake-cortexdb.ts')
    writeFileSync(bin, [
      `import { appendFileSync, readFileSync } from 'node:fs'`,
      `appendFileSync(${JSON.stringify(count)}, 'x')`,
      `if (readFileSync(${JSON.stringify(count)}, 'utf8').length <= ${losses}) {`,
      after === 'start'
        ? `  process.exit(1)`
        : `  for await (const line of console) { const m = JSON.parse(line); if (m.method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} })); if (m.method === 'tools/call') process.exit(1) }`,
      `}`,
      `await import(${JSON.stringify(fake)})`,
    ].join('\n'))
    return { bin, starts: () => (existsSync(count) ? readFileSync(count, 'utf8').length : 0) }
  }

  test('a save does not hide what another process wrote since the last list', async () => {
    await withSandbox(async () => {
      const ref = projectRef('alpha')
      await saveItem(ref, item({ id: 'decision-a', title: 'A' }))
      expect(await listAll(ref)).toHaveLength(1)
      const other = new CortexClient(brainDbFile())
      await other.call('memory_save', storedSave(ref, item({ id: 'decision-b', title: 'B' })))
      await other.close()
      await saveItem(ref, item({ id: 'decision-c', title: 'C' }))
      expect((await listAll(ref)).map(i => i.id).sort()).toEqual(['decision-a', 'decision-b', 'decision-c'])
    })
  })

  const linking = (...ids: string[]): Observation => ({
    id: observationId('run1', 1), layer: 'project', created: '2027-01-02T10:00:00Z', updated: '2027-01-02T10:00:00Z', version: 1,
    members: ids.map(id => ({ id, version: 1, hash: 'h', run: 'run1', at: '2027-01-02T10:00:00Z' })),
  })

  test('an observation is in no list, search, count or single read, and a deleted memory leaves it without a trace', async () => {
    await withSandbox(async () => {
      const ref = projectRef('alpha')
      for (const id of ['a', 'b', 'c']) await saveItem(ref, item({ id: `decision-${id}`, title: `Orders rule ${id}` }))
      const beta = projectRef('beta')
      await saveItem(beta, item({ id: 'decision-a', title: 'Orders rule of beta' }))
      await saveObservation(ref, linking('decision-a', 'decision-b', 'decision-c'))
      await saveObservation(beta, linking('decision-a', 'decision-x'))
      expect((await listObservations(ref)).map(o => o.members.length)).toEqual([3])
      expect((await listAll(ref)).map(i => i.id).sort()).toEqual(['decision-a', 'decision-b', 'decision-c'])
      expect((await bucketCounts()).projects).toEqual(new Map([['alpha', 3], ['beta', 1]]))
      expect(await getStored(ref, 'observation-run1-1')).toBeUndefined()
      for (const q of ['observation', 'run1', 'zzobservationlink', 'decision-a', 'orders rule']) expect((await searchLayer(ref, q, 20)).filter(h => h.item.id.startsWith('observation'))).toEqual([])

      expect(await deleteItem(ref, 'decision-b')).toBe(true)
      expect((await listObservations(ref))[0]).toMatchObject({ version: 2, members: [{ id: 'decision-a' }, { id: 'decision-c' }] })
      expect(JSON.stringify(await listObservations(ref))).not.toContain('decision-b')
      // The same id in another brain is another memory.
      expect((await listObservations(beta))[0]?.members).toHaveLength(2)
      expect(await deleteItem(ref, 'decision-c')).toBe(true)
      expect(await listObservations(ref)).toEqual([])
      expect((await listAll(ref)).map(i => i.id)).toEqual(['decision-a'])
    })
  })

  test.skipIf(REAL_CORTEXDB)('a delete that stops half-way leaves an unlinked memory, never a link to a deleted one; the next delete ends it', async () => {
    await withSandbox(async () => {
      const ref = projectRef('alpha')
      for (const id of ['a', 'b', 'c']) await saveItem(ref, item({ id: `decision-${id}`, title: id }))
      await saveObservation(ref, linking('decision-a', 'decision-b', 'decision-c'))
      await closeAllCortex()
      await withEnv({ FAKE_CORTEXDB_FAIL: 'memory_delete' }, async () => { await expect(deleteItem(ref, 'decision-b')).rejects.toThrow('injected failure') })
      await closeAllCortex()
      expect((await listObservations(ref))[0]?.members.map(m => m.id)).toEqual(['decision-a', 'decision-c'])
      expect(await getStored(ref, 'decision-b')).toBeDefined()
      expect(await deleteItem(ref, 'decision-b')).toBe(true)
      expect(await getStored(ref, 'decision-b')).toBeUndefined()
      expect((await listObservations(ref))[0]?.members).toHaveLength(2)
    })
  })

  test('a child that loses the start race is started again and the write is kept', async () => {
    await withSandbox(async (sb) => {
      const racing = racingCortex(sb.root, 2)
      await withEnv({ BURACLE_CORTEXDB_BIN: racing.bin }, async () => {
        const ref = projectRef('alpha')
        await saveItem(ref, item({ id: 'decision-x', title: 'X' }))
        expect((await getStored(ref, 'decision-x'))?.item.title).toBe('X')
        expect(racing.starts()).toBe(3)
      })
    })
  })

  test('a child that never gets ready fails after two more starts', async () => {
    await withSandbox(async (sb) => {
      const racing = racingCortex(sb.root, 99)
      await withEnv({ BURACLE_CORTEXDB_BIN: racing.bin }, async () => {
        const err = await cortexFor(`${sb.home}/z.db`).call('memory_list_all', {}).catch(e => e)
        expect(err).toMatchObject({ code: 'exited' })
        expect(racing.starts()).toBe(3)
      })
    })
  })

  test('a request that was sent is never repeated: a child that dies on it is an error', async () => {
    await withSandbox(async (sb) => {
      const racing = racingCortex(sb.root, 1, 'call')
      await withEnv({ BURACLE_CORTEXDB_BIN: racing.bin }, async () => {
        const err = await cortexFor(`${sb.home}/w.db`).call('memory_save', {}).catch(e => e)
        expect(err).toMatchObject({ code: 'exited' })
        expect(racing.starts()).toBe(1)
      })
    })
  })

  test('a missing binary is a not_installed error', async () => {
    await withSandbox(async (sb) => {
      await withEnv({ BURACLE_CORTEXDB_BIN: `${sb.root}/nope` }, async () => {
        const err = await cortexFor(`${sb.home}/y.db`).call('memory_list_all', {}).catch(e => e)
        expect(err).toBeInstanceOf(CortexError)
        expect((err as CortexError).code).toBe('not_installed')
      })
    })
  })
})

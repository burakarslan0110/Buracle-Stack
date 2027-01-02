import { describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { main } from '../../src/cli/router'
import type { MemItem } from '../../src/core/memory/brain'
import { DREAM_BUDGET } from '../../src/core/memory/budgets'
import { observationId } from '../../src/core/memory/observation'
import { update, write } from '../../src/memory/api'
import { closeAllCortex, CortexClient, cortexFor, withCortexDeadline } from '../../src/memory/cortex'
import { withModelSlot } from '../../src/memory/distill'
import { dream, dreamAfterSession, dreamRuns, readDreamState, undoDream } from '../../src/memory/dream'
import { brainDbFile, dreamStateFile, locksDir, sessionRecordFile } from '../../src/memory/layout'
import { tryLock } from '../../src/memory/lock'
import { claimHash, viewsOf } from '../../src/memory/observations'
import { choiceRunner } from '../../src/memory/model'
import type { ModelRunner } from '../../src/memory/runner'
import { readSessionRecord, sessionStart, writeSessionRecord } from '../../src/memory/session-record'
import { memoryStatusReport } from '../../src/memory/status-report'
import { deleteItem, listAll, listObservations, personRef, projectRef, rawRows, saveItem, saveObservation, withBrainLock, type BrainRef } from '../../src/memory/store'
import { withEnv } from '../helpers/sandbox'
import { humanCtx, REAL_CORTEXDB, withBrain } from './helpers'

const ref = projectRef('demo')
const SID = '0199a213-81c0-7800-8aa1-bbab2a035c01'
const WEEK = ['Archive orders expire after a week', 'Orders in the archive expire when a week has passed', 'Archive orders expire once a week has passed']

function item(id: string, title: string, over: Partial<MemItem> = {}): MemItem {
  return {
    id: `knowledge-${id}`, kind: 'knowledge', layer: 'project', title, summary: '', body: '', tags: [], sources: [`session:session-codex-00000${id.slice(-1)}`], about: [], status: 'active', review: 'pending',
    importance: 3, created: '2026-10-13T10:00:00Z', updated: '2026-10-13T10:00:00Z', author: 'agent', version: 1, history: [], ...over,
  }
}
const seed = async (titles: readonly string[] = WEEK, to: BrainRef = ref): Promise<void> => {
  for (const [n, t] of titles.entries()) await saveItem(to, item(String.fromCharCode(97 + n), t, { layer: to.layer }))
}

/** A model that groups the shown memories by their ids, and remembers what it was asked. */
function model(...groups: string[][]): { runner: ModelRunner, prompts: string[] } {
  const prompts: string[] = []
  return {
    prompts,
    runner: async prompt => {
      prompts.push(prompt)
      const shown = new Map([...prompt.matchAll(/\[(M\d+)\] [^\n]*\n([^\n]+)/g)].map(m => [m[2] as string, m[1] as string]))
      return { ok: true, text: JSON.stringify({ groups: groups.map(g => ({ memories: g.map(t => ({ ref: shown.get(t) ?? 'M99', quote: t })) })) }) }
    },
  }
}

/** Every stored row that is a memory, byte for byte. */
async function memoryRows(): Promise<string> {
  const rows = (await rawRows(brainDbFile()) as Array<{ id: string, metadata?: { type?: string } }>).filter(r => r.metadata?.type !== 'observation')
  return JSON.stringify(rows.sort((a, b) => (a.id < b.id ? -1 : 1)))
}
const views = async (of: BrainRef = ref) => viewsOf(await listObservations(of), await listAll(of), Date.now())

describe('dream', () => {
  test('links the memories that say the same, leaves them as they are, and is undone by its run', async () => {
    await withBrain(async () => {
      await seed([...WEEK, 'The mobile client ships through TestFlight'])
      const before = await memoryRows()
      const m = model(WEEK)
      const dry = await dream(ref, { runner: m.runner, dryRun: true })
      expect(dry).toMatchObject({ ran: true, dryRun: true, links: [{ evidence: 3, grown: false, memories: [{}, {}, {}] }] })
      expect(await listObservations(ref)).toEqual([])
      expect(existsSync(dreamStateFile())).toBe(false)

      const r = await dream(ref, { runner: m.runner })
      expect(r).toMatchObject({ ran: true, asked: 3, dropped: [], links: [{ observation: observationId(r.run, 1), evidence: 3 }] })
      expect(m.prompts[1]).not.toContain('TestFlight')
      expect((await views()).map(v => [v.members.map(i => i.id).sort(), v.evidence])).toEqual([[['knowledge-a', 'knowledge-b', 'knowledge-c'], 3]])
      const row = (await rawRows(brainDbFile()) as Array<{ id: string }>).find(x => x.id.includes('observation-'))
      for (const word of ['Archive', 'archive', 'expire', 'week']) expect(JSON.stringify(row)).not.toContain(word)
      expect(await dreamRuns()).toMatchObject([{ run: r.run, brains: ['project:demo'], memories: 3, undone: false }])

      expect(await undoDream(r.run)).toEqual({ run: r.run, observations: 1, memories: 3 })
      const undone = JSON.stringify(await listObservations(ref))
      expect(await undoDream(r.run)).toEqual({ run: r.run, observations: 0, memories: 0 })
      expect(JSON.stringify(await listObservations(ref))).toBe(undone)
      expect(await views()).toEqual([])
      expect(await memoryRows()).toBe(before)

      // The same group does not come back, also when nothing remembers that it was asked about.
      writeFileSync(dreamStateFile(), '{}')
      expect(await dream(ref, { runner: m.runner })).toMatchObject({ skipped: 'nothing-to-link' })
      expect(m.prompts).toHaveLength(2)
    })
  })

  test('a judged pair is not asked about again until one of the two changes', async () => {
    await withBrain(async ({ repo }) => {
      await seed(WEEK.slice(0, 2))
      const m = model()
      expect(await dream(ref, { runner: m.runner })).toMatchObject({ ran: true, links: [] })
      expect(await dream(ref, { runner: m.runner })).toMatchObject({ skipped: 'nothing-to-link' })
      await update(humanCtx(repo), { id: 'knowledge-a', patch: { body: 'see the sweeper' }, origin: 'inferred' })
      expect(await dream(ref, { runner: m.runner })).toMatchObject({ ran: true })
      expect(m.prompts).toHaveLength(2)
    })
  })

  test('a later run adds a new memory to the observation; undoing it takes back that one only', async () => {
    await withBrain(async () => {
      await seed(WEEK.slice(0, 2))
      const first = await dream(ref, { runner: model(WEEK.slice(0, 2)).runner })
      await saveItem(ref, item('c', WEEK[2] as string))
      const second = await dream(ref, { runner: model(WEEK).runner })
      expect(second.links).toMatchObject([{ observation: first.links[0]?.observation, grown: true, evidence: 3 }])
      expect(await listObservations(ref)).toHaveLength(1)
      await undoDream(second.run)
      expect((await views())[0]?.members.map(i => i.id).sort()).toEqual(['knowledge-a', 'knowledge-b'])
    })
  })

  const NEXT = 'The archive drops orders once a week has passed'
  const linkedIds = async (): Promise<string[][]> => (await views()).map(v => v.members.map(i => i.id).sort())

  test('an observation whose memories were all retired meanwhile is not grown', async () => {
    await withBrain(async ({ repo }) => {
      await seed(WEEK.slice(0, 2))
      await dream(ref, { runner: model(WEEK.slice(0, 2)).runner })
      await saveItem(ref, item('c', WEEK[2] as string))
      const m = model(WEEK)
      const r = await dream(ref, { runner: async (p, o) => { for (const id of ['knowledge-a', 'knowledge-b']) await update(humanCtx(repo), { id, patch: { status: 'deprecated' } }); return m.runner(p, o) } })
      expect(r.links).toEqual([])
      expect(r.dropped).toEqual([expect.stringContaining('changed meanwhile')])
    })
  })

  test('a memory left alone by an undone run, or by a retired partner, is free for another link; what was undone stays apart', async () => {
    await withBrain(async () => {
      await seed(WEEK.slice(0, 2))
      const first = await dream(ref, { runner: model(WEEK.slice(0, 2)).runner })
      await saveItem(ref, item('c', WEEK[2] as string))
      await dream(ref, { runner: model(WEEK).runner })
      await undoDream(first.run)
      expect(await views()).toEqual([])
      await saveItem(ref, item('d', NEXT))
      expect((await dream(ref, { runner: model([WEEK[2] as string, NEXT]).runner })).links).toHaveLength(1)
      expect(await linkedIds()).toEqual([['knowledge-c', 'knowledge-d']])
      writeFileSync(dreamStateFile(), '{}')
      expect((await dream(ref, { runner: model(WEEK).runner })).links).toEqual([])
    })
    await withBrain(async ({ repo }) => {
      await seed(WEEK.slice(0, 2))
      await dream(ref, { runner: model(WEEK.slice(0, 2)).runner })
      await update(humanCtx(repo), { id: 'knowledge-b', patch: { status: 'deprecated' } })
      await saveItem(ref, item('c', WEEK[2] as string))
      expect((await dream(ref, { runner: model([WEEK[0] as string, WEEK[2] as string]).runner })).links).toHaveLength(1)
      expect(await linkedIds()).toEqual([['knowledge-a', 'knowledge-c']])
      expect(await listObservations(ref)).toHaveLength(1)
    })
  })

  test('a busy brain holds the model slot no longer than the run may take, and its group is asked about again', async () => {
    await withBrain(async () => {
      await seed()
      const { totalMs, writeMs } = DREAM_BUDGET
      Object.assign(DREAM_BUDGET, { totalMs: 1_200, writeMs: 400 })
      try {
        const m = model(WEEK)
        let given = 0
        const from = Date.now()
        const r = await withBrainLock(ref, () => dream(ref, { runner: async (p, o) => { given = o.timeoutMs; return m.runner(p, o) } }))
        expect(given).toBeLessThanOrEqual(800)
        expect(r).toMatchObject({ skipped: 'store-failed', links: [] })
        expect(Date.now() - from).toBeLessThan(4_000)
        // A store that answers slowly is cut off at the deadline too.
        const call = CortexClient.prototype.call
        const spy = spyOn(CortexClient.prototype, 'call').mockImplementation(async function (this: CortexClient, name: string, args: Record<string, unknown>) { await Bun.sleep(150); return call.call(this, name, args) as never })
        let replied = 0
        try {
          expect(await dream(ref, { runner: async (p, o) => { await Bun.sleep(o.timeoutMs - 20); replied = Date.now(); return m.runner(p, o) } })).toMatchObject({ skipped: 'store-failed', links: [] })
          expect(Date.now() - replied).toBeLessThan(DREAM_BUDGET.writeMs + 250)
        } finally { spy.mockRestore() }
      } finally { Object.assign(DREAM_BUDGET, { totalMs, writeMs }) }
      expect((await dream(ref, { runner: model(WEEK).runner })).links).toHaveLength(1)
    })
  })

  test('both brains of one automatic run share its time, and a call waits for the ones before it no longer than it may', async () => {
    await withBrain(() => withEnv({ BURACLE_NO_AUTOSTART: undefined }, async () => {
      await seed(['Something else entirely'])
      await seed(WEEK, personRef())
      const { totalMs, writeMs } = DREAM_BUDGET
      Object.assign(DREAM_BUDGET, { totalMs: 1_500, writeMs: 200 })
      let given = 0
      const from = Date.now()
      try {
        await dreamAfterSession('demo', { embedder: () => { Bun.sleepSync(400); return undefined }, runner: async (_p, o) => { given = o.timeoutMs; return { ok: false, text: '', error: 'x' } } })
      } finally { Object.assign(DREAM_BUDGET, { totalMs, writeMs }) }
      expect(given).toBeGreaterThan(0)
      // Both embedders ran before the one call, so 800 of the 1,300 ms are gone.
      expect(given).toBeLessThanOrEqual(500)
      expect(Date.now() - from).toBeLessThan(1_700)

      const client = cortexFor(brainDbFile())
      // A call that takes 300 ms stands before it in the queue.
      const queue = client as unknown as { chain: Promise<unknown> }
      queue.chain = Bun.sleep(300)
      const before = client.call('memory_list_all', { limit: 1 })
      const t = Date.now()
      const late = await withCortexDeadline(Date.now() + 30, () => client.call('memory_list_all', { limit: 1 })).catch(e => e)
      expect(late).toMatchObject({ code: 'timeout' })
      expect(Date.now() - t).toBeLessThan(200)
      await before
    }))
  })

  test('a run by hand that started no model leaves the day to the automatic one', async () => {
    await withBrain(() => withEnv({ BURACLE_NO_AUTOSTART: undefined }, async () => {
      await seed()
      const at = Date.now()
      expect(await dream(ref, { nowMs: at, runner: async () => ({ ok: false, text: '', error: 'no time', asked: false }) })).toMatchObject({ called: false })
      expect(readDreamState().brains['project:demo']?.at).toBeUndefined()
      expect(await dreamAfterSession('demo', { nowMs: at + 2 * 3600_000, runner: model(WEEK).runner })).toMatchObject({ state: 'dreamed', result: { links: [{}] } })
    }))
  })

  test('a damaged state file counts as not there, part by part', async () => {
    await withBrain(async ({ repo }) => {
      await seed(['Something else entirely'])
      mkdirSync(dirname(dreamStateFile()), { recursive: true })
      for (const text of ['null', '[]', '{"v":1}', '{"v":1,"brains":{},"last":null}', '{"v":1,"brains":{"person":null},"calledAt":"x","last":{"at":"y"}}', '{"v":1,"brains":[1],"last":7}']) {
        writeFileSync(dreamStateFile(), text)
        expect({ text, state: readDreamState() }).toEqual({ text, state: { v: 1, brains: {} } })
        expect((await memoryStatusReport(humanCtx(repo))).text).not.toContain('Last dream')
      }
      writeFileSync(dreamStateFile(), '{"v":1,"brains":{"person":{"at":5,"asked":["a",3]}},"calledAt":6,"last":{"at":7,"brain":"person","links":{"toString":null},"model":3}}')
      expect((await memoryStatusReport(humanCtx(repo))).text).toContain('Last dream')
      expect(readDreamState()).toEqual({ v: 1, brains: { person: { at: 5, asked: ['a'] } }, calledAt: 6, last: { at: 7, brain: 'person' } })
    })
  })

  test('a memory that changes, goes or gets the user\'s word while the model thinks drops its group', async () => {
    const changes: Array<[string, (repo: string) => Promise<unknown>]> = [
      ['rewritten', repo => update(humanCtx(repo), { id: 'knowledge-b', patch: { title: 'Orders in the archive never expire' } })],
      ['verified', repo => update(humanCtx(repo), { id: 'knowledge-b', patch: { review: 'ok' } })],
      ['retired', repo => update(humanCtx(repo), { id: 'knowledge-b', patch: { status: 'deprecated' } })],
      ['deleted', () => deleteItem(ref, 'knowledge-b')],
    ]
    for (const [what, change] of changes) {
      await withBrain(async ({ repo }) => {
        await seed()
        const m = model(WEEK)
        const r = await dream(ref, { runner: async (p, o) => { await change(repo); return m.runner(p, o) } })
        expect({ what, links: r.links, dropped: r.dropped }).toEqual({ what, links: [], dropped: ['group 1: knowledge-b changed meanwhile'] })
        expect(await listObservations(ref)).toEqual([])
      })
    }
  })

  test('two runs at once make one observation', async () => {
    await withBrain(async () => {
      await seed()
      const m = model(WEEK)
      const r = await Promise.all([dream(ref, { runner: m.runner, waitMs: 5_000 }), dream(ref, { runner: m.runner, waitMs: 5_000 })])
      expect(r.map(x => x.links.length).sort()).toEqual([0, 1])
      expect(await listObservations(ref)).toHaveLength(1)
      await withModelSlot(async () => { expect(await dream(ref, { runner: m.runner })).toMatchObject({ skipped: 'busy', links: [] }) })
    })
  })

  test('a failed call writes nothing; a malformed answer makes room for other memories after three', async () => {
    await withBrain(async () => {
      await seed()
      expect(await dream(ref, { runner: async () => ({ ok: false, text: '', error: 'codex: no answer within 120 s' }) })).toMatchObject({ ran: false, skipped: 'runner-failed', detail: 'codex: no answer within 120 s' })
      const bad: ModelRunner = async () => ({ ok: true, text: 'Sorry, I cannot do that.' })
      for (const n of [1, 2, 3]) {
        expect(await dream(ref, { runner: bad })).toMatchObject({ ran: false, skipped: 'invalid-reply' })
        expect(readDreamState().brains['project:demo']?.bad).toBe(n === 3 ? undefined : n)
      }
      expect(await dream(ref, { runner: bad })).toMatchObject({ skipped: 'nothing-to-link' })
      expect(await listObservations(ref)).toEqual([])
    })
  })

  test('an excluded project is asked nothing, and one excluded while the model thinks gets nothing written', async () => {
    await withBrain(async ({ repo, buracleHome }) => {
      await write(humanCtx(repo), { kind: 'knowledge', title: 'Something else entirely', body: 'x' })
      await seed()
      const exclude = (): void => { mkdirSync(buracleHome, { recursive: true }); writeFileSync(join(buracleHome, 'config.yaml'), 'memory:\n  exclude:\n    - me/demo\n') }
      const m = model(WEEK)
      const r = await dream(ref, { runner: async (p, o) => { exclude(); return m.runner(p, o) } })
      expect(r).toMatchObject({ links: [], dropped: [expect.stringContaining('the project is')] })
      expect(await dream(ref, { runner: m.runner })).toMatchObject({ skipped: 'excluded' })
      expect(m.prompts).toHaveLength(1)
      expect(await listObservations(ref)).toEqual([])
    })
  })

  const FIVE = ['Archive orders', 'Billing exports', 'Courier labels', 'Dormant accounts', 'Expense reports'].map(x => [`${x} expire after a week`, `${x} expire when a week has passed`])

  test.skipIf(REAL_CORTEXDB)('a run that dies at its third observation of five is undone like any other', async () => {
    await withBrain(async () => {
      await seed(FIVE.flat())
      const before = await memoryRows()
      await closeAllCortex()
      // The third observation is the third save of this process: the memories were saved before it started.
      const r = await withEnv({ FAKE_CORTEXDB_DIE: 'before:#3' }, () => dream(ref, { runner: model(...FIVE).runner }))
      expect(r).toMatchObject({ skipped: 'store-failed', links: [{}, {}] })
      await closeAllCortex()
      expect(await views()).toHaveLength(2)
      expect(await dreamRuns()).toMatchObject([{ run: r.run, memories: 4 }])
      expect(await undoDream(r.run)).toMatchObject({ observations: 2, memories: 4 })
      expect(await views()).toEqual([])
      // What was not written is asked about again, what was undone is not.
      expect((await dream(ref, { runner: model(...FIVE).runner })).links).toHaveLength(3)
      expect(await memoryRows()).toBe(before)
    })
  })

  test('the representative deleted for good leaves no trace, and undoing the run does not bring it back', async () => {
    await withBrain(async () => {
      await seed()
      const r = await dream(ref, { runner: model(WEEK).runner })
      const first = (await views())[0]?.members[0]?.id as string
      await deleteItem(ref, first)
      expect((await views())[0]?.members).toHaveLength(2)
      expect(JSON.stringify(await rawRows(brainDbFile()))).not.toContain(first)
      await undoDream(r.run)
      expect(JSON.stringify(await rawRows(brainDbFile()))).not.toContain(first)
      expect((await listAll(ref)).map(i => i.id)).not.toContain(first)
    })
  })

  test('links to memories that are gone or say something else are cleared by the next run', async () => {
    await withBrain(async () => {
      await seed()
      const at = '2027-01-02T10:00:00Z'
      const all = await listAll(ref)
      const hashes = new Map(all.map(i => [i.id, claimHash(i)]))
      await saveObservation(ref, { id: 'observation-old-1', layer: 'project', created: at, updated: at, version: 1, members: ['knowledge-a', 'knowledge-b', 'knowledge-gone', 'knowledge-c'].map(id => ({ id, version: 1, hash: id === 'knowledge-c' ? 'other' : hashes.get(id) ?? 'h', run: 'old', at })) })
      await dream(ref, { runner: model().runner })
      expect((await listObservations(ref))[0]?.members.map(m => m.id)).toEqual(['knowledge-a', 'knowledge-b'])
    })
  })

  test('the person brain dreams on its own, and the command line shows, lists and undoes a run', async () => {
    await withBrain(async ({ repo }) => {
      await seed(WEEK, personRef())
      const r = await dream(personRef(), { runner: model(WEEK).runner })
      expect(r).toMatchObject({ brain: 'person', links: [{ evidence: 3 }] })
      expect(await listObservations(ref)).toEqual([])
      const cli = async (...args: string[]): Promise<{ code: number, text: string }> => {
        let text = ''
        const write = (s: string): void => { text += s }
        const code = await main(['mem', 'dream', ...args], { stdout: { write }, stderr: { write }, stdin: { isTTY: true, text: async () => '' } })
        return { code, text }
      }
      expect(await cli('--list')).toEqual({ code: 0, text: `${r.run}  3 memories in person\n` })
      expect(await cli('--undo', 'nope')).toMatchObject({ code: 1, text: expect.stringContaining('there is no run "nope"') })
      // Modes that exclude each other change nothing.
      for (const args of [['--undo', r.run, '--dry-run'], ['--undo', r.run, '--list'], ['--undo', r.run, '--person'], ['--list', '--project', 'demo'], ['--person', '--project', 'demo']]) expect({ args, code: (await cli(...args)).code }).toEqual({ args, code: 1 })
      expect(await dreamRuns()).toMatchObject([{ run: r.run, undone: false }])
      expect(await cli('--undo', r.run)).toEqual({ code: 0, text: 'undone: 3 memories in 1 observation are on their own again\n' })
      expect((await cli('--undo', r.run)).text).toBe(`${r.run} is undone already\n`)
      expect((await cli('--list')).text).toContain('(undone)')
      // The sandbox turns model calls off, so the command says so and asks no harness.
      expect(await cli('--cwd', repo)).toMatchObject({ code: 0, text: expect.stringContaining('BURACLE_NO_DISTILL=1') })
    })
  })

  test('the similarity model is read for a run that has its turn only, and only proposes', async () => {
    await withBrain(() => withEnv({ BURACLE_NO_AUTOSTART: undefined }, async () => {
      const pair = ['The car is washed on Mondays', 'Our automobile gets cleaned at the start of every week']
      await seed(pair)
      let loads = 0
      const embedder = () => { loads++; return (t: string) => (/car|automobile/i.test(t) ? new Float32Array([1, 0]) : new Float32Array([0, 1])) }
      const none = model()
      expect(await dreamAfterSession('demo', { runner: none.runner, embedder: () => undefined })).toMatchObject({ state: 'nothing-to-link' })
      expect((await dreamAfterSession('demo', { runner: none.runner, embedder })).state).toBe('not-due')
      await withModelSlot(async () => { expect((await dreamAfterSession('demo', { runner: none.runner, embedder })).state).toBe('busy') })
      expect(loads).toBe(0)
      // The model finds them alike; the harness says no, and nothing is linked.
      expect(await dream(ref, { runner: none.runner, embedder })).toMatchObject({ ran: true, asked: 2, links: [] })
      expect(loads).toBe(1)
      expect(await listObservations(ref)).toEqual([])
    }))
  })

  const HOUR = 3600_000
  const auto = <T>(fn: () => Promise<T>): Promise<T> => withEnv({ BURACLE_NO_AUTOSTART: undefined }, fn)

  test('after a session the project\'s brain dreams, later the person\'s: one call an hour, one a day for a brain', async () => {
    await withBrain(() => auto(async () => {
      await seed()
      await seed(WEEK, personRef())
      const m = model(WEEK)
      const at = Date.now()
      const states = async (nowMs: number, slug: string | undefined = 'demo') => {
        const r = await dreamAfterSession(slug, { nowMs, runner: m.runner })
        return r.state === 'dreamed' ? `dreamed ${r.result.brain} ${r.result.links.length}` : r.state
      }
      expect(await states(at)).toBe('dreamed project:demo 1')
      expect(await states(at + HOUR / 2)).toBe('not-due')
      expect(await states(at + HOUR + 1)).toBe('dreamed person 1')
      expect(await states(at + 3 * HOUR)).toBe('not-due')
      expect(m.prompts).toHaveLength(2)
      // A day later nothing new is there: no call, and both brains are looked at again after an hour.
      expect(await states(at + 26 * HOUR)).toBe('nothing-to-link')
      expect(await states(at + 26.5 * HOUR)).toBe('not-due')
      expect(await states(at + 27 * HOUR)).toBe('nothing-to-link')
      expect(m.prompts).toHaveLength(2)
      await saveItem(ref, item('n', 'Orders of the archive expire as soon as a week has passed'))
      expect(await states(at + 28 * HOUR)).toBe('dreamed project:demo 0')
      // The clock was set back by a week.
      expect(await states(at - 7 * 24 * HOUR)).toBe('nothing-to-link')
    }))
  })

  test('a backlog without anything new is worked off day by day', async () => {
    await withBrain(() => auto(async () => {
      const subjects = Array.from({ length: 24 }, (_, n) => `${String.fromCharCode(65 + n)}${'bcdfghjk'[n % 8]}onda${'lmnprstv'[(n * 3) % 8]}a queues`)
      const pairs = subjects.map(x => [`${x} drain after a week`, `${x} drain when a week has passed`])
      for (const [n, t] of pairs.flat().entries()) await saveItem(ref, item(`n${n}`, t, { body: `${'detail '.repeat(40)}${n}` }))
      const before = await memoryRows()
      let linked = 0
      let days = 0
      for (; days < 12; days++) {
        const r = await dreamAfterSession('demo', { nowMs: Date.now() + days * 25 * HOUR, runner: model(...pairs).runner })
        if (r.state !== 'dreamed') break
        expect(r.result.links.length).toBeLessThanOrEqual(5)
        linked += r.result.links.length
      }
      expect(linked).toBe(24)
      expect(days).toBeGreaterThanOrEqual(5)
      expect(await memoryRows()).toBe(before)
    }))
  }, 30_000)

  test('it runs nothing when it is turned off, and steps back for a running or waiting capture', async () => {
    await withBrain(async ({ buracleHome, repo }) => {
      await seed()
      const m = model(WEEK)
      const state = async (): Promise<string> => (await dreamAfterSession('demo', { runner: m.runner })).state
      expect(await state()).toBe('off')
      await auto(async () => {
        await withEnv({ BURACLE_NO_CAPTURE: '1' }, async () => { expect(await state()).toBe('off') })
        // The sandbox sets BURACLE_NO_DISTILL=1, which stops every run that would ask a real harness.
        expect((await dreamAfterSession('demo')).state).toBe('off')
        mkdirSync(buracleHome, { recursive: true })
        writeFileSync(join(buracleHome, 'config.yaml'), 'memory:\n  dream: false\n')
        expect(await state()).toBe('off')
        writeFileSync(join(buracleHome, 'config.yaml'), 'memory:\n  dream: true\n')
        await withModelSlot(async () => { expect(await state()).toBe('busy') })
        const running = tryLock(join(locksDir(), 'finalize-codex-0199a213-81c0-7800-8aa1-bbab2a035a53.lock'), 60_000)
        expect(await state()).toBe('waiting')
        running?.()
        await sessionStart('codex', SID, repo)
        const rec = readSessionRecord('codex', SID)
        writeSessionRecord({ ...rec as NonNullable<typeof rec>, status: 'ended', finalizedMs: Date.now() - 5 * HOUR, capture: { state: 'retry', tries: 1, lastTryMs: Date.now() - 5 * HOUR } })
        utimesSync(sessionRecordFile('codex', SID), new Date(Date.now() - 5 * HOUR), new Date(Date.now() - 5 * HOUR))
        expect(await state()).toBe('waiting')
        expect(m.prompts).toEqual([])
      })
    })
  })

  test('a failed automatic run spends the turn of the day; one that reached no model is tried again after an hour; `mem status` names it', async () => {
    await withBrain(({ repo }) => auto(async () => {
      await seed()
      const at = Date.now()
      const broken: ModelRunner = async () => ({ ok: false, text: '', error: 'codex: no answer within 120 s' })
      expect(await dreamAfterSession('demo', { nowMs: at, runner: broken })).toMatchObject({ state: 'dreamed', result: { skipped: 'runner-failed' } })
      expect((await memoryStatusReport(humanCtx(repo))).text).toMatch(/Last dream: .* ago in project:demo: stopped, runner-failed: codex: no answer within 120 s/)
      expect((await dreamAfterSession('demo', { nowMs: at + HOUR / 2, runner: broken })).state).toBe('not-due')
      expect((await dreamAfterSession('demo', { nowMs: at + HOUR + 1, runner: broken })).state).toBe('nothing-to-link')
      // The preparation left less time than a CLI needs: none is started, and the day is not spent.
      const { totalMs } = DREAM_BUDGET
      DREAM_BUDGET.totalMs = 30_000
      try {
        const late = choiceRunner({ picks: [{ harness: 'codex' }], held: [] }, { harnessRunner: () => { throw new Error('started') } })
        expect(await dreamAfterSession('demo', { nowMs: at + 25 * HOUR - 2, runner: late })).toMatchObject({ result: { skipped: 'runner-failed', called: false } })
      } finally { DREAM_BUDGET.totalMs = totalMs }
      const out: ModelRunner = async () => ({ ok: false, text: '', error: 'codex: not logged in', unavailable: true })
      expect(await dreamAfterSession('demo', { nowMs: at + 26 * HOUR, runner: out })).toMatchObject({ state: 'dreamed', result: { skipped: 'runner-unavailable' } })
      expect(await dreamAfterSession('demo', { nowMs: at + 27 * HOUR + 1, runner: model(WEEK).runner })).toMatchObject({ result: { links: [{}] } })
      expect((await memoryStatusReport(humanCtx(repo))).text).toMatch(/Last dream: .*: 1 group\(s\) of memories that say the same linked, run \d{8}-/)
    }))
  })

  test('only the two detached session ends start a dream by themselves', () => {
    const src = join(import.meta.dir, '../../src')
    const users = [...new Bun.Glob('**/*.ts').scanSync(src)].filter(f => readFileSync(join(src, f), 'utf8').includes('dreamAfterSession('))
    expect(users.sort()).toEqual(['cli/commands/mem.ts', 'memory/dream.ts'])
    expect(readFileSync(join(src, 'cli/commands/mem.ts'), 'utf8').match(/await dreamAfter\(hs\)/g)).toHaveLength(2)
  })
})

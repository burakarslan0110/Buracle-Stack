import { describe, expect, test } from 'bun:test'
import type { MemItem } from '../../../src/core/memory/brain'
import { DREAM_BUDGET } from '../../../src/core/memory/budgets'
import { checkDream, dreamable, dreamPrompt, dreamSets, pairKey, type DreamInput, type DreamPrompt } from '../../../src/core/memory/dream'
import type { Observation, ObservationView } from '../../../src/core/memory/observation'

const NOW = Date.parse('2027-01-02T10:00:00Z')
const AT = '2027-01-02T10:00:00.000Z'

function item(id: string, title: string, over: Partial<MemItem> = {}): MemItem {
  return {
    id, kind: 'knowledge', layer: 'project', title, summary: '', body: '', tags: [], sources: [], about: [], status: 'active', review: 'pending',
    importance: 3, created: '2026-10-13T10:00:00Z', updated: '2026-10-13T10:00:00Z', author: 'agent', version: 1, history: [], ...over,
  }
}
const input = (items: MemItem[], over: Partial<DreamInput> = {}): DreamInput => ({ items, views: [], observations: [], nowMs: NOW, asked: () => false, ...over })
const sets = (items: MemItem[], over: Partial<DreamInput> = {}): string[][] => dreamSets(input(items, over)).map(s => s.items.map(i => i.id).sort())
const linked = (items: MemItem[], off: string[] = []): { observation: Observation, view: ObservationView } => {
  const observation: Observation = { id: 'observation-r1-1', layer: 'project', created: AT, updated: AT, version: 1, members: items.map(i => ({ id: i.id, version: 1, hash: 'h', run: 'r1', at: AT, ...(off.includes(i.id) ? { off: true as const } : {}) })) }
  return { observation, view: { observation, members: items.filter(i => !off.includes(i.id)), evidence: 1 } }
}

const A = item('a', 'Orders in the archive expire after a week')
const B = item('b', 'Archive orders expire when a week has passed')
const C = item('c', 'Archive orders expire once a week has passed')
const X = item('x', 'The mobile client ships through TestFlight')

describe('candidates', () => {
  test('a memory that is vouched for, marked, limited in time, retired or not a claim is never one', () => {
    expect(dreamable(A, NOW)).toBe(true)
    for (const over of [
      { origin: 'explicit' }, { pinned: true }, { review: 'ok' }, { verifiedAt: AT }, { contradictedAt: AT }, { expires: '2027-06-01T00:00:00Z' }, { status: 'deprecated' }, { status: 'superseded' },
      { kind: 'core' }, { kind: 'session' }, { kind: 'handoff' }, { kind: 'capture' }, { kind: 'profile' }, { kind: 'convention' },
    ] as Array<Partial<MemItem>>) {
      expect({ over, ok: dreamable({ ...A, ...over }, NOW) }).toEqual({ over, ok: false })
      expect(sets([A, { ...B, ...over }])).toEqual([])
    }
  })

  test('close memories come in one set; another number, name or negation, another subject or a preference beside a fact does not', () => {
    expect(sets([A, B, X])).toEqual([['a', 'b']])
    expect(sets([A, B, C, X])).toEqual([['a', 'b', 'c']])
    expect(sets([item('p', 'API requests time out after 30 seconds'), item('q', 'API requests time out after 10 seconds')])).toEqual([])
    expect(sets([item('p', 'Sessions are stored in Redis'), item('q', 'Sessions are stored in Postgres')])).toEqual([])
    expect(sets([item('p', 'Orders expire in the archive'), item('q', 'Orders never expire in the archive')])).toEqual([])
    expect(sets([A, { ...B, kind: 'preference' }])).toEqual([])
  })

  test('a judged pair, an undone pair and two memories of observations are not asked about; an open observation takes new ones', () => {
    const judged = (x: MemItem, y: MemItem): boolean => [x.id, y.id].sort().join() === 'a,b'
    expect(sets([A, B], { asked: judged })).toEqual([])
    const undone = linked([A, B], ['a', 'b'])
    expect(sets([A, B], { observations: [undone.observation] })).toEqual([])
    const both = linked([A, B])
    expect(sets([A, B], { observations: [both.observation], views: [both.view] })).toEqual([])
    const grown = dreamSets(input([A, B, C], { observations: [both.observation], views: [both.view] }))
    expect(grown.map(s => [s.items.map(i => i.id).sort(), s.grows?.observation.id])).toEqual([[['a', 'b', 'c'], 'observation-r1-1']])
  })

  test('no memory is in two sets, and a set has its limit', () => {
    const many = Array.from({ length: 30 }, (_, n) => item(`m${String.fromCharCode(97 + (n % 26))}${n}`, 'Archive orders expire when a week has passed', { body: `${'note '.repeat(n % 3)}` }))
    const out = sets(many)
    expect(out.length).toBeGreaterThan(1)
    expect(out.every(s => s.length <= DREAM_BUDGET.setMax)).toBe(true)
    expect(new Set(out.flat()).size).toBe(out.flat().length)
  })

  test('the similarity model fills the places no close word match takes; it never replaces a close one and approves nothing', () => {
    // Two directions: what is about a car, and everything else.
    const embed = (t: string): Float32Array => (/car|vehicle|automobile/i.test(t) ? new Float32Array([1, 0]) : new Float32Array([0, 1]))
    const car = item('car', 'The car is washed on Mondays')
    const vehicle = item('vehicle', 'Our automobile gets cleaned at the start of every week')
    expect(sets([car, vehicle, X])).toEqual([])
    expect(sets([car, vehicle, X], { embed })).toEqual([['car', 'vehicle']])
    // Word matches come first, and the set is the same with a model that finds nothing in them.
    expect(sets([A, B, C, car, vehicle], { embed })).toEqual([['a', 'b', 'c'], ['car', 'vehicle']])
    // Another number, name or negation stays a veto, however alike the two are for the model.
    expect(sets([item('p', 'The car takes 30 litres'), item('q', 'A vehicle holds 10 litres')], { embed })).toEqual([])
    expect(sets([item('p', 'The car is insured'), item('q', 'No vehicle has insurance')], { embed })).toEqual([])
    // An item without any known word has no direction.
    expect(sets([car, vehicle], { embed: () => new Float32Array(2) })).toEqual([])
  })

  test('ten thousand memories take a moment, not minutes', () => {
    const words = Array.from({ length: 3000 }, (_, n) => `w${((n * 7919) % 100_003).toString(36)}x`)
    const many = Array.from({ length: 10_000 }, (_, n) => item(`k${n}`, Array.from({ length: 9 }, (_, w) => words[(n * 31 + w * w * 17 + n % (w + 2)) % 3000]).join(' '), { body: Array.from({ length: 30 }, (_, w) => words[(n * 13 + w * 101) % 3000]).join(' ') }))
    const t = performance.now()
    dreamSets(input(many, { embed: text => { const v = new Float32Array(256); v[text.length % 256] = 1; return v } }))
    expect(performance.now() - t).toBeLessThan(20_000)
  })
})

describe('the question and the answer', () => {
  const prompt = (items: MemItem[] = [A, B, C], over: Partial<DreamInput> = {}): DreamPrompt => dreamPrompt(dreamSets(input(items, over)))
  const refOf = (p: DreamPrompt, id: string): string => p.shown.flatMap(s => [...s.refs]).find(([, v]) => v.item.id === id)?.[0] ?? 'M99'
  const group = (p: DreamPrompt, ...ids: string[]): unknown => ({ memories: ids.map(id => ({ ref: refOf(p, id), quote: ({ a: A, b: B, c: C } as Record<string, MemItem>)[id]?.title ?? 'no such words' })) })
  const check = (p: DreamPrompt, groups: unknown): ReturnType<typeof checkDream> => checkDream(JSON.stringify({ groups }), p)

  test('stays under its limit, shows whole sets only, and masks what it is told to', () => {
    const many = Array.from({ length: 120 }, (_, n) => {
      const [x, y] = [`gadget${String.fromCharCode(97 + n % 26)}${'q'.repeat(n % 7 + 1)}`, `valve${'z'.repeat(n % 11 + 1)}`]
      return [item(`s${n}`, `${x} ${y} leaks oil`, { body: 'b'.repeat(390) }), item(`t${n}`, `${x} ${y} leaks some oil`, { body: 'c'.repeat(390) })]
    }).flat()
    const p = prompt(many)
    expect(p.text.length).toBeLessThanOrEqual(DREAM_BUDGET.inputChars)
    expect(p.shown.length).toBeGreaterThan(3)
    for (const s of p.shown) expect(s.refs.size).toBe(s.set.items.length)
    const masked = dreamPrompt(dreamSets(input([A, B])), t => t.replaceAll('archive', '[masked]'))
    expect(masked.text).toContain('Orders in the [masked] expire')
    expect(checkDream(JSON.stringify({ groups: [{ memories: [{ ref: 'M1', quote: A.title }, { ref: 'M2', quote: B.title }] }] }), masked)).toMatchObject({ ok: true, groups: [] })
  })

  test('a good answer, also inside prose or a fence', () => {
    const p = prompt()
    expect(check(p, [group(p, 'a', 'b', 'c')])).toMatchObject({ ok: true, groups: [{ items: [{}, {}, {}] }], dropped: [] })
    expect(checkDream(`Sure:\n\`\`\`json\n${JSON.stringify({ groups: [group(p, 'a', 'b')] })}\n\`\`\``, p)).toMatchObject({ ok: true, groups: [{ items: [{ id: 'a' }, { id: 'b' }] }] })
    expect(check(p, [])).toEqual({ ok: true, groups: [], dropped: [], cut: [] })
  })

  test('a malformed answer is no answer', () => {
    const p = prompt()
    for (const bad of ['', 'none', '{"groups": ', '{"groups": {}}', '[]', '{"groups": [1]}', '{"groups": [{"memories": "M1"}]}', '{"groups": [{"memories": [{"ref": "M1"}]}]}', JSON.stringify({ groups: [group(p, 'a', 'b'), { memories: [{ ref: 1, quote: 'x' }] }] })]) {
      expect({ bad, ok: checkDream(bad, p).ok }).toEqual({ bad, ok: false })
    }
  })

  test('a group with an unknown memory, an invented quote, one memory, or one taken already is dropped alone', () => {
    const p = prompt()
    const good = group(p, 'a', 'b')
    const why = (g: unknown): string => {
      const r = check(p, [g])
      return r.ok && r.groups.length === 0 ? r.dropped[0] ?? '' : 'kept'
    }
    expect(why({ memories: [{ ref: refOf(p, 'a'), quote: A.title }, { ref: 'M77', quote: B.title }] })).toContain('M77 is not in that set')
    expect(why({ memories: [{ ref: 'M77', quote: A.title }] })).toContain('names no memory it was shown')
    expect(why({ memories: [{ ref: refOf(p, 'a'), quote: A.title }, { ref: refOf(p, 'b'), quote: 'Archive orders expire at once' }] })).toContain('is not in its text')
    expect(why({ memories: [{ ref: refOf(p, 'a'), quote: A.title }, { ref: refOf(p, 'b'), quote: 'week' }] })).toContain('is not in its text')
    expect(why({ memories: [{ ref: refOf(p, 'a'), quote: A.title }] })).toContain('fewer than two')
    expect(why({ memories: [{ ref: refOf(p, 'a'), quote: A.title }, { ref: refOf(p, 'a'), quote: A.title }] })).toContain('named twice')
    expect(check(p, [good, group(p, 'b', 'c')])).toMatchObject({ ok: true, groups: [{ items: [{ id: 'a' }, { id: 'b' }] }], dropped: ['group 2: M' + refOf(p, 'b').slice(1) + ' is named twice'] })
  })

  test('every pair has to agree: A like B and B like C does not link A and C', () => {
    const long = item('long', 'API requests time out after 30 seconds')
    const bare = item('bare', 'API requests time out', { summary: 'the client gives up' })
    const short = item('short', 'API requests time out after 10 seconds')
    const p: DreamPrompt = dreamPrompt([{ items: [long, bare, short] }])
    const r = checkDream(JSON.stringify({ groups: [{ memories: [{ ref: 'M1', quote: long.title }, { ref: 'M2', quote: bare.title }, { ref: 'M3', quote: short.title }] }] }), p)
    expect(r).toMatchObject({ ok: true, groups: [] })
    // The titles agree, what the quotes say does not.
    const more = ' The rest of this text explains how the upload is split into parts and sent again.'.repeat(2)
    const t30 = item('t30', 'The upload client gives up', { body: `It waits 30 seconds for the server.${more}` })
    const t10 = item('t10', 'The client of the upload gives up', { body: `It waits 10 seconds for the server.${more}` })
    const q: DreamPrompt = dreamPrompt([{ items: [t30, t10] }])
    const s = checkDream(JSON.stringify({ groups: [{ memories: [{ ref: 'M1', quote: 'It waits 30 seconds for the server.' }, { ref: 'M2', quote: 'It waits 10 seconds for the server.' }] }] }), q)
    expect(s).toMatchObject({ ok: true, groups: [], dropped: [expect.stringContaining('the quotes differ (number: 30 / 10)')] })
  })

  test('a quote may hold a detail the other lacks, but no "not", limit, sign or letter case of its own; a plain word is for the model to judge', () => {
    const redis = [item('r1', 'Session data lives in Redis', { body: 'The login state is there too.' }), item('r2', 'Session data is kept in Redis', { body: 'The cache knows it.' })]
    const p = prompt(redis)
    const quotes = ['Session data lives in Redis\nThe login state is there too.', 'The cache knows it.']
    expect(check(p, [{ memories: redis.map((i, n) => ({ ref: refOf(p, i.id), quote: quotes[n] })) }])).toMatchObject({ ok: true, groups: [{ items: [{ id: 'r1' }, { id: 'r2' }] }] })
    for (const [a, b] of [['Do retry failed invoices', 'Do not retry failed invoices'], ['Use `Foo` for the client', 'Use `foo` for the client'], ['Stop when retries < 5', 'Stop when retries > 5'], ['The clock is off by -1 seconds', 'The clock is off by -2 seconds'], ['Admins may delete it', 'Only admins may delete it']] as const) {
      const long = ' It is explained in the handbook of the billing team, next to the other rules of the job.'.repeat(2)
      const two = [item('x', 'How invoices are handled', { body: a + long }), item('y', 'The handling of invoices', { body: b + long })]
      const q = dreamPrompt([{ items: two }])
      expect({ a, r: check(q, [{ memories: two.map((i, n) => ({ ref: refOf(q, i.id), quote: [a, b][n] })) }]) }).toMatchObject({ a, r: { groups: [], dropped: [expect.stringContaining('the quotes differ')] } })
    }
    expect(sets([item('p', 'Deploy from the main branch'), item('q', 'Deploy from the release branch')])).toEqual([['p', 'q']])
    expect(sets([item('p', 'Passwords are hashed with argon2'), item('q', 'Passwords are hashed with bcrypt')])).toEqual([])
  })

  test('an observation grows as a whole: a group that leaves out a linked memory, or adds none, is dropped', () => {
    const o = linked([A, B])
    const p = prompt([A, B, C], { observations: [o.observation], views: [o.view] })
    expect(check(p, [group(p, 'a', 'b', 'c')])).toMatchObject({ ok: true, groups: [{ set: { grows: { observation: { id: 'observation-r1-1' } } } }] })
    expect(check(p, [group(p, 'a', 'c')])).toMatchObject({ groups: [], dropped: ['group 1: leaves out memories that are linked already'] })
    expect(check(p, [group(p, 'a', 'b')])).toMatchObject({ groups: [], dropped: ['group 1: adds nothing to what is linked already'] })
  })

  test('the key of a pair does not depend on the order and changes with the text', () => {
    const h = (t: string): string => Bun.hash(t).toString(16)
    expect(pairKey(A, B, h)).toBe(pairKey(B, A, h))
    expect(pairKey(A, B, h)).not.toBe(pairKey(A, { ...B, body: 'more' }, h))
  })
})

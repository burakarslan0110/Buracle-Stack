import { describe, expect, test } from 'bun:test'
import { fromCortex, MEM_KINDS, type MemItem } from '../../../src/core/memory/brain'
import { claimText, evidenceOf, keptApart, observationId, observationOf, observationSave, observationView, OBSERVATION_MEMBERS_MAX, withoutMember, withoutRun, type Observation, type ObservationMember } from '../../../src/core/memory/observation'

const NOW = Date.parse('2027-01-02T10:00:00Z')
const AT = '2027-01-02T10:00:00.000Z'
const hash = (t: string): string => `h${t.length}-${t.slice(-12)}`

function item(id: string, over: Partial<MemItem> = {}): MemItem {
  return {
    id, kind: 'knowledge', layer: 'project', title: `Title of ${id}`, summary: '', body: '', tags: [], sources: [], about: [], status: 'active', review: 'pending',
    importance: 3, created: '2026-10-13T10:00:00Z', updated: '2026-10-13T10:00:00Z', author: 'agent', version: 1, history: [], ...over,
  }
}
const member = (i: MemItem, run = 'r1'): ObservationMember => ({ id: i.id, version: i.version, hash: hash(claimText(i)), run, at: AT })
const observation = (...members: ObservationMember[]): Observation => ({ id: observationId('r1', 1), layer: 'project', created: AT, updated: AT, version: 1, members })
const ids = (items: readonly MemItem[]): Map<string, MemItem> => new Map(items.map(i => [i.id, i]))

describe('observation', () => {
  const a = item('knowledge-a')
  const b = item('knowledge-b')
  const c = item('knowledge-c')

  test('survives the store as links only: no title, summary or body, and it is no memory for this version or an older one', () => {
    const secret = item('knowledge-a', { title: 'Orders expire after 7 days', summary: 'the sweeper drops them', body: 'see sweeper.ts' })
    const o = observation(member(secret), { ...member(b), off: true })
    const row = { ...observationSave(o), id: o.id }
    expect(observationOf(JSON.parse(JSON.stringify(row)), 'project')).toEqual(o)
    for (const words of ['Orders', 'sweeper', 'expire']) expect(JSON.stringify({ ...row, metadata: { ...(row as unknown as { metadata: object }).metadata, members: o.members.map(m => ({ ...m, hash: '' })) } })).not.toContain(words)
    expect(MEM_KINDS as string[]).not.toContain('observation')
    expect(fromCortex(row, 'project')).toBeUndefined()
    expect(observationOf({ id: 'knowledge-a', metadata: { buracle: 1, type: 'knowledge' } }, 'project')).toBeUndefined()
  })

  test('a damaged row loses its bad members only, and never holds more than 20 or one twice', () => {
    const many = Array.from({ length: 25 }, (_, n) => member(item(`knowledge-n${n}`)))
    const meta = (members: unknown): unknown => ({ id: 'observation-r1-1', metadata: { buracle: 1, type: 'observation', members } })
    expect(observationOf(meta([many[0], many[0], { id: 'Bad Id', hash: 'x', run: 'r' }, { id: 'knowledge-x' }, null, 7, many[1]]), 'project')?.members.map(m => m.id)).toEqual(['knowledge-n0', 'knowledge-n1'])
    expect(observationOf(meta(many), 'project')?.members).toHaveLength(OBSERVATION_MEMBERS_MAX)
    expect(observationOf(meta('no list'), 'project')?.members).toEqual([])
  })

  test('the view keeps the memories that still say what they said, and needs two', () => {
    const o = observation(member(a), member(b), member(c))
    const seen = (items: MemItem[]): string[] | undefined => observationView(o, ids(items), NOW, hash)?.members.map(i => i.id)
    expect(seen([a, b, c])).toEqual(['knowledge-a', 'knowledge-b', 'knowledge-c'])
    // A new version with the same claim (a source was added, it was verified) stays, and a verified one stands for the group.
    expect(seen([a, { ...b, version: 4, sources: ['src/x.ts'], review: 'ok' }, c])).toEqual(['knowledge-b', 'knowledge-a', 'knowledge-c'])
    expect(seen([a, { ...b, body: 'changed' }, c])).toEqual(['knowledge-a', 'knowledge-c'])
    expect(seen([a, { ...b, status: 'deprecated' }, c])).toEqual(['knowledge-a', 'knowledge-c'])
    expect(seen([a, { ...b, expires: '2027-01-01T00:00:00Z' }, c])).toEqual(['knowledge-a', 'knowledge-c'])
    expect(seen([a, { ...b, contradictedAt: AT }, c])).toEqual(['knowledge-a', 'knowledge-c'])
    expect(seen([a])).toBeUndefined()
    expect(seen([])).toBeUndefined()
  })

  test('evidence a capture adds below a memory changes nothing it claims; any other change of the text does', () => {
    const m = item('a1', { title: 'Orders expire', body: 'After a week.' })
    const more = '\n- 2027-01-02 (from session-codex-035a53): seen again'
    expect(claimText({ ...m, body: `${m.body}\n\nEvidence:${more}` })).toBe(claimText(m))
    expect(claimText({ ...m, body: `${m.body}\n\nEvidence:${more}${more}` })).toBe(claimText(m))
    expect(claimText({ ...m, body: `Evidence:${more}` })).toBe(claimText({ ...m, body: '' }))
    expect(claimText({ ...m, body: `After a month.\n\nEvidence:${more}` })).not.toBe(claimText(m))
    expect(claimText({ ...m, body: `${m.body}\n\nEvidence:${more}\n\nOnly in the test environment.` })).not.toBe(claimText(m))
    expect(claimText({ ...m, body: `${m.body}\n\nEvidence: see the ticket` })).not.toBe(claimText(m))
  })

  test('evidence counts sessions, not memories; the unknown ones are one together', () => {
    const sid = '0199a213-81c0-7800-8aa1-bbab2a035a53'
    expect(evidenceOf([item('a1', { session: sid }), item('a2', { session: sid })])).toBe(1)
    // The capture cites the session's memory, an agent's write carries the session id: one session.
    expect(evidenceOf([item('a1', { session: sid }), item('a2', { sources: ['session:session-codex-035a53', 'src/a.ts'] })])).toBe(1)
    expect(evidenceOf([item('a1', { sources: ['session:session-codex-035a53', 'session:session-codex-035a54'] })])).toBe(2)
    expect(evidenceOf([a, b, c])).toBe(1)
    expect(evidenceOf([a, b, item('a1', { session: sid })])).toBe(2)
  })

  test('a forgotten memory leaves no trace; fewer than two links are nothing', () => {
    const o = observation(member(a), member(b), member(c))
    const left = withoutMember(o, b.id, AT)
    expect(left).toMatchObject({ version: 2, members: [{ id: 'knowledge-a' }, { id: 'knowledge-c' }] })
    expect(JSON.stringify(left)).not.toContain('knowledge-b')
    expect(withoutMember(o, 'knowledge-z', AT)).toBe(o)
    expect(withoutMember(observation(member(a), member(b)), a.id, AT)).toBeUndefined()
  })

  test('undoing a run unlinks only what that run linked, once, and the pairs stay apart', () => {
    const o = observation(member(a), member(b), member(c, 'r2'))
    const back = withoutRun(o, 'r2', AT)
    expect(observationView(back, ids([a, b, c]), NOW, hash)?.members.map(i => i.id)).toEqual(['knowledge-a', 'knowledge-b'])
    expect(withoutRun(back, 'r2', AT)).toBe(back)
    expect(withoutRun(o, 'r9', AT)).toBe(o)
    expect([keptApart([back], a.id, c.id), keptApart([back], c.id, b.id), keptApart([back], a.id, b.id), keptApart([], a.id, c.id)]).toEqual([true, true, false, false])
    expect(observationView(withoutRun(o, 'r1', AT), ids([a, b, c]), NOW, hash)).toBeUndefined()
  })
})

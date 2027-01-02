import { isLive, isMemId, MEM_SCHEMA, type MemItem, type MemLayer } from './brain'
import type { Claim } from './same-claim'
import { memOneLine, memShortSid } from './text'

/**
 * An observation links the memories of one bucket that say the same thing. It copies no text: it holds their ids, the
 * state their claim was in, and the run that linked them. So a memory that is deleted or rewritten falls out of it by
 * itself, and the memories stay exactly as they were written. It is no `MemItem`: no list, duplicate check or session
 * start sees one, and an older Buracle Stack skips the row.
 */
export const OBSERVATION_TYPE = 'observation'
export const OBSERVATION_MEMBERS_MAX = 20

export interface ObservationMember {
  id: string
  /** The version the memory had when it was linked. */
  version: number
  /** The hash of its claim then ({@link claimText}); a memory that says something else now is no member. */
  hash: string
  /** The run that linked it. */
  run: string
  at: string
  /** The run was undone: the memory is not linked, and it is not linked to the others again by itself. */
  off?: true
}

export interface Observation {
  id: string
  layer: MemLayer
  created: string
  updated: string
  version: number
  members: ObservationMember[]
}

/** The id says nothing about the memories it links. */
export function observationId(run: string, n: number): string {
  return `observation-${run}-${n}`
}

/** The lines a capture adds below a memory when another session learned it again: `- 2027-01-02 (from session-…): …`. */
const EVIDENCE_RE = /(?:^|\n\n)Evidence:(?:\n- \d{4}-\d\d-\d\d \(from [^)\n]*\): [^\n]*)+\s*$/

/** What a memory claims. Evidence for the claim is not part of it, so more of it takes no memory out of its observation. */
export function claimText(i: Pick<MemItem, 'kind' | 'title' | 'summary' | 'body'>): string {
  return [i.kind, i.title, i.summary, i.body.replace(EVIDENCE_RE, '')].join('\n')
}

/** A body up to this length is the claim itself; a longer one explains it, with numbers and names of its own. */
const SHORT_BODY = 160

/** The short form of a memory that two claims are told apart by: its title, and its summary or, without one, a short body. */
export function claimOf(i: Pick<MemItem, 'title' | 'summary' | 'body'>): Claim {
  const body = i.summary === '' ? memOneLine(i.body.replace(EVIDENCE_RE, '')) : ''
  return { title: i.title, summary: i.summary !== '' ? i.summary : body.length <= SHORT_BODY ? body : '' }
}

const text = (v: unknown): v is string => typeof v === 'string' && v !== ''
const count = (v: unknown): number => typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 1

/** An observation of a stored row (plain id), or undefined when the row is none. */
export function observationOf(raw: unknown, layer: MemLayer): Observation | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const meta = r['metadata']
  if (!text(r['id']) || meta === null || typeof meta !== 'object') return undefined
  const m = meta as Record<string, unknown>
  if (m['buracle'] !== MEM_SCHEMA || m['type'] !== OBSERVATION_TYPE) return undefined
  const members: ObservationMember[] = []
  for (const x of Array.isArray(m['members']) ? m['members'] as unknown[] : []) {
    if (x === null || typeof x !== 'object') continue
    const e = x as Record<string, unknown>
    if (!isMemId(e['id']) || !text(e['hash']) || !text(e['run']) || members.some(o => o.id === e['id'])) continue
    members.push({ id: e['id'], version: count(e['version']), hash: e['hash'], run: e['run'], at: text(e['at']) ? e['at'] : '', ...(e['off'] === true ? { off: true as const } : {}) })
  }
  return {
    id: r['id'], layer, created: text(m['created']) ? m['created'] : '', updated: text(m['updated']) ? m['updated'] : '', version: count(m['version']),
    members: members.slice(0, OBSERVATION_MEMBERS_MAX),
  }
}

/** The memory_save arguments of an observation. Its text is one fixed word, so no search finds the row itself. */
export function observationSave(o: Observation): Record<string, unknown> {
  return {
    memory_id: o.id, content: 'zzobservationlink', importance: 0.2,
    metadata: { buracle: MEM_SCHEMA, type: OBSERVATION_TYPE, layer: o.layer, created: o.created, updated: o.updated, version: o.version, members: o.members.slice(0, OBSERVATION_MEMBERS_MAX) },
  }
}

const edited = (o: Observation, members: ObservationMember[], at: string): Observation => ({ ...o, members, version: o.version + 1, updated: at })

/**
 * The observation without a memory, as if it had never been in it. The same object when it is not in it, undefined when
 * too little is left to link or to keep apart.
 */
export function withoutMember(o: Observation, id: string, at: string): Observation | undefined {
  const left = o.members.filter(m => m.id !== id)
  if (left.length === o.members.length) return o
  return left.length < 2 ? undefined : edited(o, left, at)
}

/** The observation without what one run linked. The same object when that run has nothing linked in it (any more). */
export function withoutRun(o: Observation, run: string, at: string): Observation {
  if (!o.members.some(m => m.run === run && m.off !== true)) return o
  return edited(o, o.members.map(m => m.run === run ? { ...m, off: true as const } : m), at)
}

/**
 * The observation without a memory that another one takes over. What an undone run keeps apart stays apart; without such
 * a memory nothing of it is left to remember.
 */
export function releasedFrom(o: Observation, id: string, at: string): Observation | undefined {
  if (!o.members.some(m => m.off === true)) return withoutMember(o, id, at)
  return edited(o, o.members.map(m => m.id === id ? { ...m, off: true as const } : m), at)
}

/** Two memories the user took apart by undoing a run. */
export function keptApart(all: readonly Observation[], a: string, b: string): boolean {
  return all.some(o => {
    const ma = o.members.find(m => m.id === a)
    const mb = o.members.find(m => m.id === b)
    return ma !== undefined && mb !== undefined && (ma.off === true || mb.off === true)
  })
}

export interface ObservationView {
  observation: Observation
  /** The memories that still say what they said when they were linked, the one that stands for them first. */
  members: MemItem[]
  /** In how many sessions the claim was learned; memories of an unknown session count as one together. */
  evidence: number
}

export function evidenceOf(items: readonly Pick<MemItem, 'session' | 'sources'>[]): number {
  const sessions = new Set<string>()
  for (const i of items) {
    const cited = i.sources.filter(s => s.startsWith('session:')).map(s => s.slice('session:'.length))
    // The id of a session and the id of its memory name one session, so both are brought to the short form they share.
    const own = cited.length === 0 && i.session !== undefined ? [memShortSid(i.session)] : []
    for (const s of [...cited, ...own]) sessions.add(s.slice(s.lastIndexOf('-') + 1))
    if (cited.length === 0 && own.length === 0) sessions.add('')
  }
  return sessions.size
}

function standsFirst(a: MemItem, b: MemItem): number {
  const rank = (i: MemItem): number => (i.origin === 'explicit' ? 8 : 0) + (i.pinned === true ? 4 : 0) + (i.review === 'ok' ? 2 : 0)
  return rank(b) - rank(a) || b.importance - a.importance || b.updated.localeCompare(a.updated) || (a.id < b.id ? -1 : 1)
}

/** A memory an observation shows: it lives and nobody spoke against it. */
export function standsNow(i: MemItem, nowMs: number): boolean {
  return isLive(i, nowMs) && i.contradictedAt === undefined
}

/** What an observation links now, or undefined when fewer than two of its memories still stand. */
export function observationView(o: Observation, byId: ReadonlyMap<string, MemItem>, nowMs: number, hash: (text: string) => string): ObservationView | undefined {
  const members = o.members.flatMap(m => {
    const i = m.off === true ? undefined : byId.get(m.id)
    return i !== undefined && standsNow(i, nowMs) && hash(claimText(i)) === m.hash ? [i] : []
  }).sort(standsFirst)
  return members.length < 2 ? undefined : { observation: o, members, evidence: evidenceOf(members) }
}

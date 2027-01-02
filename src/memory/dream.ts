import { randomBytes } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Harness } from '../core/events'
import type { MemItem } from '../core/memory/brain'
import { DREAM_BUDGET } from '../core/memory/budgets'
import { checkDream, dreamable, dreamPrompt, dreamSets, pairKey, type DreamGroup, type DreamPrompt } from '../core/memory/dream'
import { evidenceOf, keptApart, observationId, OBSERVATION_MEMBERS_MAX, releasedFrom, standsNow, withoutMember, withoutRun, type Observation } from '../core/memory/observation'
import { redact } from '../core/memory/redact'
import { atomicWriteSync, readJsonSafeSync } from '../engine/fsx'
import { log } from '../engine/log'
import { pendingSessions } from './capture'
import { CortexError, withCortexDeadline } from './cortex'
import { NO_DISTILL_ENV, withModelSlot } from './distill'
import { loadEmbedder } from './embed'
import { dreamStateFile, locksDir } from './layout'
import { lockHeld } from './lock'
import { chooseForMemory, choiceHoldsRunner, choiceRunner, choiceSkip, choiceWhy, memoryPolicy } from './model'
import { claimHash, hash16, viewsOf } from './observations'
import { slugExclusion } from './project'
import type { ModelRunner } from './runner'
import { captureOff } from './spool'
import { brainLockWaitMs, bucketCounts, deleteRow, getStored, listAll, listObservations, personRef, projectRef, refKey, saveObservation, withBrainLock, type BrainRef } from './store'

export type DreamSkip =
  | 'excluded' | 'disabled' | 'busy' | 'nothing-to-link' | 'rate-limit' | 'runner-unavailable' | 'no-harness' | 'runner-failed' | 'invalid-reply' | 'store-failed'

export interface DreamLink { observation?: string, memories: Array<{ id: string, title: string }>, evidence: number, grown: boolean }

export interface DreamResult {
  brain: string
  run: string
  dryRun: boolean
  /** True when the model answered and the answer was worked through. */
  ran: boolean
  /** Memories the model was shown. */
  asked: number
  links: DreamLink[]
  dropped: string[]
  /** A model was asked. */
  called?: boolean
  skipped?: DreamSkip
  detail?: string
  ranBy?: Harness
  model?: string
}

export interface DreamOptions {
  dryRun?: boolean
  nowMs?: number
  runner?: ModelRunner
  /** How long to wait for another model call of this machine; 0 tries once. */
  waitMs?: number
  /** Reads the similarity model; the installed one by default. */
  embedder?: typeof loadEmbedder
}

interface BrainState {
  asked: string[]
  /** Malformed answers in a row. */
  bad?: number
  /** When it last had its turn. */
  at?: number
}

/** The last run that got as far as a question, or what kept the last automatic one from it. */
export interface LastDream { at: number, brain: string, run?: string, links?: number, asked?: number, ranBy?: Harness, model?: string, skipped?: string, detail?: string }

interface DreamState { v: 1, brains: Record<string, BrainState>, /** When a run last called a model. */ calledAt?: number, last?: LastDream }
const ASKED_MAX = 20_000
const BAD_REPLIES_MAX = 3

export function readDreamState(): DreamState {
  const r = readJsonSafeSync<unknown>(dreamStateFile())
  if (!r.ok || !isRecord(r.value) || r.value['v'] !== 1) return { v: 1, brains: {} }
  // A damaged part counts as not there; the next run writes it again.
  const { brains, calledAt, last } = r.value
  const state: DreamState = { v: 1, brains: {} }
  for (const [key, b] of isRecord(brains) ? Object.entries(brains) : []) {
    if (!isRecord(b)) continue
    state.brains[key] = { asked: Array.isArray(b['asked']) ? b['asked'].filter(x => typeof x === 'string') : [], ...(isNumber(b['bad']) ? { bad: b['bad'] } : {}), ...(isNumber(b['at']) ? { at: b['at'] } : {}) }
  }
  if (isNumber(calledAt)) state.calledAt = calledAt
  if (isRecord(last) && isNumber(last['at']) && isText(last['brain'])) {
    const texts = Object.fromEntries((['run', 'ranBy', 'model', 'skipped', 'detail'] as const).filter(k => isText(last[k])).map(k => [k, last[k]]))
    const counts = Object.fromEntries((['links', 'asked'] as const).filter(k => isNumber(last[k])).map(k => [k, last[k]]))
    state.last = { at: last['at'], brain: last['brain'], ...texts, ...counts }
  }
  return state
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isText = (v: unknown): v is string => typeof v === 'string'
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Only the holder of the model slot writes the state. */
function writeBrainState(key: string, change: (s: BrainState) => BrainState): void {
  writeState(all => {
    const cur = all.brains[key]
    return { ...all, brains: { ...all.brains, [key]: change({ ...cur, asked: cur?.asked ?? [] }) } }
  })
}

function writeState(change: (s: DreamState) => DreamState): void {
  try {
    const all = change(readDreamState())
    atomicWriteSync(dreamStateFile(), JSON.stringify(all) + '\n', { mode: 0o600 })
  } catch (e) {
    log('warn', 'memory: the dream state was not written', { error: e })
  }
}

/** The pairs of the shown sets, except those of groups that wait for a later run. */
function judgedPairs(prompt: DreamPrompt, cut: readonly DreamGroup[]): string[] {
  const out: string[] = []
  for (const { set } of prompt.shown) {
    for (const [n, a] of set.items.entries()) {
      for (const b of set.items.slice(n + 1)) if (!cut.some(g => g.items.includes(a) && g.items.includes(b))) out.push(pairKey(a, b, hash16))
    }
  }
  return out
}

export function newRunId(nowMs: number): string {
  return `${new Date(nowMs).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${randomBytes(2).toString('hex')}`
}

const started = (ref: BrainRef, now: number, dryRun: boolean): DreamResult => ({ brain: refKey(ref), run: newRunId(now), dryRun, ran: false, asked: 0, links: [], dropped: [] })

const excludedWhy = async (ref: BrainRef): Promise<string | undefined> => ref.slug === undefined ? undefined : slugExclusion(ref.slug)

/**
 * One dream over one brain: finds memories that may say the same, asks the model once, checks its answer and links what
 * holds as observations. The memories themselves are only read. Whatever stops it half-way, every link it wrote carries
 * the run id, so {@link undoDream} takes the run back.
 */
export async function dream(ref: BrainRef, opts: DreamOptions = {}): Promise<DreamResult> {
  const now = opts.nowMs ?? Date.now()
  const res = started(ref, now, opts.dryRun === true)
  const excluded = await excludedWhy(ref)
  if (excluded !== undefined) return { ...res, skipped: 'excluded', detail: `project ${ref.slug ?? ''} is ${excluded}` }
  if (opts.runner === undefined && process.env[NO_DISTILL_ENV] === '1') return { ...res, skipped: 'disabled', detail: `${NO_DISTILL_ENV}=1` }
  const slot = await withModelSlot(async () => remember(await dreamNow(ref, res, now, opts, Date.now() + DREAM_BUDGET.totalMs), now), opts.waitMs ?? 0)
  return slot.ran ? slot.value : { ...res, skipped: 'busy', detail: 'another model call of the memory is running on this machine' }
}

/** What `mem status` tells about the last run. */
function remember(r: DreamResult, now: number): DreamResult {
  if (r.dryRun || r.skipped === 'nothing-to-link') return r
  writeState(s => ({ ...s, last: { at: now, brain: r.brain, run: r.run, links: r.links.length, asked: r.asked, ...(r.ranBy !== undefined ? { ranBy: r.ranBy } : {}), ...(r.model !== undefined ? { model: r.model } : {}), ...(r.skipped !== undefined ? { skipped: r.skipped } : {}), ...(r.detail !== undefined ? { detail: r.detail.slice(0, 300) } : {}) } }))
  return r
}

/** True when `at` is less than `span` ago. A time in the future (the clock was set back) holds nothing up. */
const within = (at: number | undefined, span: number, now: number): boolean => at !== undefined && now >= at && now - at < span

export type AutoDream = { state: 'off' | 'waiting' | 'busy' | 'not-due' | 'nothing-to-link', why?: string } | { state: 'dreamed', result: DreamResult }

/** Another session is being captured on this machine, or one waits for it: those come first. */
function capturesFirst(now: number): boolean {
  let names: string[] = []
  try { names = readdirSync(locksDir()) } catch {  }
  return names.some(n => n.startsWith('finalize-') && n.endsWith('.lock') && lockHeld(join(locksDir(), n), 5 * 60_000, now)) || pendingSessions(now, { max: 1 }).length > 0
}

/**
 * The dream a detached session end runs once its own work is done. It waits for nobody: with the model slot taken, a
 * session owed, or the last run too recent, it leaves it to a later session end. The brain of the session's project comes
 * first, then the person's.
 */
export async function dreamAfterSession(slug: string | undefined, opts: Pick<DreamOptions, 'nowMs' | 'runner' | 'embedder'> = {}): Promise<AutoDream> {
  const now = opts.nowMs ?? Date.now()
  if (captureOff() || process.env['BURACLE_NO_AUTOSTART'] === '1') return { state: 'off', why: 'the background work is off' }
  if (opts.runner === undefined && process.env[NO_DISTILL_ENV] === '1') return { state: 'off', why: `${NO_DISTILL_ENV}=1` }
  if (!dreamOn()) return { state: 'off', why: 'memory.dream is false' }
  const slot = await withModelSlot(async (): Promise<AutoDream> => {
    if (capturesFirst(now)) return { state: 'waiting' }
    const state = readDreamState()
    if (within(state.calledAt, DREAM_BUDGET.machineEveryMs, now)) return { state: 'not-due' }
    const due = [...slug !== undefined ? [projectRef(slug)] : [], personRef()].filter(r => !within(state.brains[refKey(r)]?.at, DREAM_BUDGET.brainEveryMs, now))
    if (due.length === 0) return { state: 'not-due' }
    // Both brains share the time of one run.
    const deadline = Date.now() + DREAM_BUDGET.totalMs
    for (const ref of due) {
      const res = started(ref, now, false)
      if (await excludedWhy(ref) !== undefined) continue
      const r = remember(await dreamNow(ref, res, now, opts, deadline), now)
      // No model was called, so the day's turn is not spent: the brain is looked at again in an hour, and one with nothing to ask leaves the turn to the next.
      if (!r.called) writeBrainState(refKey(ref), s => ({ ...s, at: now - DREAM_BUDGET.brainEveryMs + DREAM_BUDGET.machineEveryMs }))
      if (r.skipped === 'nothing-to-link') continue
      return { state: 'dreamed', result: r }
    }
    return { state: 'nothing-to-link' }
  }, 0)
  return slot.ran ? slot.value : { state: 'busy' }
}

export function dreamOn(): boolean {
  const p = memoryPolicy()
  return p.dream && p.broken === undefined
}

/** One run with its deadline: no call to the store outlives it, so a slow brain never holds the model slot longer. */
async function dreamNow(ref: BrainRef, res: DreamResult, now: number, opts: DreamOptions, deadline: number): Promise<DreamResult> {
  try { return await withCortexDeadline(deadline, () => dreamUntil(deadline, ref, res, now, opts)) } catch (e) {
    if (!(e instanceof CortexError) || (e.code !== 'timeout' && e.code !== 'busy')) throw e
    return { ...res, skipped: 'store-failed', detail: e.message }
  }
}

async function dreamUntil(deadline: number, ref: BrainRef, res: DreamResult, now: number, opts: DreamOptions): Promise<DreamResult> {
  // The model has to be done before that: writing what it found needs time of its own.
  const answerBy = deadline - DREAM_BUDGET.writeMs
  const key = refKey(ref)
  if (!res.dryRun) await tidy(ref, Math.min(deadline, Date.now() + DREAM_BUDGET.writeMs))
  const items = await listAll(ref)
  const observations = await listObservations(ref)
  const state = readDreamState().brains[key]
  const asked = new Set(state?.asked)
  const embed = (opts.embedder ?? loadEmbedder)()
  const sets = dreamSets({ items, observations, views: viewsOf(observations, items, now), nowMs: now, asked: (a, b) => asked.has(pairKey(a, b, hash16)), ...(embed !== undefined ? { embed } : {}) })
  const prompt = dreamPrompt(sets, text => redact(text).text)
  if (prompt.shown.length === 0) return { ...res, skipped: 'nothing-to-link' }
  res.asked = prompt.shown.reduce((n, s) => n + s.refs.size, 0)

  const choice = chooseForMemory({ nowMs: now, checkCli: opts.runner === undefined })
  const pick = choice.picks[0]
  if (pick === undefined && (opts.runner === undefined || choiceHoldsRunner(choice))) return { ...res, skipped: choiceSkip(choice), detail: choiceWhy(choice) }
  // Written before the call: whatever becomes of it, no other run calls a model for a while, and this brain had its turn for the day.
  if (!res.dryRun) {
    writeState(s => ({ ...s, calledAt: now }))
    writeBrainState(key, s => ({ ...s, at: now }))
  }
  res.called = true
  const runner = opts.runner ?? choiceRunner(choice)
  const out = await runner(prompt.text, { ...(pick?.model !== undefined ? { model: pick.model } : {}), maxOutputTokens: DREAM_BUDGET.maxOutputTokens, timeoutMs: Math.max(1, answerBy - Date.now()), deadlineMs: answerBy })
  const by = 'current' in runner ? (runner as { current?: { harness: Harness, model?: string } }).current : pick
  if (by !== undefined) { res.ranBy = by.harness; if (by.model !== undefined) res.model = by.model }
  // No model was reached: no CLI is installed or signed in, or the preparation left no time for one.
  if (out.unavailable === true || out.asked === false) {
    res.called = false
    if (!res.dryRun) writeBrainState(key, ({ at: _at, ...s }) => ({ ...s, ...(state?.at !== undefined ? { at: state.at } : {}) }))
  }
  if (!out.ok) return { ...res, skipped: out.unavailable === true ? 'runner-unavailable' : 'runner-failed', ...(out.error !== undefined ? { detail: out.error } : {}) }

  const answer = checkDream(out.text.slice(0, DREAM_BUDGET.maxOutputTokens * 6), prompt)
  if (!answer.ok) {
    if (!res.dryRun) {
      // The same sets would come back every time; after a few bad answers they make room for others.
      writeBrainState(key, s => (s.bad ?? 0) + 1 >= BAD_REPLIES_MAX ? { at: now, asked: [...s.asked, ...judgedPairs(prompt, [])].slice(-ASKED_MAX) } : { ...s, bad: (s.bad ?? 0) + 1 })
    }
    return { ...res, skipped: 'invalid-reply', detail: answer.why }
  }
  res.dropped = [...answer.dropped]
  res.ran = true
  const later = [...answer.cut]
  for (const [n, group] of answer.groups.entries()) {
    const shown = { memories: group.items.map(i => ({ id: i.id, title: i.title })), grown: group.set.grows !== undefined }
    if (res.dryRun) { res.links.push({ ...shown, evidence: evidenceOf([...group.items, ...group.set.grows?.members.filter(m => !group.items.some(i => i.id === m.id)) ?? []]) }); continue }
    if (Date.now() >= deadline) { later.push(group); res.dropped.push(`group ${n + 1}: ${TIME_UP}`); continue }
    try {
      const r = await linkGroup(ref, group, observationId(res.run, n + 1), res.run, now, deadline)
      if (typeof r === 'string') { later.push(group); res.dropped.push(`group ${n + 1}: ${r}`) }
      else res.links.push({ ...shown, ...r })
    } catch (e) {
      log('warn', 'memory: a dream could not write an observation', { brain: key, error: e })
      later.push(...answer.groups.slice(n))
      res.skipped = 'store-failed'
      res.detail = e instanceof Error ? e.message : String(e)
      break
    }
  }
  if (!res.dryRun) writeBrainState(key, s => ({ at: now, asked: [...new Set([...s.asked, ...judgedPairs(prompt, later)])].slice(-ASKED_MAX) }))
  return res
}

/** Writes one group, or says why not. What the model saw is read again under the brain's lock: anything that changed since drops the group. */
async function linkGroup(ref: BrainRef, group: DreamGroup, id: string, run: string, now: number, deadline: number): Promise<{ observation: string, evidence: number } | string> {
  return withBrainLock(ref, async () => {
    const excluded = await excludedWhy(ref)
    if (excluded !== undefined) return `the project is ${excluded}`
    const observations = await listObservations(ref)
    const grows = group.set.grows?.observation
    const target = grows !== undefined ? observations.find(o => o.id === grows.id) : undefined
    if (grows !== undefined && target?.version !== grows.version) return 'its observation changed meanwhile'
    const linked = new Set((target?.members ?? []).filter(m => m.off !== true).map(m => m.id))
    const fresh: MemItem[] = []
    for (const item of [...group.items, ...group.set.grows?.members.filter(m => !group.items.some(i => i.id === m.id)) ?? []]) {
      const cur = (await getStored(ref, item.id))?.item
      if (cur === undefined || claimHash(cur) !== claimHash(item) || !(linked.has(cur.id) ? standsNow(cur, now) : dreamable(cur, now))) return `${item.id} changed meanwhile`
      fresh.push(cur)
    }
    const added = fresh.filter(i => !linked.has(i.id))
    const holding = observations.filter(o => o.id !== target?.id && o.members.some(m => m.off !== true && added.some(i => i.id === m.id)))
    if (viewsOf(holding, await listAll(ref), now).some(v => v.members.some(m => added.some(i => i.id === m.id)))) return 'one of them was linked meanwhile'
    if (fresh.some((a, n) => fresh.slice(n + 1).some(b => keptApart(observations, a.id, b.id)))) return 'an undone run keeps them apart'
    const at = new Date(now).toISOString()
    const members = [...target?.members ?? [], ...added.map(i => ({ id: i.id, version: i.version, hash: claimHash(i), run, at }))]
    if (members.length > OBSERVATION_MEMBERS_MAX) return `it would link more than ${OBSERVATION_MEMBERS_MAX}`
    if (Date.now() >= deadline) return TIME_UP
    // An observation that links nothing any more (its other memories were retired) lets go of a memory first: a memory is in one at most.
    for (const o of holding) {
      const left = added.reduce<Observation | undefined>((x, i) => x !== undefined && x.members.some(m => m.id === i.id && m.off !== true) ? releasedFrom(x, i.id, at) : x, o)
      if (left === undefined) await deleteRow(ref, o.id)
      else await saveObservation(ref, left)
    }
    const next: Observation = target !== undefined ? { ...target, members, version: target.version + 1, updated: at } : { id, layer: ref.layer, created: at, updated: at, version: 1, members }
    await saveObservation(ref, next)
    return { observation: next.id, evidence: evidenceOf(fresh) }
  }, lockWait(deadline))
}

const TIME_UP = 'the time of the run is up'

/** A run holds the model slot, so it waits for a busy brain no longer than it may run. */
const lockWait = (deadline: number): { timeoutMs: number } => ({ timeoutMs: Math.max(0, Math.min(brainLockWaitMs(), deadline - Date.now())) })

/**
 * Takes memories out of the observations that are gone (they ran out, or an older version deleted them) or say something
 * else now. What it has no time for, or a busy brain, is left to the next run: readers leave such memories out anyway.
 */
async function tidy(ref: BrainRef, until: number): Promise<void> {
  if ((await listObservations(ref)).length === 0) return
  try { await withCortexDeadline(until, () => tidyNow(ref, until)) } catch (e) {
    if (!(e instanceof CortexError && (e.code === 'busy' || e.code === 'timeout'))) throw e
  }
}

async function tidyNow(ref: BrainRef, until: number): Promise<void> {
  await withBrainLock(ref, async () => {
    const byId = new Map((await listAll(ref)).map(i => [i.id, i]))
    const at = new Date().toISOString()
    for (const o of await listObservations(ref)) {
      if (Date.now() >= until) return
      let next: Observation | undefined = o
      for (const m of o.members) {
        const i = byId.get(m.id)
        if (next !== undefined && (i === undefined || (m.off !== true && claimHash(i) !== m.hash))) next = withoutMember(next, m.id, at)
      }
      if (next === undefined) await deleteRow(ref, o.id)
      else if (next !== o) await saveObservation(ref, next)
    }
  }, lockWait(until))
}

export interface DreamRun { run: string, at: string, brains: string[], memories: number, undone: boolean }

async function observationBrains(): Promise<BrainRef[]> {
  return [personRef(), ...[...(await bucketCounts()).projects.keys()].sort().map(projectRef)]
}

/** The runs whose links are still stored, newest first. They are read from the links themselves, so a run that died is there too. */
export async function dreamRuns(): Promise<DreamRun[]> {
  const out = new Map<string, DreamRun>()
  for (const ref of await observationBrains()) {
    for (const o of await listObservations(ref)) {
      for (const m of o.members) {
        const r = out.get(m.run) ?? { run: m.run, at: m.at, brains: [], memories: 0, undone: true }
        if (!r.brains.includes(refKey(ref))) r.brains.push(refKey(ref))
        r.memories++
        if (m.off !== true) r.undone = false
        out.set(m.run, r)
      }
    }
  }
  return [...out.values()].sort((a, b) => b.at.localeCompare(a.at) || (a.run < b.run ? 1 : -1))
}

/** Takes back what one run linked, and nothing else. Running it again changes nothing. */
export async function undoDream(run: string, nowMs: number = Date.now()): Promise<{ run: string, observations: number, memories: number }> {
  let observations = 0
  let memories = 0
  for (const ref of await observationBrains()) {
    if (!(await listObservations(ref)).some(o => o.members.some(m => m.run === run && m.off !== true))) continue
    await withBrainLock(ref, async () => {
      for (const o of await listObservations(ref)) {
        const next = withoutRun(o, run, new Date(nowMs).toISOString())
        if (next === o) continue
        await saveObservation(ref, next)
        observations++
        memories += o.members.filter(m => m.run === run && m.off !== true).length
      }
    })
  }
  return { run, observations, memories }
}

import type { MemItem } from '../core/memory/brain'
import { claimText, observationView, type Observation, type ObservationView } from '../core/memory/observation'
import { sha256 } from '../engine/fsx'
import { listAll, listObservations, type BrainRef } from './store'

export const hash16 = (text: string): string => sha256(text).slice(0, 16)
export const claimHash = (i: MemItem): string => hash16(claimText(i))

/** What the observations of a brain link now. */
export function viewsOf(observations: readonly Observation[], items: readonly MemItem[], nowMs: number): ObservationView[] {
  if (observations.length === 0) return []
  const byId = new Map(items.map(i => [i.id, i]))
  return observations.map(o => observationView(o, byId, nowMs, hash16)).filter(v => v !== undefined)
}

export async function linkedIn(ref: BrainRef, nowMs: number): Promise<ObservationView[]> {
  const observations = await listObservations(ref)
  return observations.length === 0 ? [] : viewsOf(observations, await listAll(ref), nowMs)
}

/** What a row says about the other memories it stands for. */
export interface Linked { observation: string, memories: number, evidence: number }

/**
 * Memories that say the same become one row, at the place of the first of them: the one that stands for the group, also
 * when only another one of it was found.
 */
export function foldLinked(rows: readonly MemItem[], views: ReadonlyArray<{ layer: MemItem['layer'], view: ObservationView }>): Array<MemItem & { linked?: Linked }> {
  const viewOf = new Map<string, ObservationView>()
  for (const { layer, view } of views) for (const m of view.members) viewOf.set(`${layer}:${m.id}`, view)
  const seen = new Set<ObservationView>()
  return rows.flatMap(i => {
    const view = viewOf.get(`${i.layer}:${i.id}`)
    if (view === undefined) return [i]
    if (seen.has(view)) return []
    seen.add(view)
    return [{ ...view.members[0] as MemItem, linked: { observation: view.observation.id, memories: view.members.length, evidence: view.evidence } }]
  })
}

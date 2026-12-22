import type { SessionEndDecision, SessionEndInput } from '../../../core/events'
import { noteUserWait } from '../../../workflow/run-clock'
import { captureOff, type PipelineDeps } from './types'

export interface SessionEndPorts {
  /** What the harness does when the memory layer has no finalizer to start. */
  noFinalizer?(sid: string): void | Promise<void>
}

/** sessionEnd: stop the run's clock until the user comes back (H25), close the memory UI's session record and start the detached memory finalizer (H14). */
export async function sessionEnd(input: SessionEndInput, d: PipelineDeps & SessionEndPorts): Promise<SessionEndDecision> {
  const { harness: H, sessionId: sid } = input
  await d.step('H25 run clock', undefined, () => { noteUserWait(H, sid, 'question', input.now) })
  await d.step('H14 memory UI', undefined, () => d.ui.ended(H, sid))
  if (captureOff(d)) return { finalized: false }
  return d.step('H14 finalizer', { finalized: false }, async () => {
    const spawn = await d.memory('spawnFinalizer')
    if (spawn === undefined) { await d.noFinalizer?.(sid); return { finalized: false } }
    await spawn(H, sid)
    return { finalized: true }
  })
}

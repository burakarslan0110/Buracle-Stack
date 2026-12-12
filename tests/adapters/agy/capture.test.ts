import { describe, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { handleAgyHook, lastModelAnswer } from '../../../src/adapters/agy/hook'
import type { DistillRunner } from '../../../src/memory/distill'
import { finalize } from '../../../src/memory/finalize'
import { readSessionRecord } from '../../../src/memory/session-open'
import { listAll, projectRef } from '../../../src/memory/store'
import { withEnv } from '../../helpers/sandbox'
import { withBrain } from '../../memory/helpers'
import { ctx, payload, SID } from './helpers'

const hook = (event: string, stdin: string) => handleAgyHook(event, stdin, ctx())

/** One transcript step as AGY writes it (`<brain>/<conversation>/.system_generated/logs/transcript.jsonl`). */
const step = (i: number, source: string, type: string, content: string) => JSON.stringify({ step_index: i, source, type, status: 'DONE', content })

/**
 * An AGY session from its own hook payloads: the session start, a user turn (PreInvocation carries the user's message),
 * and the turn end (Stop, which carries no assistant text). The session end is the finalizer the turn end arms.
 */
async function agySession(repo: string, transcript?: string): Promise<void> {
  await hook('SessionStart', payload('SessionStart', { modelName: 'gemini-4-carbon-low' }, repo))
  await hook('PreInvocation', payload('PreInvocation', { lastUserInput: 'From now on run the migration before the deploy; the deploy failed twice.', invocationNum: 1 }, repo))
  await hook('Stop', payload('Stop', { terminationReason: 'NO_TOOL_CALL', fullyIdle: true, ...(transcript !== undefined ? { transcriptPath: transcript } : {}) }, repo))
}

describe('AGY: a session is distilled from its own hook payloads', () => {
  test('with no assistant text anywhere, the prompts and turns are the material: the session memory is written and the model is asked', async () => {
    await withBrain(async ({ repo }) => {
      await withEnv({ BURACLE_NO_AUTOSTART: '1' }, () => agySession(repo, join(repo, 'no-such-transcript.jsonl')))
      const prompts: string[] = []
      const runner: DistillRunner = async p => { prompts.push(p); return { ok: true, text: JSON.stringify({ summary: 'Ran the migration before the deploy.', candidates: [] }) } }
      const r = await finalize('agy', SID, { pending: false, runner })
      expect(r.empty).toBeUndefined()
      expect(r.capture?.distill).toMatchObject({ ran: true })
      expect(prompts).toHaveLength(1)
      expect(prompts[0]).toContain('From now on run the migration before the deploy')
      expect((await listAll(projectRef('demo'))).some(i => i.kind === 'session')).toBe(true)
      expect(readSessionRecord('agy', SID)?.capture?.state).toBe('done')
    })
  })

  test('the model\'s last answer comes from the transcript the Stop payload names', async () => {
    await withBrain(async ({ repo, root }) => {
      const transcript = join(root, 'transcript.jsonl')
      writeFileSync(transcript, [
        step(0, 'USER_EXPLICIT', 'USER_INPUT', 'Fix the deploy.'),
        step(1, 'MODEL', 'PLANNER_RESPONSE', 'An early plan.'),
        step(2, 'MODEL', 'TOOL_CALL', 'not an answer'),
        step(3, 'MODEL', 'PLANNER_RESPONSE', 'The release script now runs the migration before the deploy.'),
        '',
      ].join('\n'))
      expect(lastModelAnswer(transcript)).toBe('The release script now runs the migration before the deploy.')
      expect(lastModelAnswer(join(root, 'missing.jsonl'))).toBeUndefined()
      await withEnv({ BURACLE_NO_AUTOSTART: '1' }, () => agySession(repo, transcript))
      const prompts: string[] = []
      const runner: DistillRunner = async p => { prompts.push(p); return { ok: true, text: JSON.stringify({ summary: 's', candidates: [] }) } }
      await finalize('agy', SID, { pending: false, runner })
      expect(prompts[0]).toContain('Final assistant message:\nThe release script now runs the migration before the deploy.')
    })
  })
})

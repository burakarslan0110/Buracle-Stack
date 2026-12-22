import { describe, expect, test } from 'bun:test'
import { HARNESSES, type Harness, type StopInput } from '../../../../src/core/events'
import { orchestratedSession } from '../../../../src/core/policy/orchestrator'
import { ledgerPrompt } from '../../../../src/core/policy/usage'
import { stop } from '../../../../src/adapters/shared/pipeline/index'
import { updateLedger } from '../../../../src/workflow/ledger'
import { withSandbox } from '../../../helpers/sandbox'
import { fakeDeps, NOW, SID } from './helpers'

// The prompt router said to load plan-build and the turn ended without it: the turn audit (H23) would block.
function pendingRoute(h: Harness): void {
  updateLedger(h, SID, l => ledgerPrompt(l, { invoked: [], load: ['plan-build'], candidates: [], categories: [] }, NOW))
}

async function stopOn(h: Harness, env: Record<string, string | undefined>, over: Partial<StopInput> = {}) {
  pendingRoute(h)
  const d = { ...fakeDeps({ env }), harness: h, readOnly: () => false }
  return stop({ harness: h, sessionId: SID, cwd: '/work/app', now: NOW, ...over }, d)
}

const MARKERS = ['ORCA_PANE_KEY', 'ORCA_AGENT_PANE', 'HERDR_PANE_ID', 'T3CODE_THREAD_ID'] as const

describe('stop: no forced round under an orchestrator or a host continuation (H23)', () => {
  for (const h of HARNESSES) {
    test(`${h}: the audit blocks a plain stop (control)`, () => withSandbox(async () => {
      const r = await stopOn(h, {})
      expect(r.decision).toMatchObject({ action: 'block', hook: 'H23' })
      expect(r.blockedBy).toBe('audit')
    }))

    for (const marker of MARKERS) {
      test(`${h}: ${marker} lets the stop through`, () => withSandbox(async () => {
        expect((await stopOn(h, { [marker]: 'pane-1' })).decision).toEqual({ action: 'allow' })
      }))
    }

    test(`${h}: the host's continuation flag (hookActive) lets the stop through`, () => withSandbox(async () => {
      expect((await stopOn(h, {}, { hookActive: true })).decision).toEqual({ action: 'allow' })
    }))
  }

  test('an empty marker is not an orchestrator; each marker names its orchestrator', () => {
    expect(orchestratedSession({})).toBeUndefined()
    expect(orchestratedSession({ ORCA_PANE_KEY: '', HERDR_PANE_ID: '  ' })).toBeUndefined()
    expect(orchestratedSession({ ORCA_PANE_KEY: 'k' })).toBe('orca')
    expect(orchestratedSession({ ORCA_AGENT_PANE: '1' })).toBe('orca')
    expect(orchestratedSession({ HERDR_PANE_ID: 'p' })).toBe('herdr')
    expect(orchestratedSession({ T3CODE_THREAD_ID: 't' })).toBe('t3code')
  })
})

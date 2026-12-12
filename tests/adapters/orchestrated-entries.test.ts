import { describe, expect, test } from 'bun:test'
import { claudeHook, defaultHookDeps } from '../../src/adapters/claude/hook'
import { handleAgyHook } from '../../src/adapters/agy/hook'
import { handleCodexHook } from '../../src/adapters/codex/hook'
import { handleQwenHook } from '../../src/adapters/qwen/hook'
import type { AdapterContext } from '../../src/adapters/registry'
import { hookBundle } from '../../src/cli/hook-data'
import type { CanonicalBundle } from '../../src/core/catalog'
import { defaultConfig } from '../../src/core/config'
import type { Harness } from '../../src/core/events'
import type { SessionState } from '../../src/core/plan/state'
import { loadCanonicalSync } from '../../src/engine/canonical'
import * as paths from '../../src/engine/paths'
import { saveState } from '../../src/workflow/session-store'
import { withEnv, withSandbox } from '../helpers/sandbox'

// The four command-hook harnesses, each through its own hook entry (what `buracle hook <harness> Stop` runs) and with
// its own Stop payload: a session with an unfinished plan is held by the stop guard (H08), and the same session marked
// as a dispatched worker (BURACLE_ORCHESTRATED=worker) ends its turn. The in-process runtimes (OpenCode, Oh My Pi, Pi)
// have the same case in their own extension tests.

const SID = '8f1c1c3e-1111-4222-8333-444455556666'
const CWD = '/work/app'

function ctx(): AdapterContext {
  return { repoRoot: paths.repoRoot(), config: defaultConfig(), canonical: loadCanonicalSync(paths.repoRoot() + '/canonical'), paths, buracleBin: paths.shimPath() }
}

function claudeCtx(): AdapterContext {
  const routing = hookBundle(paths.repoRoot(), () => loadCanonicalSync(paths.repoRoot() + '/canonical')).routing
  const canonical = new Proxy({}, { get: (_t, key) => key === 'routing' ? routing : undefined }) as CanonicalBundle
  return { repoRoot: paths.repoRoot(), config: defaultConfig(), paths, buracleBin: paths.shimPath(), get canonical(): CanonicalBundle { return canonical } }
}

const ENTRIES: ReadonlyArray<{ h: Harness, stop: () => Promise<{ stdout: string }> }> = [
  { h: 'claude', stop: () => claudeHook('Stop', JSON.stringify({ session_id: SID, hook_event_name: 'Stop', cwd: CWD, stop_hook_active: false, last_assistant_message: 'Task 2 is done.' }), claudeCtx(), { ...defaultHookDeps }) },
  { h: 'codex', stop: () => handleCodexHook('Stop', JSON.stringify({ session_id: SID, turn_id: 't1', transcript_path: null, cwd: CWD, hook_event_name: 'Stop', model: 'gpt-6.1-sol', permission_mode: 'default', stop_hook_active: false, last_assistant_message: 'Task 2 is done.' }), ctx()) },
  { h: 'qwen', stop: () => handleQwenHook('Stop', JSON.stringify({ session_id: SID, transcript_path: '/t.jsonl', cwd: CWD, hook_event_name: 'Stop', permission_mode: 'default', last_assistant_message: 'Task 2 is done.', stop_hook_active: false }), ctx()) },
  { h: 'agy', stop: () => handleAgyHook('Stop', JSON.stringify({ conversationId: SID, workspacePaths: [CWD], transcriptPath: '/t.jsonl', artifactDirectoryPath: '/a', modelName: 'auto', lastUserInput: '', hookEventName: 'Stop', cwd: CWD, executionNum: 0, terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: false }), ctx()) },
]

const planState = (): SessionState => ({ v: 1, guard: { blocksForPlan: 0, blocksInChain: 0 }, plan: { path: '/work/app/docs/plans/p.md', slug: 'p', status: 'IN_PROGRESS', type: 'Feature', phase: 'implement', registeredAt: 1 } })
const held = (stdout: string): boolean => stdout.includes('stop guard')

describe('per harness: a marked worker ends its turn where an unmarked session is held (H08)', () => {
  for (const { h, stop } of ENTRIES) {
    test(h, () => withSandbox(() => withEnv({ BURACLE_NO_MEMORY: '1' }, async () => {
      saveState(h, SID, planState())
      const plain = await stop()
      expect({ h, held: held(plain.stdout) }).toEqual({ h, held: true })
      saveState(h, SID, planState())
      const worker = await withEnv({ BURACLE_ORCHESTRATED: 'worker' }, stop)
      expect({ h, held: held(worker.stdout), stdout: worker.stdout }).toMatchObject({ h, held: false })
      saveState(h, SID, planState())
      const orca = await withEnv({ ORCA_PANE_KEY: 'pane-1' }, stop)
      expect({ h, held: held(orca.stdout), coordinator: orca.stdout.includes('coordinator') }).toEqual({ h, held: true, coordinator: true })
    })), 30_000)
  }
})

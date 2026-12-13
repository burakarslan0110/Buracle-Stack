import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createBuracleExtension as ompExtension } from '../../src/adapters/omp/runtime/extension'
import { BuracleRuntime, REGISTRY_KEY, type PluginDeps } from '../../src/adapters/opencode/runtime/plugin'
import type { SessionContextEvent } from '../../src/adapters/opencode/runtime/types'
import { createBuracleExtension as piExtension } from '../../src/adapters/pi/runtime/extension'
import { getAdapter, type AdapterContext } from '../../src/adapters/registry'
import { defaultConfig, RUNTIME_SNAPSHOT_VERSION, type BuracleConfig } from '../../src/core/config'
import { HARNESSES, harnessProfile, type Harness } from '../../src/core/harness/index'
import { SHARE_OFFERS_PER_KEY } from '../../src/core/skill-share'
import type { WorkspaceInfo } from '../../src/core/workspace'
import { loadCanonicalSync } from '../../src/engine/canonical'
import * as paths from '../../src/engine/paths'
import { BUILT } from '../helpers/built-harness'
import { withEnv, withSandbox } from '../helpers/sandbox'
import * as omp from '../adapters/omp/fakes'
import { fakeMemory, fakeServerContext, testBaked } from '../adapters/opencode/helpers'
import * as pi from '../adapters/pi/fakes'

// Per-harness evidence: under `skills.share: ask` the skill-sharing question reaches the session-start context of
// every harness, through that harness's own entry; under the default (`off`) it reaches none and the session start
// does no sharing work. The command hosts run their hook handler on a native SessionStart payload; the in-process
// hosts run their runtime (the OpenCode plugin, the Oh My Pi and Pi extensions) on their own events.

const REPO = join(import.meta.dir, '..', '..')
const SID = '019a1b2c-3d4e-7f60-8a9b-0c1d2e3f4a5b'
const MARK = 'Buracle Stack skill sharing: these skills wait for the user\'s answer'
const canonical = loadCanonicalSync(join(REPO, 'canonical'))
let share: BuracleConfig['skills']['share'] = 'off'
const ctx = (): AdapterContext => {
  const config = defaultConfig()
  config.skills.share = share
  return { repoRoot: REPO, config, canonical, paths, buracleBin: paths.shimPath() }
}

/** Sets `skills.share` for both kinds of host: the command hosts take it from the adapter context, the in-process
 * hosts from the runtime snapshot `buracle install` writes (`runtime-config.json`), as a user's config change does. */
function setShare(value: BuracleConfig['skills']['share']): void {
  share = value
  mkdirSync(paths.stateDir(), { recursive: true })
  writeFileSync(paths.runtimeConfigFile(), JSON.stringify({ v: RUNTIME_SNAPSHOT_VERSION, config: { skills: { share: value } } }))
}

/** A skill only in Claude Code's folder, which every other harness lacks. */
function soloSkill(): void {
  for (const x of HARNESSES) mkdirSync(paths.harnessConfigDir(x), { recursive: true })
  mkdirSync(join(paths.claudeDir(), 'skills', 'solo'), { recursive: true })
  writeFileSync(join(paths.claudeDir(), 'skills', 'solo', 'SKILL.md'), '---\nname: solo\ndescription: Solo does one thing. Use it for solo work.\n---\n\n# Solo\n')
}
const noProject = (cwd: string): WorkspaceInfo => ({ cwd, children: [], index: { codegraph: { state: 'off' }, semble: { state: 'off' } } })

/** A native SessionStart payload for each command host, in its own field names. */
const PAYLOADS: Partial<Record<Harness, (cwd: string) => Record<string, unknown>>> = {
  claude: cwd => ({ session_id: SID, cwd, hook_event_name: 'SessionStart', source: 'startup', transcript_path: '/t.jsonl', permission_mode: 'default' }),
  codex: cwd => ({ session_id: SID, turn_id: 't1', transcript_path: null, cwd, hook_event_name: 'SessionStart', model: 'gpt-6', permission_mode: 'default', source: 'startup' }),
  qwen: cwd => ({ session_id: SID, transcript_path: '/t.jsonl', cwd, hook_event_name: 'SessionStart', permission_mode: 'default', source: 'startup' }),
  agy: cwd => ({ conversationId: SID, workspacePaths: [cwd], transcriptPath: '/t.jsonl', artifactDirectoryPath: '/a', modelName: 'auto', lastUserInput: '', hookEventName: 'SessionStart', cwd }),
}

async function inProcess(h: Harness, cwd: string): Promise<string> {
  if (h === 'opencode') {
    delete (globalThis as Record<symbol, unknown>)[REGISTRY_KEY]
    const f = fakeServerContext(cwd)
    const deps: PluginDeps = {
      baked: testBaked(), memory: fakeMemory(), settleMs: 0, runChecker: async () => ({ code: 0, stdout: '', stderr: '' }),
      capture: () => true, maint: () => ({ removed: [] }), workspace: async c => noProject(c), workspaceRead: async c => noProject(c),
    }
    const rt = new BuracleRuntime(f.ctx, deps)
    await rt.register()
    await rt.handleEvent({ type: 'session.created', data: { sessionID: SID, location: { directory: cwd } } })
    await rt.idle()
    const ev: SessionContextEvent = { sessionID: SID, model: { id: 'm1', providerID: 'p' }, agent: 'build', system: [], messages: [], options: {}, tools: {} }
    await f.trigger('session.context', ev)
    return ev.system.map(p => p.text).join('\n')
  }
  if (h === 'omp') {
    const fp = omp.fakePi()
    ompExtension(omp.testGenerated(), omp.testDeps().deps)(fp.pi)
    const c = omp.fakeCtx({ cwd, sid: SID })
    await fp.emit('session_start', { type: 'session_start' }, c)
    const r = await fp.emit('before_agent_start', { type: 'before_agent_start', prompt: 'hi', systemPrompt: ['BASE'] }, c) as { systemPrompt?: string[] } | undefined
    return (r?.systemPrompt ?? []).join('\n')
  }
  const fp = pi.fakePi()
  piExtension(pi.testGenerated(), pi.testDeps().deps)(fp.pi)
  const c = pi.fakeCtx({ cwd, sid: SID })
  await fp.emit('session_start', { reason: 'startup' }, c)
  const r = await fp.emit('before_agent_start', { messageType: 'user', prompt: 'hi', systemPrompt: 'BASE' }, c) as { systemPrompt?: string } | undefined
  return r?.systemPrompt ?? ''
}

async function sessionContext(h: Harness, cwd: string): Promise<string> {
  const p = PAYLOADS[h]
  if (p === undefined) return inProcess(h, cwd)
  const adapter = getAdapter(h)
  const out = await (adapter.hook as NonNullable<typeof adapter.hook>)('SessionStart', JSON.stringify(p(cwd)), ctx())
  return out.stdout
}

describe('skill sharing: the session-start question on every harness', () => {
  test('the table covers every harness, by its runtime kind', () => {
    expect(HARNESSES.filter(h => harnessProfile(h).runtime === 'command').map(String).sort()).toEqual(Object.keys(PAYLOADS).sort())
  })

  test('the built runtimes of the in-process hosts carry the question (they run a bundled copy of the pipeline)', () => {
    const bundles: Record<string, string> = {
      opencode: 'opencode/plugins/buracle/index.js', omp: 'omp/extensions/buracle.js', pi: 'pi/extensions/buracle.js',
    }
    expect(Object.keys(bundles).sort()).toEqual(HARNESSES.filter(h => harnessProfile(h).runtime === 'inprocess').map(String).sort())
    for (const rel of Object.values(bundles)) expect(readFileSync(join(BUILT.harness, rel), 'utf8')).toContain(MARK)
  })

  test('the shipped default is off: no session asks unless the user sets ask', () => {
    expect(defaultConfig().skills.share).toBe('off')
    expect(canonical.config.skills.share).toBe('off')
  })

  for (const h of HARNESSES) {
    test(`${h}: with the default config the session start gives no question and does no sharing work (no scan cache, no offer used up)`, () => withSandbox(async ({ root }) => {
      soloSkill()
      share = 'off'
      const cwd = join(root, 'work')
      mkdirSync(cwd, { recursive: true })
      for (let i = 0; i < SHARE_OFFERS_PER_KEY + 1; i++) expect(await sessionContext(h, cwd)).not.toContain(MARK)
      expect(existsSync(join(paths.buracleHome(), 'cache', 'skill-share.json'))).toBe(false)
      expect(existsSync(join(paths.stateDir(), 'skill-share'))).toBe(false)
      // The same home under ask: the skill was never offered, so the question comes at once.
      setShare('ask')
      expect(await sessionContext(h, cwd)).toContain(MARK)
    }), 30_000)

    test(`${h}: under skills.share: ask, through ${harnessProfile(h).runtime === 'command' ? 'its SessionStart hook' : 'its in-process runtime'}, a lane worker gets no question and uses none up; the question comes again until answered, at most ${SHARE_OFFERS_PER_KEY} times`, () => withSandbox(async ({ root }) => {
      soloSkill()
      setShare('ask')
      const cwd = join(root, 'work')
      mkdirSync(cwd, { recursive: true })
      for (let i = 0; i < SHARE_OFFERS_PER_KEY + 1; i++) {
        expect(await withEnv({ BURACLE_ORCHESTRATED: 'worker' }, () => sessionContext(h, cwd))).not.toContain(MARK)
      }
      for (let i = 0; i < SHARE_OFFERS_PER_KEY; i++) {
        const ctxText = await sessionContext(h, cwd)
        expect(ctxText).toContain(MARK)
        expect(ctxText).toContain('`buracle skills share solo`')
      }
      expect(await sessionContext(h, cwd)).not.toContain(MARK)
    }), 30_000)
  }
})

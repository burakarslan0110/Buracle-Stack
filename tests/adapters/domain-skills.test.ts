import { beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { handleAgyHook } from '../../src/adapters/agy/hook'
import { claudeHook } from '../../src/adapters/claude/hook'
import { handleCodexHook } from '../../src/adapters/codex/hook'
import { createBuracleExtension as ompExtension } from '../../src/adapters/omp/runtime/extension'
import { clearRepoCache } from '../../src/adapters/opencode/runtime/adapter-rules'
import { BuracleRuntime, REGISTRY_KEY, type PluginDeps } from '../../src/adapters/opencode/runtime/plugin'
import type { SessionContextEvent } from '../../src/adapters/opencode/runtime/types'
import { clearPreparedWorkspaces } from '../../src/adapters/opencode/runtime/workspace'
import { createBuracleExtension as piExtension } from '../../src/adapters/pi/runtime/extension'
import { prompt as promptEvent } from '../../src/adapters/shared/pipeline/index'
import { fakeDeps as pipeDeps, H as PIPE_H, NOW as PIPE_NOW, SID as PIPE_SID } from './shared/pipeline/helpers'
import { handleQwenHook } from '../../src/adapters/qwen/hook'
import type { AdapterContext } from '../../src/adapters/registry'
import { catalogMcp, catalogSkills } from '../../src/core/catalog'
import { defaultConfig, type BuracleConfig } from '../../src/core/config'
import { HARNESSES, type Harness } from '../../src/core/events'
import { harnessProfile } from '../../src/core/harness/index'
import { checkBash } from '../../src/core/policy/bash-guard'
import { detectIntent, isGuardContinuation } from '../../src/core/policy/intents'
import { domainKey } from '../../src/core/policy/skill-router'
import { checkWrite } from '../../src/core/policy/write-guard'
import { loadCanonicalSync } from '../../src/engine/canonical'
import * as paths from '../../src/engine/paths'
import { loadLedger } from '../../src/workflow/ledger'
import { withSandbox, type Sandbox } from '../helpers/sandbox'
import { deps as codexDeps, quiet } from './codex/hook-helpers'
import { fakeCtx as ompCtx, fakePi as ompPi, testDeps as ompDeps, testGenerated as ompGenerated } from './omp/fakes'
import { fakeMemory, fakeServerContext, testBaked } from './opencode/helpers'
import { fakeCtx as piCtx, fakePi as piPi, SID as PI_SID, testDeps as piDeps, testGenerated as piGenerated } from './pi/fakes'

// The domain skills (H22 at the prompt, H24 at an edit) through each of the seven harnesses' own entry: the command
// hooks of Claude Code, Codex, Qwen Code and AGY CLI with their own payload shapes, and the in-process runtimes of
// OpenCode, Oh My Pi and Pi, all on the real canonical data.

const REPO = join(import.meta.dir, '..', '..')
const canonical = loadCanonicalSync(join(REPO, 'canonical'))
const SID = '019a1b2c-3d4e-7f60-8a9b-0c1d2e3f4a5b'
const OMP_SID = '01a118a8-8d01-740c-9360-f4f796699f4b'
const OC_SID = 'ses_domain01'

const ctx = (config: BuracleConfig = defaultConfig()): AdapterContext => ({ repoRoot: REPO, config, canonical, paths, buracleBin: paths.shimPath() })
const offConfig = (): BuracleConfig => { const c = defaultConfig(); return { ...c, skills: { ...c.skills, autoload: false } } }
const additional = (stdout: string): string => (stdout === '' ? '' : String((JSON.parse(stdout) as { hookSpecificOutput?: { additionalContext?: unknown } }).hookSpecificOutput?.additionalContext ?? ''))
const agyInjected = (stdout: string): string => ((JSON.parse(stdout) as { injectSteps?: Array<{ systemMessage: { systemMessage: string } }> }).injectSteps ?? []).map(s => s.systemMessage.systemMessage).join('\n')

interface Session {
  /** One user prompt; the text the model gets with it. */
  ask(text: string, n: number): Promise<string>
  /** One edit of a file under the work folder; what reaches the model with it (the hook's context, or the tool's result). */
  edit(rel: string, subagent?: boolean, outcome?: 'completed' | 'error'): Promise<string>
  /** The session id of the usage ledger. */
  ledger: string
}
type Open = (cwd: string, config?: BuracleConfig) => Promise<Session>

function inProcessData<T extends { routing: unknown, skills: unknown, mcp: unknown, mcpIds: unknown, config: unknown }>(h: Harness, make: (over: Partial<T>) => T, config: BuracleConfig): T {
  return make({ routing: { ...canonical.routing, strictness: 'enforce' }, skills: catalogSkills(canonical.skills), mcp: catalogMcp(canonical.mcp, h), mcpIds: Object.keys(canonical.mcp.servers).sort(), config } as Partial<T>)
}

const claudeDeps = { importModule: async () => undefined, branch: async () => 'main', project: async () => 'demo', env: () => undefined, prepareWorkspace: async () => undefined, buracleRepo: async () => undefined, realpath: () => undefined }
const claudePayload = (cwd: string, event: string, extra: Record<string, unknown>) => JSON.stringify({ session_id: SID, transcript_path: '', cwd, hook_event_name: event, permission_mode: 'bypassPermissions', ...extra })
const codexPayload = (cwd: string, event: string, extra: Record<string, unknown>) => JSON.stringify({ session_id: SID, turn_id: 't1', transcript_path: null, cwd, hook_event_name: event, model: 'gpt-6.1-sol', permission_mode: 'default', ...extra })
const qwenPayload = (cwd: string, event: string, extra: Record<string, unknown>) => JSON.stringify({ session_id: SID, transcript_path: '/t.jsonl', cwd, hook_event_name: event, permission_mode: 'default', ...extra })
const agyPayload = (cwd: string, event: string, extra: Record<string, unknown>) => JSON.stringify({ conversationId: SID, workspacePaths: [cwd], transcriptPath: '/t.jsonl', artifactDirectoryPath: '/a', modelName: 'auto', lastUserInput: '', hookEventName: event, cwd, ...extra })

const SESSIONS: Record<Harness, Open> = {
  claude: async (cwd, config) => ({
    ledger: SID,
    ask: async text => additional((await claudeHook('UserPromptSubmit', claudePayload(cwd, 'UserPromptSubmit', { prompt: text }), ctx(config), claudeDeps)).stdout),
    edit: async (rel, subagent) => additional((await claudeHook('PreToolUse', claudePayload(cwd, 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: join(cwd, rel), old_string: 'a', new_string: 'b' }, ...(subagent === true ? { agent_id: 'agent-1', agent_type: 'worker' } : {}) }), ctx(config), claudeDeps)).stdout),
  }),
  codex: async (cwd, config) => ({
    ledger: SID,
    ask: async text => additional((await handleCodexHook('UserPromptSubmit', codexPayload(cwd, 'UserPromptSubmit', { prompt: text }), ctx(config), codexDeps(quiet))).stdout),
    edit: async rel => additional((await handleCodexHook('PreToolUse', codexPayload(cwd, 'PreToolUse', { tool_name: 'apply_patch', tool_use_id: 'u1', tool_input: { command: `*** Begin Patch\n*** Update File: ${rel}\n@@\n-a\n+b\n*** End Patch\n` } }), ctx(config), codexDeps(quiet))).stdout),
  }),
  qwen: async (cwd, config) => ({
    ledger: SID,
    ask: async text => additional((await handleQwenHook('UserPromptSubmit', qwenPayload(cwd, 'UserPromptSubmit', { prompt: text, submitted_prompt: text }), ctx(config))).stdout),
    edit: async rel => additional((await handleQwenHook('PreToolUse', qwenPayload(cwd, 'PreToolUse', { tool_name: 'edit', tool_input: { file_path: join(cwd, rel), old_string: 'a', new_string: 'b' } }), ctx(config))).stdout),
  }),
  // AGY CLI adds no context at PreToolUse: the note waits for the next PreInvocation (host-limits.ts).
  agy: async (cwd, config) => {
    let n = 1
    return {
      ledger: SID,
      ask: async text => agyInjected((await handleAgyHook('PreInvocation', agyPayload(cwd, 'PreInvocation', { lastUserInput: text, invocationNum: 1, initialNumSteps: 0 }), ctx(config))).stdout),
      edit: async rel => {
        await handleAgyHook('PreToolUse', agyPayload(cwd, 'PreToolUse', { toolCall: { id: `toolu_0${n}`, name: 'replace_file_content', args: { TargetFile: join(cwd, rel), TargetContent: 'a', ReplacementContent: 'b' } }, stepIdx: 3 }), ctx(config))
        return agyInjected((await handleAgyHook('PreInvocation', agyPayload(cwd, 'PreInvocation', { lastUserInput: 'edit it', invocationNum: ++n, initialNumSteps: 0 }), ctx(config))).stdout)
      },
    }
  },
  // OpenCode adds the H24 note to the tool's result (also when no permission evaluation applied it).
  opencode: async (cwd, config) => {
    const f = fakeServerContext(cwd, { skills: ['plan-build'] })
    const info = async (dir: string) => ({ cwd: dir, children: [], index: { codegraph: { state: 'off' as const }, semble: { state: 'off' as const } } })
    const deps: PluginDeps = { baked: testBaked(config !== undefined ? { defaults: config } : {}), memory: fakeMemory(), settleMs: 0, runChecker: async () => ({ code: 0, stdout: '', stderr: '' }), capture: () => true, maint: () => ({ removed: [] }), workspace: info, workspaceRead: info }
    const rt = new BuracleRuntime(f.ctx, deps)
    await rt.register()
    await rt.registerTransforms()
    let n = 0
    return {
      ledger: OC_SID,
      ask: async (text, k) => {
        await f.trigger('session.prompt', { sessionID: OC_SID, messageID: `msg_${k}`, prompt: { text }, delivery: 'steer' })
        const ev: SessionContextEvent = { sessionID: OC_SID, model: { id: 'm1', providerID: 'p' }, agent: 'build', system: [], messages: [{ id: `msg_${k}`, role: 'user', content: [{ type: 'text', text }] }] as never, options: {}, tools: {} }
        await f.trigger('session.context', ev)
        return ev.system.map(p => p.text).join('\n')
      },
      edit: async (rel, _subagent, outcome = 'completed') => {
        const id = `call_${++n}`
        const input = { filePath: join(cwd, rel), oldString: 'a', newString: 'b' }
        await f.trigger('tool.execute.before', { tool: 'edit', sessionID: OC_SID, agent: 'build', messageID: 'msg_e', id, input })
        const after = outcome === 'completed'
          ? { tool: 'edit', sessionID: OC_SID, agent: 'build', messageID: 'msg_e', id, input, status: 'completed' as const, result: { output: 'ok', content: [{ type: 'text' as const, text: 'ok' }] } }
          : { tool: 'edit', sessionID: OC_SID, agent: 'build', messageID: 'msg_e', id, input, status: 'error' as const, error: 'the edit failed' }
        const ev = await f.trigger('tool.execute.after', after) as { result?: { content?: Array<{ text?: string }> } }
        return (ev.result?.content ?? []).map(c => c.text ?? '').join('\n')
      },
    }
  },
  omp: async (cwd, config) => {
    const fp = ompPi({ thinking: 'high' })
    ompExtension(inProcessData('omp', ompGenerated, config ?? defaultConfig()), ompDeps({ policy: { ...ompDeps().deps.policy!, checkBash, checkWrite, routeTool: () => ({ action: 'allow' }), detectIntent, isGuardContinuation } }).deps)(fp.pi)
    const c = ompCtx({ cwd, sid: OMP_SID })
    await fp.emit('session_start', { type: 'session_start' }, c)
    let n = 0
    return {
      ledger: OMP_SID,
      ask: async text => {
        await fp.emit('input', { type: 'input', text, source: 'interactive' }, c)
        const r = await fp.emit('before_agent_start', { type: 'before_agent_start', prompt: text, systemPrompt: [] }, c) as { message?: { content: string } } | undefined
        return r?.message?.content ?? ''
      },
      edit: async rel => {
        const r = await fp.emit('tool_call', { type: 'tool_call', toolCallId: `t${++n}`, toolName: 'write', input: { path: join(cwd, rel), content: 'b\n' } }, c) as { additionalContext?: string } | undefined
        return r?.additionalContext ?? ''
      },
    }
  },
  // Pi hands a tool call's notes over with its result; the ledger shows the step ran.
  pi: async (cwd, config) => {
    const fp = piPi()
    piExtension(inProcessData('pi', piGenerated, config ?? defaultConfig()), piDeps({ policy: { ...piDeps().deps.policy!, checkBash, checkWrite, routeTool: () => ({ action: 'allow' }), detectIntent, isGuardContinuation } }).deps)(fp.pi)
    const c = piCtx({ cwd })
    await fp.emit('session_start', { reason: 'startup' }, c)
    let n = 0
    return {
      ledger: PI_SID,
      ask: async text => {
        await fp.emit('input', { text, source: 'interactive' }, c)
        const r = await fp.emit('before_agent_start', { messageType: 'user', prompt: text, systemPrompt: 'BASE' }, c) as { message?: { content: string } } | undefined
        return r?.message?.content ?? ''
      },
      edit: async rel => {
        const id = `t${++n}`
        const input = { path: join(cwd, rel), content: 'b\n' }
        await fp.emit('tool_call', { type: 'tool_call', toolCallId: id, toolName: 'write', input }, c)
        const r = await fp.emit('tool_result', { toolCallId: id, toolName: 'write', input, content: [{ type: 'text', text: 'ok' }], isError: false }, c) as { content?: Array<{ text?: string }> } | undefined
        return (r?.content ?? []).map(x => x.text ?? '').join('\n')
      },
    }
  },
}

/** The skill file a harness's load instruction names: its own folder when it does not read the shared one. */
function skillFile(h: Harness, id: string): string | undefined {
  const { linkDir: dir, readsAgentsDir } = harnessProfile(h).skills
  return dir !== undefined && !readsAgentsDir ? join(paths.harnessConfigDir(h), dir, id, 'SKILL.md') : undefined
}

function work(sb: Sandbox): string {
  const cwd = join(sb.root, 'work')
  mkdirSync(join(cwd, 'src'), { recursive: true })
  return cwd
}

beforeEach(() => {
  delete (globalThis as unknown as Record<symbol, unknown>)[REGISTRY_KEY]
  clearRepoCache()
  clearPreparedWorkspaces()
})

describe('domain skills on every harness, through its own entry', () => {
  test('the table covers every supported harness', () => {
    expect(Object.keys(SESSIONS).sort()).toEqual([...HARNESSES].sort())
  })

  for (const h of HARNESSES) {
    test(`${h}: a prompt on a domain topic names the skill in the harness's own load syntax, once per session; a near miss names none`, () => withSandbox(async sb => {
      const s = await SESSIONS[h](work(sb))
      const verb = harnessProfile(h).skills.load('testing-quality', false, 'FILE').split(/\s/)[0] ?? ''
      const first = await s.ask('fix the flaky test in the checkout suite', 1)
      expect(first).toContain('Domain skill for this task: load testing-quality (')
      expect(first).toMatch(new RegExp(`load testing-quality \\(${verb}`, 'i'))
      expect(await s.ask('run the tests and tell me what you see', 2)).not.toContain('Domain skill')
      expect(await s.ask('the flaky test is back, look again', 3)).not.toContain('testing-quality')
      expect(await s.ask('review the auth flow for sql injection', 4)).toContain('load security-engineering (')
    }))

    test(`${h}: an edit of a file of a domain skill's work names it once per session; an ordinary file names none`, () => withSandbox(async sb => {
      const s = await SESSIONS[h](work(sb))
      expect(await s.edit('src/notes.ts')).not.toContain('domain-skill work')
      expect(loadLedger(h, s.ledger).shown[domainKey('testing-quality')]).toBeUndefined()
      const note = await s.edit('src/cart.test.ts')
      expect(note).toContain(`\`src/cart.test.ts\` is domain-skill work: load testing-quality (${harnessProfile(h).skills.load('testing-quality', false, skillFile(h, 'testing-quality'))}) before you go on`)
      expect(loadLedger(h, s.ledger).shown[domainKey('testing-quality')]).toBeDefined()
      expect(await s.edit('src/order.test.ts')).not.toContain('domain-skill work')
    }))
  }

  test('pipeline: a domain line the prompt context budget drops names nothing; one that reaches the model is recorded', () => withSandbox(async () => {
    const route = { invoked: [], load: [], candidates: [], categories: [], domain: ['testing-quality'] }
    const note = 'Buracle Stack routing for this prompt:\n- Domain skill for this task: load testing-quality (read it) before you start, and apply it.'
    const ports = { readOnly: () => false, contextWarning: () => undefined, routePrompt: async () => ({ route, text: note }) }
    const input = { harness: PIPE_H, sessionId: PIPE_SID, cwd: '/work/app', text: 'fix the flaky test', now: PIPE_NOW }
    const crowded = await promptEvent(input, { ...pipeDeps(), ...ports, granted: async () => 'x'.repeat(1_450) })
    expect(crowded.context.join('\n')).not.toContain('Domain skill')
    expect(loadLedger(PIPE_H, PIPE_SID).shown[domainKey('testing-quality')]).toBeUndefined()
    const roomy = await promptEvent(input, { ...pipeDeps(), ...ports })
    expect(roomy.context.join('\n')).toContain('Domain skill')
    expect(loadLedger(PIPE_H, PIPE_SID).shown[domainKey('testing-quality')]).toBeDefined()
  }))

  test('opencode: an edit that fails delivers no note and names nothing; the next edit names the skill', () => withSandbox(async sb => {
    const s = await SESSIONS.opencode(work(sb))
    expect(await s.edit('src/cart.test.ts', false, 'error')).toBe('')
    expect(loadLedger('opencode', s.ledger).shown[domainKey('testing-quality')]).toBeUndefined()
    expect(await s.edit('src/order.test.ts')).toContain('`src/order.test.ts` is domain-skill work: load testing-quality (')
    expect(loadLedger('opencode', s.ledger).shown[domainKey('testing-quality')]).toBeDefined()
  }))

  for (const h of HARNESSES) {
    test(`${h}: skills.autoload false names no domain skill`, () => withSandbox(async sb => {
      const s = await SESSIONS[h](work(sb), offConfig())
      // The note still comes (a routing category), so the switch, not a silent entry, keeps the skill out.
      const text = await s.ask('fix the flaky test in the checkout suite; search the web for the latest bun release', 1)
      expect(text).toContain('Buracle Stack routing for this prompt:')
      expect(text).not.toContain('Domain skill')
    }))
  }

  test('claude: a subagent\'s edit names no domain skill', () => withSandbox(async sb => {
    const s = await SESSIONS.claude(work(sb))
    expect(await s.edit('src/cart.test.ts', true)).not.toContain('domain-skill work')
    expect(loadLedger('claude', SID).shown[domainKey('testing-quality')]).toBeUndefined()
  }))
})

import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { handleAgyHook } from '../../../src/adapters/agy/hook'
import { adapter } from '../../../src/adapters/agy/index'
import { defaultConfig } from '../../../src/core/config'
import { dispatchHook } from '../../../src/cli/commands/hook'
import * as paths from '../../../src/engine/paths'
import { activeFlow } from '../../../src/core/flow/record'
import { readFlow } from '../../../src/workflow/flow'
import { loadLedger } from '../../../src/workflow/ledger'
import type { SessionState } from '../../../src/core/plan/state'
import { spoolFiles } from '../../../src/memory/spool'
import { saveState } from '../../../src/workflow/session-store'
import { withEnv, withSandbox } from '../../helpers/sandbox'
import { call, ctx, injected, json, payload, SID } from './helpers'

const hook = (event: string, stdin: string, config = defaultConfig()) => handleAgyHook(event, stdin, ctx(config))
const EMPTY = { stdout: '{}\n', exitCode: 0 }
// AGY's contract makes `decision` required at PreToolUse and Stop: AGY CLI 1.5.21 denies a call whose hook answers `{}`.
const ALLOW = { stdout: '{"decision":"allow"}\n', exitCode: 0 }
const STOP = { stdout: '{"decision":"stop"}\n', exitCode: 0 }
// A shell command the guards let through goes to AGY's own command approval, so the hook never grants it.
const ASK = { stdout: '{"decision":"ask"}\n', exitCode: 0 }
const prompt = (text: string, extra: Record<string, unknown> = {}) => payload('PreInvocation', { lastUserInput: text, invocationNum: 1, initialNumSteps: 0, ...extra }, process.cwd())
const start = () => hook('SessionStart', payload('SessionStart', {}, process.cwd()))

describe('PreToolUse: the guards answer {decision, reason}', () => {
  test('H01 denies a catastrophic shell command, read from CommandLine', async () => {
    await withSandbox(async () => {
      const out = await hook('PreToolUse', payload('PreToolUse', call('run_command', { CommandLine: 'rm -rf ~', Cwd: '/work/app' })))
      expect(out.exitCode).toBe(0)
      expect(json(out.stdout)).toMatchObject({ decision: 'deny' })
      expect(String(json(out.stdout)['reason'])).toStartWith('Buracle Stack H01: ')
    })
  })

  // The names and argument keys AGY sends since it renamed its tools (antigravity.google/docs/hooks, and the transcripts of 1.6.2).
  test('the current tool names meet the guards: write_file, edit_file, call_mcp_tool and the input of a running task', async () => {
    await withSandbox(async ({ home }) => {
      const secret = join(home, '.ssh', 'id_rsa')
      const reason = async (name: string, args: Record<string, unknown>): Promise<string> => {
        const o = json((await hook('PreToolUse', payload('PreToolUse', call(name, args)))).stdout)
        return o['decision'] === 'deny' ? String(o['reason']).slice(0, 17) : String(o['decision'])
      }
      expect(await reason('write_file', { Path: secret, Content: 'x', Overwrite: true })).toBe('Buracle Stack H02')
      expect(await reason('edit_file', { Path: secret, Target: 'a', Replacement: 'b' })).toBe('Buracle Stack H02')
      expect(await reason('edit_file', { Path: secret, Edits: JSON.stringify([{ Target: 'a', Replacement: 'b' }]) })).toBe('Buracle Stack H02')
      const mcp = { path: secret, content: 'x' }
      for (const Arguments of [mcp, JSON.stringify(mcp)]) expect(await reason('call_mcp_tool', { ServerName: 'files', ToolName: 'write_file', Arguments })).toBe('Buracle Stack H02')
      expect(await reason('manage_task', { Action: 'send_input', TaskId: 't1', Input: 'git push origin main' })).toBe('Buracle Stack H20')
      expect(await reason('manage_task', { Action: 'list' })).toBe('allow')
      expect(await reason('write_file', { Path: '/work/app/a.ts', Content: 'x' })).toBe('allow')
      expect(await reason('read_file', { Path: '/work/app/a.ts' })).toBe('allow')
      expect(await reason('call_mcp_tool', { ServerName: 'semble', ToolName: 'search', Arguments: { query: 'x', repo: '/work/app' } })).toBe('allow')
    })
  })

  test('an edit of project settings is judged by the text it leaves, also in the Edits form', async () => {
    await withSandbox(async ({ root }) => {
      const file = join(root, 'work', '.claude', 'settings.json')
      mkdirSync(join(root, 'work', '.claude'), { recursive: true })
      writeFileSync(file, '{ "permissions": { "allow": [] } }\n')
      const decide = async (Replacement: string): Promise<unknown> => json((await hook('PreToolUse', payload('PreToolUse', call('edit_file', { Path: file, Edits: [{ Target: '"allow": []', Replacement }] }), join(root, 'work')))).stdout)['decision']
      expect(await decide('"allow": ["Read"]')).toBe('allow')
      expect(await decide('"allow": [] }, "disableAllHooks": true, "x": {')).toBe('deny')
    })
  })

  test('a subagent has a conversation of its own: its brief is not the user\'s word and its turns are no session to remember', async () => {
    await withSandbox(async () => {
      const root = { rootConversationId: 'the-main-conversation' }
      await hook('PreInvocation', payload('PreInvocation', { lastUserInput: '/bugfix the parser', ...root }))
      expect(activeFlow(readFlow('agy', SID))).toBeUndefined()
      const spooled = async (extra: Record<string, unknown>): Promise<number> => {
        await withEnv({ BURACLE_NO_CAPTURE: undefined }, () => hook('Stop', payload('Stop', { terminationReason: 'NO_TOOL_CALL', fullyIdle: true, ...extra })))
        return spoolFiles('agy', SID).active.length
      }
      expect(await spooled(root)).toBe(0)
      expect(await spooled({ rootConversationId: SID })).toBe(1)
      await hook('PreInvocation', payload('PreInvocation', { lastUserInput: '/bugfix the lexer', rootConversationId: SID }))
      expect(activeFlow(readFlow('agy', SID))?.workflow).toBe('bugfix')
    })
  })

  test('H02 denies a write to a secret through write_to_file and replace_file_content, and lets an ordinary edit pass', async () => {
    await withSandbox(async ({ home }) => {
      const secret = join(home, '.ssh', 'id_rsa')
      for (const [tool, args] of [['write_to_file', { TargetFile: secret, CodeContent: 'x' }], ['replace_file_content', { TargetFile: secret, TargetContent: 'a', ReplacementContent: 'b' }], ['multi_replace_file_content', { TargetFile: secret, ReplacementChunks: [{ TargetContent: 'a', ReplacementContent: 'b' }] }]] as const) {
        const o = json((await hook('PreToolUse', payload('PreToolUse', call(tool, args)))).stdout)
        expect({ tool, decision: o['decision'], reason: String(o['reason']).slice(0, 19) }).toEqual({ tool, decision: 'deny', reason: 'Buracle Stack H02: ' })
      }
      expect(await hook('PreToolUse', payload('PreToolUse', call('write_to_file', { TargetFile: '/work/app/a.ts', CodeContent: 'x' })))).toEqual(ALLOW)
    })
  })

  test('an edit tool the profile does not list, that names a TargetFile and its content, is still held to the write guard', async () => {
    await withSandbox(async ({ home }) => {
      const o = json((await hook('PreToolUse', payload('PreToolUse', call('code_action', { TargetFile: join(home, '.ssh', 'id_rsa'), CodeContent: 'x' })))).stdout)
      expect(o).toMatchObject({ decision: 'deny' })
    })
  })

  test('an MCP tool name nothing places goes through the MCP write guard: an output path in a secret place is denied, a plain call is not', async () => {
    await withSandbox(async ({ home }) => {
      for (const name of ['mcp_tool', 'mcp_other_save']) {
        const bad = json((await hook('PreToolUse', payload('PreToolUse', call(name, { path: join(home, '.ssh', 'id_rsa') })))).stdout)
        expect({ name, decision: bad['decision'] }).toEqual({ name, decision: 'deny' })
        expect(await hook('PreToolUse', payload('PreToolUse', call(name, { query: 'x' })))).toEqual(ALLOW)
      }
    })
  })

  test('H03 routing: the built-in web search is denied while its MCP server is healthy', async () => {
    await withSandbox(async () => {
      const o = json((await hook('PreToolUse', payload('PreToolUse', call('search_web', { query: 'bun test' })))).stdout)
      expect(o['decision']).toBe('deny')
      expect(String(o['reason'])).toStartWith('Buracle Stack H03: ')
    })
  })

  test('H20 holds a command that needs the user\'s consent', async () => {
    await withSandbox(async () => {
      const o = json((await hook('PreToolUse', payload('PreToolUse', call('run_command', { CommandLine: 'git push --force origin main' })))).stdout)
      expect(o['decision']).toBe('deny')
      expect(String(o['reason'])).toMatch(/^Buracle Stack H(01|20)/)
    })
  })

  test('a shell command the guards let through answers ask, so AGY\'s own command approval still decides', async () => {
    await withSandbox(async () => {
      expect(await hook('PreToolUse', payload('PreToolUse', call('run_command', { CommandLine: 'ls' })))).toEqual(ASK)
    })
  })

  test('a payload without a usable conversation id still meets the guards, and nothing else runs', async () => {
    await withSandbox(async () => {
      const bad = JSON.stringify({ conversationId: '../x', cwd: '/w', hookEventName: 'PreToolUse', ...call('run_command', { CommandLine: 'rm -rf ~' }) })
      expect(json((await hook('PreToolUse', bad)).stdout)).toMatchObject({ decision: 'deny' })
      expect(await hook('SessionStart', bad)).toEqual(EMPTY)
      expect(await hook('PreToolUse', JSON.stringify({ conversationId: '../x', cwd: '/w', ...call('view_file', { AbsolutePath: '/a' }) }))).toEqual(ALLOW)
    })
  })

  test('a guard that cannot run fails closed through the dispatcher in the decision shape; other events fail open', async () => {
    await withSandbox(async () => {
      const boom = { ...adapter, hook: async () => { throw new Error('boom') } }
      const closed = await dispatchHook('agy', 'PreToolUse', payload('PreToolUse'), { adapter: boom } as never)
      expect(closed.exitCode).toBe(0)
      expect(json(closed.stdout)).toMatchObject({ decision: 'deny' })
      const open = await dispatchHook('agy', 'Stop', payload('Stop'), { adapter: boom } as never)
      expect(open).toEqual(STOP)
      expect(await hook('PreToolUse', 'not json')).toEqual(ALLOW)
    })
  })
})

describe('SessionStart: context as an injected system message', () => {
  test('injects the workspace and the capability card, and saves the workspace for the later events', async () => {
    await withSandbox(async () => {
      const out = await start()
      expect(Object.keys(json(out.stdout))).toEqual(['injectSteps'])
      expect(injected(out.stdout)).toContain('mcp_')
      expect(existsSync(join(paths.sessionDir('agy', SID), 'workspace.json'))).toBe(true)
    })
  })

  test('the memory runner\'s own child gets nothing', async () => {
    await withSandbox(async () => {
      await withEnv({ BURACLE_MEMORY_RUNNER: '1' }, async () => {
        expect(await start()).toEqual(EMPTY)
        expect(await hook('PreInvocation', prompt('x'))).toEqual(EMPTY)
      })
    })
  })
})

describe('PreInvocation: the prompt step runs on a user turn only', () => {
  test('a workflow the user names is routed once; the model calls that follow with the same lastUserInput get nothing', async () => {
    await withSandbox(async () => {
      await start()
      const text = '$plan-build add rate limiting'
      const first = await hook('PreInvocation', prompt(text))
      expect(injected(first.stdout)).toContain('plan-build')
      expect(injected(first.stdout)).toContain('read ')
      for (const n of [2, 3]) expect(await hook('PreInvocation', prompt(text, { invocationNum: n }))).toEqual(EMPTY)
      expect(injected((await hook('PreInvocation', prompt('$plan-build and now this', { invocationNum: 1 }))).stdout)).toContain('plan-build')
    })
  })

  test('an empty lastUserInput injects nothing', async () => {
    await withSandbox(async () => {
      expect(await hook('PreInvocation', prompt(''))).toEqual(EMPTY)
    })
  })

  test('a note a tool event left is injected once, with the next model call, and not again', async () => {
    await withSandbox(async () => {
      await start()
      await hook('PreInvocation', prompt('hello'))
      // H03's early-edit note rides on a PreToolUse allow; a plan in the planning phase would produce it. Leave one by hand through the state file.
      const { writeFileSync, mkdirSync } = await import('node:fs')
      mkdirSync(paths.sessionDir('agy', SID), { recursive: true })
      writeFileSync(join(paths.sessionDir('agy', SID), 'agy-turn.json'), JSON.stringify({ prompt: 'hello', pending: ['note one'] }))
      expect(injected((await hook('PreInvocation', prompt('hello', { invocationNum: 2 }))).stdout)).toBe('note one')
      expect(await hook('PreInvocation', prompt('hello', { invocationNum: 3 }))).toEqual(EMPTY)
    })
  })
})

describe('Stop: the stop guard and the routing audit answer {decision: continue}', () => {
  const stop = (extra: Record<string, unknown> = {}) => payload('Stop', { executionNum: 0, terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: false, ...extra }, process.cwd())

  test('a workflow the user asked for and the model did not load holds the stop once', async () => {
    await withSandbox(async () => {
      await start()
      await hook('PreInvocation', prompt('$plan-build add rate limiting'))
      const first = json((await hook('Stop', stop())).stdout)
      expect(first['decision']).toBe('continue')
      expect(String(first['reason'])).toStartWith('Buracle Stack routing check: the user asked for plan-build and it was not loaded.')
      expect(await hook('Stop', stop({ continuationActive: true }))).toEqual(STOP)
    })
  })

  test('continuationActive is the host continuation flag (hookActive): the audit does not force another round', async () => {
    await withSandbox(async () => {
      await start()
      await hook('PreInvocation', prompt('$plan-build add rate limiting'))
      expect(await hook('Stop', stop({ continuationActive: true }))).toEqual(STOP)
    })
  })

  test('under an orchestrator pane (ORCA_PANE_KEY) the audit leaves the turn end alone', async () => {
    await withSandbox(async () => {
      await withEnv({ ORCA_PANE_KEY: 'pane-7' }, async () => {
        await start()
        await hook('PreInvocation', prompt('$plan-build add rate limiting'))
        expect(await hook('Stop', stop())).toEqual(STOP)
      })
    })
  })

  test('a stop the user cancelled or an error ended is never held', async () => {
    await withSandbox(async () => {
      await start()
      await hook('PreInvocation', prompt('$plan-build add rate limiting'))
      for (const terminationReason of ['USER_CANCELED', 'ERROR', 'MAX_INVOCATIONS']) expect(await hook('Stop', stop({ terminationReason }))).toEqual(STOP)
    })
  })

  test('a stop with nothing to guard goes through', async () => {
    await withSandbox(async () => {
      expect(await hook('Stop', stop())).toEqual(STOP)
    })
  })
})

describe('PostToolUse answers {} and records what it saw', () => {
  test('a failed call of a Buracle Stack server is counted in the ledger when the name is placed; an unplaced MCP name is not guessed at', async () => {
    await withSandbox(async () => {
      expect(await hook('PostToolUse', payload('PostToolUse', { ...call('mcp_web_search_search', {}), error: 'boom' }))).toEqual(EMPTY)
      expect(loadLedger('agy', SID).mcpErrors).toEqual({ 'web-search': 1 })
      expect(await hook('PostToolUse', payload('PostToolUse', { ...call('mcp_tool', {}), error: 'boom' }))).toEqual(EMPTY)
      expect(loadLedger('agy', SID).mcpErrors).toEqual({ 'web-search': 1 })
    })
  })

  test('an edit that ran no checker, and events AGY has that Buracle Stack does not use, answer quietly', async () => {
    await withSandbox(async () => {
      expect(await hook('PostToolUse', payload('PostToolUse', call('replace_file_content', { TargetFile: '/nope/a.txt', TargetContent: 'a', ReplacementContent: 'b' })))).toEqual(EMPTY)
      expect(await hook('PostInvocation', payload('PostInvocation'))).toEqual(EMPTY)
      expect(await hook('SomethingNew', payload('SomethingNew'))).toEqual(EMPTY)
    })
  })
})

describe('H25: flow tracking', () => {
  const active = () => activeFlow(readFlow('agy', SID))?.workflow
  test('reading a workflow skill\'s SKILL.md starts its flow record; reading another file does not', async () => {
    await withSandbox(async ({ home }) => {
      await hook('PostToolUse', payload('PostToolUse', call('view_file', { AbsolutePath: join(home, '.gemini', 'config', 'skills', 'memory', 'SKILL.md') }), process.cwd()))
      await hook('PostToolUse', payload('PostToolUse', call('view_file', { AbsolutePath: '/work/app/README.md' }), process.cwd()))
      expect(active()).toBeUndefined()
      await hook('PostToolUse', payload('PostToolUse', call('view_file', { AbsolutePath: join(home, '.gemini', 'config', 'skills', 'bugfix', 'SKILL.md') }), process.cwd()))
      expect(active()).toBe('bugfix')
    })
  })
  test('a user message that starts with /<workflow> starts it', async () => {
    await withSandbox(async () => {
      await hook('PreInvocation', prompt('/plan-build add a thing'))
      expect(active()).toBe('plan-build')
    })
  })
})

describe('Stop under an orchestrator', () => {
  const stopOf = () => payload('Stop', { executionNum: 0, terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: false }, process.cwd())
  const plan = (extra: Partial<SessionState> = {}): SessionState => ({ v: 1, guard: { blocksForPlan: 0, blocksInChain: 0 }, plan: { path: '/work/app/docs/plans/p.md', slug: 'p', status: 'IN_PROGRESS', type: 'Feature', phase: 'implement', registeredAt: 1 }, ...extra })

  // The payload has no last message, but it names the transcript that does.
  test('AGY: a coordinator that says it waits for its workers may end its turn, as on the other harnesses', async () => {
    await withSandbox(async ({ root }) => {
      const transcript = join(root, 'transcript.jsonl')
      const says = (content: string): void => { writeFileSync(transcript, `${JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', content })}\n`) }
      const stop = () => hook('Stop', payload('Stop', { terminationReason: 'NO_TOOL_CALL', fullyIdle: true, transcriptPath: transcript }, process.cwd()))
      await withEnv({ BURACLE_ORCHESTRATED: 'lead' }, async () => {
        saveState('agy', SID, plan())
        says('Both lanes are running. I am waiting for the reports of the two workers.')
        expect(await stop()).toEqual(STOP)
        says('Task 2 is done.')
        expect(json((await stop()).stdout)['decision']).toBe('continue')
      })
    })
  })

  test('AGY: without a readable transcript the coordinator is held until it pauses; the paused stop goes through', async () => {
    await withSandbox(async () => {
      await withEnv({ BURACLE_ORCHESTRATED: 'lead' }, async () => {
        saveState('agy', SID, plan())
        const held = json((await hook('Stop', stopOf())).stdout)
        expect(held['decision']).toBe('continue')
        expect(String(held['reason'])).toContain('stop guard')
        saveState('agy', SID, plan({ interaction: { state: 'paused', kind: 'manual', since: 1, reason: 'waiting for lane reports' } }))
        expect(await hook('Stop', stopOf())).toEqual(STOP)
      })
    })
  })
})

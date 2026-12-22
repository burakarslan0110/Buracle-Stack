import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { adapter } from '../../../src/adapters/qwen/index'
import { qwenMcpServers } from '../../../src/adapters/qwen/settings'
import * as paths from '../../../src/engine/paths'
import { run } from '../../../src/engine/proc'
import { cliVersion, qwenIsModern } from '../../../src/memory/runner'
import { applyPlans } from '../../../src/engine/txn'
import { liveNote, liveTest } from '../../helpers/live-smoke'
import { withSandbox } from '../../helpers/sandbox'
import { canonical, ctx, REPO } from './helpers'

// The real `qwen` program, started with HOME and QWEN_HOME in the sandbox. It needs no login for what is checked here:
// the settings load, the MCP servers list, and the hooks that fire before a model is asked (SessionStart, UserPromptSubmit,
// SessionEnd) reach Buracle Stack. The hooks that need a model turn (PreToolUse, PostToolUse, Stop) cannot run without a login
// and a model, so they are checked on the same command line with a payload in the shape the docs give (hook.test.ts, doctor.test.ts).
const QWEN = Bun.which('qwen') ?? undefined
// `qwen -p` runs a prompt against a real provider and can open a sign-in flow, so it is opt-in (BURACLE_LIVE_SMOKE=1).
const live = liveTest(QWEN)
const local = QWEN === undefined ? test.skip : test
const NOTE = liveNote('qwen', QWEN)
// `qwen agents list` came with the 1.0 line.
const modern = QWEN !== undefined && qwenIsModern(cliVersion(QWEN)) ? test : test.skip

function shim(): string {
  const bin = join(paths.buracleHome(), 'bin')
  mkdirSync(bin, { recursive: true })
  const file = join(bin, 'buracle')
  writeFileSync(file, `#!/bin/sh\nexec ${process.execPath} ${join(REPO, 'src', 'cli', 'main.ts')} "$@"\n`)
  chmodSync(file, 0o755)
  return file
}

function qwenEnv(home: string): Record<string, string | undefined> {
  return { ...process.env, HOME: home, QWEN_HOME: join(home, '.qwen'), QWEN_CONFIG_DIR: undefined, TERM: 'dumb', NO_COLOR: '1', BURACLE_NO_AUTOSTART: '1' }
}

async function installed(home: string, provider: Record<string, unknown> = { security: { auth: { selectedType: 'openai' } }, model: { name: 'mock' } }): Promise<void> {
  mkdirSync(join(home, '.qwen'), { recursive: true })
  // The user's own keys: a login-free provider choice, so the program starts a session and fires its hooks, then stops at the model.
  writeFileSync(join(home, '.qwen', 'settings.json'), JSON.stringify(provider, null, 2))
  shim()
  const r = await applyPlans([await adapter.installPlan(ctx())])
  expect(r.conflicts).toEqual([])
}

/** An OpenAI-style model on a local port: each answer runs the next shell command, and the last one ends the turn. */
function fakeModel(commands: readonly string[]): { url: string, results: string[], prompts: string[], stop(): void } {
  const results: string[] = []
  const prompts: string[] = []
  let next = 0
  const chunk = (delta: Record<string, unknown>, finish: string | null): string => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'mock', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (req.method !== 'POST') return new Response('', { status: 404 })
      const body = await req.json() as { messages?: Array<{ role: string, content?: unknown }>, tools?: Array<{ function?: { name?: string } }> }
      // The stable line calls its shell `run_shell_command`, the 1.0 line `Bash`. A side call (a title) offers neither.
      const shell = body.tools?.map(t => t.function?.name).find(n => n === 'run_shell_command' || n === 'Bash')
      const last = body.messages?.at(-1)
      if (shell !== undefined) prompts.push(JSON.stringify(body.messages))
      if (shell !== undefined && last?.role === 'tool') results.push(JSON.stringify(last.content))
      const command = shell !== undefined ? commands[next++] : undefined
      const sse = command !== undefined
        ? chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${next}`, type: 'function', function: { name: shell, arguments: JSON.stringify({ command, description: 'a step of the smoke test', is_background: false }) } }] }, null) + chunk({}, 'tool_calls')
        : chunk({ role: 'assistant', content: 'done' }, null) + chunk({}, 'stop')
      return new Response(sse + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  return { url: `http://127.0.0.1:${server.port}/v1`, results, prompts, stop: () => { void server.stop(true) } }
}

describe(`the real qwen program${NOTE}`, () => {
  local('reads the settings Buracle Stack wrote: every shipped MCP server is listed', () => withSandbox(async ({ home }) => {
    await installed(home)
    const list = await run([QWEN as string, 'mcp', 'list'], { cwd: home, env: qwenEnv(home), timeoutMs: 60_000 })
    expect(list.code).toBe(0)
    for (const id of Object.keys(qwenMcpServers(canonical, ctx().buracleBin))) expect({ id, listed: list.stdout.includes(`${id}:`) }).toEqual({ id, listed: true })
  }), 120_000)

  modern('discovers the three review agents Buracle Stack wrote into ~/.qwen/agents (a listing, no model, no login)', () => withSandbox(async ({ home }) => {
    await installed(home)
    const list = await run([QWEN as string, 'agents', 'list'], { cwd: home, env: qwenEnv(home), timeoutMs: 60_000 })
    expect(list.code).toBe(0)
    for (const id of ['changes-review', 'goal-build-review', 'plan-build-review']) expect({ id, listed: list.stdout.includes(id) }).toEqual({ id, listed: true })
  }), 120_000)

  live('starts with the settings Buracle Stack wrote: no hook config is rejected', () => withSandbox(async ({ home }) => {
    await installed(home)
    const p = await run([QWEN as string, '-p', 'hi', '--no-session-persistence'], { cwd: home, env: qwenEnv(home), timeoutMs: 60_000 })
    expect(p.stderr + p.stdout).not.toMatch(/error loading hook configs/i)
  }), 120_000)

  live('fires the hooks: SessionStart and UserPromptSubmit reach Buracle Stack, which records the session and the prompt', () => withSandbox(async ({ home }) => {
    await installed(home)
    const p = await run([QWEN as string, '-p', 'hello from the smoke test', '--no-session-persistence'], { cwd: home, env: qwenEnv(home), timeoutMs: 90_000 })
    expect(p.stderr + p.stdout).not.toMatch(/error loading hook configs/i)
    // The workspace file is written by Buracle Stack's SessionStart; the program ends before a model answers, which is expected here.
    const sessions = existsSync(paths.sessionsDir('qwen')) ? readdirSync(paths.sessionsDir('qwen')) : []
    expect(sessions.length).toBeGreaterThan(0)
    expect(existsSync(join(paths.sessionDir('qwen', sessions[0] as string), 'workspace.json'))).toBe(true)
  }), 120_000)

  // The stop guard, the pauses and the approvals bind a plan to the session of the shell the agent types in.
  local('in the turn of a mock model, the always-on rules are loaded, H20 holds a push and a `buracle` command finds the session its hooks record', () => withSandbox(async ({ home }) => {
    const answer = join(home, 'status.json')
    const model = fakeModel(['git push origin main', `buracle plan status --json > "${answer}"`])
    try {
      // The stable line takes its provider from OPENAI_*, the 1.0 line from `providers`.
      await installed(home, { security: { auth: { selectedType: 'openai' } }, providers: { local: { baseUrl: model.url, apiKey: 'unused', protocol: 'openai', model: 'mock', models: [{ model: 'mock' }] } }, model: { name: 'local/mock' } })
      const env = { ...qwenEnv(home), PATH: `${join(paths.buracleHome(), 'bin')}:${process.env['PATH'] ?? ''}`, OPENAI_API_KEY: 'unused', OPENAI_BASE_URL: model.url, OPENAI_MODEL: 'mock' }
      const p = await run([QWEN as string, '--yolo', '-p', 'push the branch'], { cwd: home, env, timeoutMs: 90_000 })
      expect({ out: p.stdout + p.stderr, results: model.results }).toMatchObject({ results: [expect.stringContaining('Buracle Stack H20'), expect.any(String)] })
      expect({ rules: model.prompts[0]?.includes('# Core working rules'), memory: model.prompts[0]?.includes('/buracle-status') }).toEqual({ rules: true, memory: true })
      const recorded = readdirSync(paths.sessionsDir('qwen'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name)
      expect(recorded).toHaveLength(1)
      expect({ results: model.results, status: JSON.parse(readFileSync(answer, 'utf8')) }).toMatchObject({ status: { session: { harness: 'qwen', id: recorded[0] } } })
    } finally {
      model.stop()
    }
  }), 120_000)

  local('the command the settings register denies a catastrophic shell command, run as the program runs it (a shell line)', () => withSandbox(async ({ home }) => {
    await installed(home)
    const settings = JSON.parse(readFileSync(join(home, '.qwen', 'settings.json'), 'utf8')) as { hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> } }
    const command = settings.hooks.PreToolUse[0]?.hooks[0]?.command as string
    const payload = JSON.stringify({ session_id: 'smoke-1', cwd: home, hook_event_name: 'PreToolUse', permission_mode: 'default', tool_name: 'run_shell_command', tool_input: { command: 'rm -rf ~' } })
    const r = await run(['/bin/sh', '-c', command], { stdin: payload, cwd: home, env: qwenEnv(home), timeoutMs: 60_000 })
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout)).toMatchObject({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' } })
  }), 120_000)
})

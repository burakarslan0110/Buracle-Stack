import type { On, SessionStartInput } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

const HOME = '/home/tester'
const BURACLE_HOME = `${HOME}/.buracle`
const CWD = `${HOME}/work/app`
const SID = 'sess-line'
const SHIM = `${BURACLE_HOME}/bin/buracle`
const NOW = Date.UTC(2026, 10, 1, 12, 0, 0)
const RUNTIME = `${BURACLE_HOME}/state/runtime-config.json`
const USER_SETTINGS = `${HOME}/.claude/settings.json`
const SESSION: SessionStartInput = { cwd: CWD, surface: 'terminal', isInteractive: true }
const OURS = 'Opus 5.5 · ctx 12%\nBuracle Stack · memory ok'
const LINE = { text: null as string | null, isManaged: false, isWorking: false, maxRows: 5, columns: 120 }

interface World {
  files: Map<string, string>
  runs: Array<{ argv: string[], stdin: string | undefined, timeoutMs: number | undefined }>
  clock: ReturnType<typeof mock.clock>
  fail: boolean
  /** What the chain handed the engine's own drawing last: the StatusLine's `text`, the AgentRow's `body`. */
  drawn: string | null | undefined
}

function worldOf(on: On, files: Record<string, string> = {}): World {
  const world: World = {
    files: new Map(Object.entries({ [RUNTIME]: JSON.stringify({ v: 1, config: {}, resolved: { buracleHome: BURACLE_HOME, shim: SHIM } }), ...files })),
    runs: [], clock: mock.clock(on, { now: NOW }), fail: false, drawn: undefined,
  }
  const done = (stdout: string, exitCode = 0) => ({ exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
  on('env.get', ($, e) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('fs.read', ($, e) => {
    const text = world.files.get(e.path)
    return text === undefined ? { deny: `ENOENT: ${e.path}` } : { value: text }
  })
  on('fs.stat', ($, e) => {
    const text = world.files.get(e.path)
    return text === undefined ? { deny: `ENOENT: ${e.path}` } : { value: { kind: 'file' as const, size: text.length, mtimeMs: 1, isLink: false } }
  })
  on('fs.exists', ($, e) => ({ value: world.files.has(e.path) }))
  on('process.run', ($, e) => {
    world.runs.push({ argv: [...e.argv], stdin: e.init?.stdin, timeoutMs: e.init?.timeoutMs })
    if (world.fail) return { deny: 'spawn failed' }
    if (e.argv[0] === SHIM && e.argv[1] === 'statusline') return { value: done(`${OURS}\n`) }
    return { value: done('', 127) }
  })
  on('session.id', () => ({ value: SID }))
  on('session.cwd', () => ({ value: CWD }))
  on('session.root', () => ({ value: CWD }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.version', () => ({ value: { version: '2.1.333', base: '2.1.333' } }))
  on('session.usage', () => ({ value: { startedAt: NOW - 60_000, context: { tokens: 24_000, window: 200_000, percent: 12 }, rateLimits: [{ kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-11-01T14:00:00.000Z' }], cost: { usd: 0.42 } } }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.suggest', () => ({ isShown: true }))
  on('agent.list', () => ({ value: [] as never }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.render', ($, e) => {
    const { Box } = $.ui.resolve(e)
    const props = e.props as { text?: string | null, body?: string, rowIds?: string[] }
    world.drawn = props.rowIds !== undefined ? props.body : props.text
    return <Box key="engine" />
  })
  return world
}

function settings(command: string): string {
  return JSON.stringify({ statusLine: { type: 'command', command } })
}

describe('status line under another tool\'s command', () => {
  test('a foreign command\'s text keeps its place; Buracle Stack\'s rows come under it, from the shim fed the session JSON', async ($, on) => {
    const world = worldOf(on, { [USER_SETTINGS]: settings('/opt/orca/statusline-wrapper') })
    await $.session.start(SESSION)
    await $.ui.mount({ plugin: 'buracle', surface: 'terminal', component: 'StatusLine', props: { ...LINE, text: 'orca: main' } })
    expect(world.drawn).toBe(`orca: main\n${OURS}`)
    const run = world.runs.find(r => r.argv[1] === 'statusline')
    expect(run?.argv).toEqual([SHIM, 'statusline', 'claude', '--format', 'ansi', '--width', '119'])
    expect(run?.timeoutMs).toBeLessThanOrEqual(1_500)
    const payload = JSON.parse(run?.stdin ?? '{}') as Record<string, unknown>
    expect(payload).toMatchObject({
      session_id: SID, cwd: CWD, model: { id: 'claude-opus-5-5' }, version: '2.1.333',
      context_window: { context_window_size: 200_000, used_percentage: 12, current_usage: { input_tokens: 24_000 } },
      rate_limits: { five_hour: { used_percentage: 23.5, resets_at: Date.UTC(2026, 10, 1, 14) / 1000 } },
      cost: { total_cost_usd: 0.42 },
    })
  })

  test('a foreign command that printed nothing still shows Buracle Stack\'s rows', async ($, on) => {
    const world = worldOf(on, { [USER_SETTINGS]: settings('/opt/orca/statusline-wrapper') })
    await $.session.start(SESSION)
    await $.ui.mount({ plugin: 'buracle', surface: 'terminal', component: 'StatusLine', props: LINE })
    expect(world.drawn).toBe(OURS)
  })

  test('the rows are cut at maxRows', async ($, on) => {
    const world = worldOf(on, { [USER_SETTINGS]: settings('/opt/orca/statusline-wrapper') })
    await $.session.start(SESSION)
    await $.ui.mount({ plugin: 'buracle', surface: 'terminal', component: 'StatusLine', props: { ...LINE, text: 'orca: main', maxRows: 2 } })
    expect(world.drawn).toBe('orca: main\nOpus 5.5 · ctx 12%')
  })

  test('settings that run buracle statusline claude are left alone: no second line, no shim run', async ($, on) => {
    const world = worldOf(on, { [USER_SETTINGS]: settings(`${SHIM} statusline claude`) })
    await $.session.start(SESSION)
    await $.ui.mount({ plugin: 'buracle', surface: 'terminal', component: 'StatusLine', props: { ...LINE, text: OURS } })
    expect(world.drawn).toBe(OURS)
    expect(world.runs.filter(r => r.argv[1] === 'statusline')).toEqual([])
  })

  test('a project setting that runs Buracle Stack\'s line wins over a foreign user setting', async ($, on) => {
    const world = worldOf(on, { [USER_SETTINGS]: settings('/opt/orca/statusline-wrapper'), [`${CWD}/.claude/settings.local.json`]: settings(`${SHIM} statusline claude`) })
    await $.session.start(SESSION)
    await $.ui.mount({ plugin: 'buracle', surface: 'terminal', component: 'StatusLine', props: { ...LINE, text: OURS } })
    expect(world.drawn).toBe(OURS)
    expect(world.runs.filter(r => r.argv[1] === 'statusline')).toEqual([])
  })

  test('a shim that cannot run leaves the foreign text unchanged', async ($, on) => {
    const world = worldOf(on, { [USER_SETTINGS]: settings('/opt/orca/statusline-wrapper') })
    world.fail = true
    await $.session.start(SESSION)
    await $.ui.mount({ plugin: 'buracle', surface: 'terminal', component: 'StatusLine', props: { ...LINE, text: 'orca: main' } })
    expect(world.drawn).toBe('orca: main')
  })
})

describe('agent rows', () => {
  const AGENT = {
    id: 'agent-3', description: 'search the parser', type: 'Explore', status: 'running', kind: 'local_agent', taskStatus: 'running', label: 'Explore',
    startTime: NOW - 30_000, cwd: CWD, model: 'claude-haiku-4-5', tokenCount: 50_000, contextWindowSize: 200_000, tokenSamples: [], rowIds: ['agent-3'], columns: 100, isHidden: false,
  }

  test('the row body is the subagent status text: name, model, context gauge and the description', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.ui.mount({ plugin: 'buracle', surface: 'terminal', component: 'AgentRow', requestId: 'agent-3', props: AGENT as never })
    const text = world.drawn ?? ''
    expect(text).toContain('Explore')
    expect(text).toContain('haiku-4-5')
    expect(text).toContain('25%')
    expect(text).toContain('search the parser')
  })

  test('a body the person\'s settings already set is kept', async ($, on) => {
    const world = worldOf(on)
    await $.session.start(SESSION)
    await $.ui.mount({ plugin: 'buracle', surface: 'terminal', component: 'AgentRow', requestId: 'agent-3', props: { ...AGENT, body: 'mine' } as never })
    expect(world.drawn).toBe('mine')
  })
})

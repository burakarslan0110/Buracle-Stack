import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Harness } from '../../src/core/events'
import { harnessRunner, runnerArgv, runnerDiagnostic, runnerFailureKind, runnerModelId, sessionModel } from '../../src/memory/runner'
import { writeTelemetry } from '../../src/workflow/session-store'
import { fakeExe, narrowPath } from '../helpers/fake-exe'
import { withEnv, withSandbox } from '../helpers/sandbox'

const SID = '0199a213-81c0-7800-8aa1-bbab2a035a53'

// A fake harness CLI that records its argv, its working folder (physical and $PWD), the BURACLE_NO_*
// switches and its stdin under $FAKE_LOG, copies the OpenCode runner agent when it finds one, and answers.
function fakeCli(dir: string, name: string, opts: { exit?: number, stderr?: string } = {}): void {
  fakeExe(join(dir, name), [
    "import { join } from 'node:path'",
    "const log = process.env.FAKE_LOG ?? ''",
    "fs.writeFileSync(join(log, 'argv'), argv.map(a => a + '\\n').join(''))",
    "fs.writeFileSync(join(log, 'cwd'), fs.realpathSync.native(process.cwd()) + '\\n')",
    "fs.writeFileSync(join(log, 'pwd'), process.env.PWD ?? '')",
    "fs.writeFileSync(join(log, 'env'), Object.entries(process.env).filter(([k]) => k.startsWith('BURACLE_NO_')).map(([k, v]) => `${k}=${v}`).sort().join('\\n') + '\\n')",
    "fs.writeFileSync(join(log, 'stdin'), await Bun.stdin.text())",
    "const agent = join('.opencode', 'agents', 'buracle-memory-runner.md')",
    "if (fs.existsSync(agent)) fs.copyFileSync(agent, join(log, 'agent'))",
    opts.exit !== undefined ? `process.stderr.write(${JSON.stringify(opts.stderr ?? '')})\nprocess.exit(${opts.exit})` : "console.log('ANSWER from ' + self)",
  ].join('\n'))
}

const CALL = { maxOutputTokens: 100, timeoutMs: 10_000 }

describe('runner', () => {
  test('each harness runs its own CLI headless, with the model it is given', () => {
    expect(runnerArgv('claude', 'claude-opus-5-5')).toEqual(['claude', '-p', '--model', 'claude-opus-5-5', '--no-session-persistence', '--tools', ''])
    expect(runnerArgv('codex', 'gpt-6-luna')).toEqual(['codex', 'exec', '--model', 'gpt-6-luna', '-c', 'model_reasoning_effort="low"', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--color', 'never', '-'])
    expect(runnerArgv('agy', 'gemini-4-carbon-low')).toEqual(['agy', '--model', 'gemini-4-carbon-low', '--input-format', 'stream-json', '--output-format', 'stream-json', '--mode', 'plan', '--sandbox'])
    expect(runnerArgv('opencode', 'opencode/big-pickle')).toEqual(['opencode', 'run', '--agent', 'buracle-memory-runner', '--model', 'opencode/big-pickle'])
    expect(runnerArgv('omp', 'anthropic/claude-opus-5-5')).toEqual(['omp', '-p', '--model', 'anthropic/claude-opus-5-5', '--no-session', '--no-tools', '--no-skills', '--no-rules', '--no-lsp', '--no-title'])
    expect(runnerArgv('codex')).not.toContain('--model')
    for (const bad of ['--dangerously-skip-permissions', 'a b', '', '$(rm -rf ~)', undefined, 42]) {
      expect(runnerModelId(bad)).toBeUndefined()
      expect(runnerArgv('claude', bad as string)).not.toContain('--model')
    }
    expect(runnerModelId('claude-opus-5-5[1m]')).toBe('claude-opus-5-5[1m]')
  })

  test('the session model comes from the telemetry the harness wrote (its CLI id, not the display name)', async () => {
    await withSandbox(() => {
      expect(sessionModel('claude', SID)).toBeUndefined()
      writeTelemetry('claude', SID, { at: 1, model: 'Opus 5.5' })
      expect(sessionModel('claude', SID)).toBeUndefined()
      writeTelemetry('claude', SID, { at: 2, modelId: 'claude-opus-5-5' })
      expect(sessionModel('claude', SID)).toBe('claude-opus-5-5')
      writeTelemetry('omp', SID, { at: 3, modelId: '--evil' })
      expect(sessionModel('omp', SID)).toBeUndefined()
    })
  })

  test('the child gets the prompt on stdin and every Buracle Stack switch that keeps it out of the memory', async () => {
    await withSandbox(async sb => {
      const bin = join(sb.root, 'bin')
      const log = join(sb.root, 'log')
      mkdirSync(log)
      for (const h of ['claude', 'codex', 'omp'] as Harness[]) fakeCli(bin, h)
      await withEnv({ PATH: narrowPath(bin), FAKE_LOG: log }, async () => {
        for (const h of ['claude', 'codex', 'omp'] as Harness[]) {
          const out = await harnessRunner(h)('Distill this session.', { ...CALL, model: 'm-1' })
          expect(out).toEqual({ ok: true, text: `ANSWER from ${h}\n` })
          expect(readFileSync(join(log, 'argv'), 'utf8').split('\n').slice(0, -1)).toEqual(runnerArgv(h, 'm-1').slice(1))
          expect(readFileSync(join(log, 'stdin'), 'utf8')).toBe('Distill this session.')
          expect(readFileSync(join(log, 'cwd'), 'utf8').trim()).toBe(sb.home)
          expect(readFileSync(join(log, 'pwd'), 'utf8')).toBe(sb.home)
          expect(readFileSync(join(log, 'env'), 'utf8').trim().split('\n')).toEqual(expect.arrayContaining([
            'BURACLE_NO_AUTOSTART=1', 'BURACLE_NO_CAPTURE=1', 'BURACLE_NO_DISTILL=1', 'BURACLE_NO_MEMORY=1', 'BURACLE_NO_NOTIFY=1',
          ]))
        }
      })
    })
  })

  test('OpenCode runs in a throwaway folder whose agent denies every tool, and the folder goes afterwards', async () => {
    await withSandbox(async sb => {
      const bin = join(sb.root, 'bin')
      const log = join(sb.root, 'log')
      mkdirSync(log)
      fakeCli(bin, 'opencode')
      await withEnv({ PATH: narrowPath(bin), FAKE_LOG: log }, async () => {
        const out = await harnessRunner('opencode')('p', { ...CALL, model: 'opencode/big-pickle' })
        expect(out.ok).toBe(true)
        const cwd = readFileSync(join(log, 'cwd'), 'utf8').trim()
        expect(cwd).not.toBe(sb.home)
        expect(existsSync(cwd)).toBe(false)
        const pwd = readFileSync(join(log, 'pwd'), 'utf8')
        expect(pwd.endsWith(basename(cwd))).toBe(true)
        expect(pwd).not.toBe(process.cwd())
        const agent = readFileSync(join(log, 'agent'), 'utf8')
        expect(agent).toContain('mode: "primary"')
        expect(agent).toContain('- { action: "*", resource: "*", effect: "deny" }')
      })
    })
  })

  test('AGY gets the prompt on stdin as one stream-json user event, never as an argument, read-only and sandboxed in an empty folder; the answer is its result event', async () => {
    await withSandbox(async sb => {
      const bin = join(sb.root, 'bin')
      const log = join(sb.root, 'log')
      mkdirSync(log)
      fakeExe(join(bin, 'agy'), [
        "import { join } from 'node:path'",
        "const log = process.env.FAKE_LOG ?? ''",
        "fs.writeFileSync(join(log, 'argv'), argv.map(a => a + '\\n').join(''))",
        "fs.writeFileSync(join(log, 'cwd'), fs.realpathSync.native(process.cwd()) + '\\n')",
        "fs.writeFileSync(join(log, 'entries'), String(fs.readdirSync('.').length))",
        "const input = await Bun.stdin.text()",
        "fs.writeFileSync(join(log, 'stdin'), input)",
        "const text = JSON.parse(input.trim()).message.content[0].text",
        "console.log(JSON.stringify({ event: 'init', init: { tools: ['x'] } }))",
        "console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'ANSWER to ' + text } }))",
      ].join('\n'))
      await withEnv({ PATH: narrowPath(bin), FAKE_LOG: log }, async () => {
        const out = await harnessRunner('agy')('Distill this session.', { ...CALL, model: 'gemini-4-carbon-low' })
        expect(out).toEqual({ ok: true, text: 'ANSWER to Distill this session.' })
        const argv = readFileSync(join(log, 'argv'), 'utf8').split('\n').slice(0, -1)
        expect(argv).toEqual(runnerArgv('agy', 'gemini-4-carbon-low').slice(1))
        expect(argv).not.toContain('Distill this session.')
        expect(argv).toEqual(expect.arrayContaining(['--input-format', 'stream-json', '--mode', 'plan', '--sandbox']))
        expect(JSON.parse(readFileSync(join(log, 'stdin'), 'utf8').trim())).toEqual({ event: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Distill this session.' }] } })
        const cwd = readFileSync(join(log, 'cwd'), 'utf8').trim()
        expect(cwd).not.toBe(sb.home)
        expect(readFileSync(join(log, 'entries'), 'utf8')).toBe('0')
        expect(existsSync(cwd)).toBe(false)
      })
    })
  })

  test('a stream-json run that ends with an error is a failed answer with its short reason', async () => {
    await withSandbox(async sb => {
      const bin = join(sb.root, 'bin')
      mkdirSync(join(sb.root, 'log'))
      fakeExe(join(bin, 'agy'), "console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', response: '', error: 'RESOURCE_EXHAUSTED: quota' } }))")
      await withEnv({ PATH: narrowPath(bin) }, async () => {
        expect(await harnessRunner('agy')('p', CALL)).toEqual({ ok: false, text: '', error: 'agy: error: RESOURCE_EXHAUSTED: quota' })
      })
    })
  })

  test('the child is a session of its own: the parent session\'s variables of every harness and of Buracle Stack are not passed on', async () => {
    await withSandbox(async sb => {
      const bin = join(sb.root, 'bin')
      const log = join(sb.root, 'log')
      mkdirSync(log)
      fakeExe(join(bin, 'claude'), [
        "const keep = ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'OPENCODE_SESSION_ID', 'ANTIGRAVITY_CONVERSATION_ID', 'BURACLE_SESSION_ID', 'BURACLE_HARNESS', 'BURACLE_MEMORY_RUNNER', 'KEEP_ME']",
        "fs.writeFileSync(process.env.FAKE_LOG + '/env', keep.filter(k => process.env[k] !== undefined).map(k => k + '=' + process.env[k]).join('\\n'))",
        "console.log('{}')",
      ].join('\n'))
      const parent = { CLAUDE_CODE_SESSION_ID: 'p1', CODEX_THREAD_ID: 'p2', OPENCODE_SESSION_ID: 'p3', ANTIGRAVITY_CONVERSATION_ID: 'p4', BURACLE_SESSION_ID: 'p5', BURACLE_HARNESS: 'codex', KEEP_ME: 'yes' }
      await withEnv({ PATH: narrowPath(bin), FAKE_LOG: log, ...parent }, async () => {
        expect((await harnessRunner('claude')('p', CALL)).ok).toBe(true)
        expect(readFileSync(join(log, 'env'), 'utf8').split('\n').sort()).toEqual(['BURACLE_MEMORY_RUNNER=1', 'KEEP_ME=yes'])
      })
    })
  })

  test('a failed CLI that echoes its prompt is reported by its error lines only: no session text reaches the stored reason; a kill names its signal', async () => {
    await withSandbox(async sb => {
      const bin = join(sb.root, 'bin')
      const log = join(sb.root, 'log')
      mkdirSync(log)
      const prompt = 'You summarize one coding-agent session.\nThe orders service of project Alpha moved to CockroachDB.\nThe failed login of Alpha came from a rotated key.'
      const echo = `OpenAI Codex\n--------\nuser\n${prompt}\nERROR: stream disconnected before completion`
      fakeCli(bin, 'codex', { exit: 1, stderr: echo })
      fakeCli(bin, 'opencode', { exit: 137, stderr: '' })
      fakeCli(bin, 'claude', { exit: 1, stderr: `user\n${prompt}` })
      await withEnv({ PATH: narrowPath(bin), FAKE_LOG: log }, async () => {
        const out = await harnessRunner('codex')(prompt, CALL)
        expect(out.error).toBe('codex: ERROR: stream disconnected before completion')
        expect((await harnessRunner('opencode')('p', CALL)).error).toBe('opencode: exit 137: killed by signal 9')
        // Only the echo, whose last line even reads like an error: nothing of it is kept.
        expect((await harnessRunner('claude')(prompt, CALL)).error).toBe('claude: exit 1')
      })
    })
  })

  test('a failure is a login, a refusal or transient: only the first two say the same CLI will fail again', () => {
    expect(runnerFailureKind('claude: Not logged in · Please run /login')).toBe('login')
    expect(runnerFailureKind('codex: 401 Unauthorized')).toBe('login')
    expect(runnerFailureKind('opencode: unknown model x')).toBe('refused')
    expect(runnerFailureKind('codex: no answer within 300 s')).toBe('transient')
    expect(runnerFailureKind('opencode: exit 137: killed by signal 9')).toBe('transient')
    expect(runnerDiagnostic('token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\nfatal: auth failed with key [REDACTED:github]', 'p')).not.toContain('ghp_abcdef')
  })

  test('a harness that refuses or is missing gives a failed answer naming the harness (never another harness)', async () => {
    await withSandbox(async sb => {
      const bin = join(sb.root, 'bin')
      const log = join(sb.root, 'log')
      mkdirSync(log)
      fakeCli(bin, 'opencode', { exit: 1, stderr: '\u001b[91m\u001b[1mError: \u001b[0mfree tier only inside OpenCode' })
      await withEnv({ PATH: narrowPath(bin), FAKE_LOG: log }, async () => {
        expect(await harnessRunner('opencode')('p', CALL)).toEqual({ ok: false, text: '', error: 'opencode: Error: free tier only inside OpenCode' })
        const missing = await harnessRunner('claude')('p', CALL)
        expect(missing.ok).toBe(false)
        expect(missing.error).toStartWith('claude: ')
      })
    })
  })

  test('a CLI that hangs is ended at its time with everything it started, also a child that ignores the signal', async () => {
    await withSandbox(async ({ root }) => {
      const bin = join(root, 'bin')
      const pids = join(root, 'pids')
      fakeExe(join(bin, 'codex'), [
        "const child = Bun.spawn([process.execPath, '-e', \"process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000)\"], { stdout: 'pipe', env: { ...process.env } })",
        'await child.stdout.getReader().read()',
        `fs.writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + child.pid)`,
        'setInterval(() => {}, 1000)',
      ].join('\n'))
      await withEnv({ PATH: narrowPath(bin) }, async () => {
        const r = await harnessRunner('codex')('hello', { maxOutputTokens: 100, timeoutMs: 2_500 })
        expect(r).toMatchObject({ ok: false, error: expect.stringContaining('no answer within') })
      })
      const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
      const started = readFileSync(pids, 'utf8').split(' ').map(Number)
      expect(started).toHaveLength(2)
      for (let n = 0; n < 40 && started.some(alive); n++) await Bun.sleep(50)
      expect(started.filter(alive)).toEqual([])
    })
  }, 20_000)

  test('a signal during a call ends the CLI and this process with the code of the signal: no other harness is tried, and the folder is gone', async () => {
    await withSandbox(async ({ root }) => {
      for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
        const bin = join(root, `bin-${sig}`)
        const up = join(root, `up-${sig}`)
        const second = join(root, `second-${sig}`)
        fakeExe(join(bin, 'opencode'), `fs.writeFileSync(${JSON.stringify(up)}, process.pid + ' ' + process.cwd())\nsetInterval(() => {}, 1000)`)
        fakeExe(join(bin, 'claude'), `fs.writeFileSync(${JSON.stringify(second)}, '1')\nconsole.log('ANSWER')`)
        const script = `const { choiceRunner } = await import(${JSON.stringify(join(import.meta.dir, '../../src/memory/model.ts'))}); const r = await choiceRunner({ picks: [{ harness: 'opencode' }, { harness: 'claude' }], held: [] })('p', { maxOutputTokens: 10, timeoutMs: 20000 }); console.log('went on', JSON.stringify(r))`
        const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'inherit', env: { ...process.env, PATH: narrowPath(bin) } })
        for (let n = 0; n < 200 && !(existsSync(up) && readFileSync(up, 'utf8').includes(' ')); n++) await Bun.sleep(25)
        const [pid, cwd] = readFileSync(up, 'utf8').split(' ') as [string, string]
        child.kill(sig)
        expect(await child.exited).toBe(code)
        expect(await new Response(child.stdout).text()).toBe('')
        expect(existsSync(second)).toBe(false)
        expect(existsSync(cwd)).toBe(false)
        expect(() => process.kill(Number(pid), 0)).toThrow()
      }
    })
  }, 20_000)
})

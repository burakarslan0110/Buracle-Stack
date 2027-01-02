import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HARNESSES, type Harness } from '../core/events'
import { harnessProfile } from '../core/harness/index'
import { redact } from '../core/memory/redact'
import { atomicWriteSync, readJsonSafeSync } from '../engine/fsx'
import * as paths from '../engine/paths'
import { run } from '../engine/proc'
import { readTelemetry } from '../workflow/session-store'
import { runnerBackoffFile } from './layout'
import { tryLock } from './lock'
import { MEMORY_RUNNER_DIR_PREFIX } from './spawn'

export interface ModelCall {
  model?: string
  maxOutputTokens: number
  /** The longest one harness CLI may take. */
  timeoutMs: number
  /** When the whole call ends, every harness tried included (ms since the epoch); no new harness starts after it. */
  deadlineMs?: number
}

export interface ModelAnswer {
  ok: boolean
  text: string
  error?: string
  /** No CLI can take a call now: none is installed or signed in. */
  unavailable?: boolean
  /** False when no model was reached at all (no CLI is there, or no time was left to start one). */
  asked?: false
}

export type ModelRunner = (prompt: string, opts: ModelCall) => Promise<ModelAnswer>

/** One harness CLI's time for one distillation: a reasoning model over a long session needs minutes, not seconds. */
export const RUNNER_TIMEOUT_MS = 300_000

/** The whole model call of one session, every harness tried included; it stays inside the finalizer's budget. */
export const RUNNER_DEADLINE_MS = 8 * 60_000

/** A harness is not started with less time than this left before the deadline: it could not answer anyway. */
export const RUNNER_MIN_TIME_MS = 45_000


export const MEMORY_RUNNER_ENV = 'BURACLE_MEMORY_RUNNER'

export const RUNNER_CHILD_ENV: Readonly<Record<string, string>> = {
  BURACLE_NO_CAPTURE: '1', BURACLE_NO_MEMORY: '1', BURACLE_NO_AUTOSTART: '1', BURACLE_NO_NOTIFY: '1',
  BURACLE_NO_DISTILL: '1', [MEMORY_RUNNER_ENV]: '1',
}

export const OPENCODE_RUNNER_AGENT = 'buracle-memory-runner'
const OPENCODE_RUNNER_AGENT_FILE = [
  '---',
  'description: "Buracle Stack\'s memory runner: answers one prompt with text only."',
  'mode: "primary"',
  'permissions:',
  '  - { action: "*", resource: "*", effect: "deny" }',
  '---',
  'Answer with text only. You have no tools.',
  '',
].join('\n')

export function runnerModelId(x: unknown): string | undefined {
  return typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/@#+[\]-]{0,159}$/.test(x) ? x : undefined
}

export function sessionModel(h: Harness, sid: string): string | undefined {
  try { return runnerModelId(readTelemetry(h, sid)?.modelId) } catch { return undefined }
}

// What `qwen --bare` of the 0.x line (read from 0.31.0) still offers a model; with these excluded it offers nothing.
const QWEN_BARE_TOOLS: readonly string[] = ['edit', 'write_file', 'notebook_edit', 'read_file', 'run_shell_command', 'get_goal', 'update_goal']

/** Qwen Code 1.x has other flags than 0.x, which refuses a flag it does not know. */
export function qwenIsModern(version: string | undefined): boolean {
  const major = Number.parseInt(version ?? '', 10)
  return Number.isFinite(major) && major >= 1
}

/** The version a CLI prints for `--version`; undefined when it prints none. */
export function cliVersion(bin: string): string | undefined {
  try {
    const r = Bun.spawnSync([bin, '--version'], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', env: { ...process.env }, timeout: 15_000 })
    return /\d+\.\d+\.\d+\S*/.exec(r.stdout.toString())?.[0]
  } catch { return undefined }
}

/**
 * The headless command line of a harness CLI. A harness whose print mode reads no stdin (`noStdinPrint`) gets the
 * prompt as the last argument from `harnessRunner`; every other one reads it on stdin. Codex runs at low reasoning
 * effort: a distillation is a summary, and the user's default effort can take longer than the runner's time. Qwen Code
 * spells its flags by `version` (`cliVersion`); without one it gets those of the stable line.
 */
export function runnerArgv(h: Harness, model?: string, version?: string): string[] {
  const m = runnerModelId(model)
  const withModel = m !== undefined ? ['--model', m] : []
  switch (h) {
    case 'claude': return ['claude', '-p', ...withModel, '--no-session-persistence', '--tools', '']
    case 'codex': return ['codex', 'exec', ...withModel, '-c', 'model_reasoning_effort="low"', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--color', 'never', '-']
    case 'opencode': return ['opencode', 'run', '--agent', OPENCODE_RUNNER_AGENT, ...withModel]
    case 'omp': return ['omp', '-p', ...withModel, '--no-session', '--no-tools', '--no-skills', '--no-rules', '--no-lsp', '--no-title']
    case 'qwen': return qwenIsModern(version)
      ? ['qwen', '-p', ...withModel, '--no-session-persistence', '--tools', '']
      : ['qwen', '--bare', '--exclude-tools', QWEN_BARE_TOOLS.join(','), '--chat-recording=false', ...withModel, '-p']
    case 'pi': return ['pi', '-p', ...withModel, '--no-session', '--no-tools', '--no-skills', '--no-extensions', '--no-mcp', '--no-prompt-templates', '--no-context-files']
    case 'agy': return ['agy', ...withModel, '--input-format', 'stream-json', '--output-format', 'stream-json', '--mode', 'plan', '--sandbox']
  }
}

/**
 * The variables that tie a process to the harness session it runs in. The runner's child is a session of its own: it
 * must not inherit its parent's session id (every harness's `sessionEnv`, and Buracle Stack's own), or the child's
 * hooks and the harness itself read it as the parent session.
 */
export function runnerChildEnv(cwd: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { BURACLE_SESSION_ID: undefined, BURACLE_HARNESS: undefined }
  for (const h of HARNESSES) for (const k of harnessProfile(h).sessionEnv) env[k] = undefined
  return { ...env, ...RUNNER_CHILD_ENV, PWD: cwd }
}

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g

/** A line that reports a failure, as harness CLIs word them. */
const ERROR_LINE = /\b(error|errors|failed|failure|fatal|denied|forbidden|unauthori[sz]ed|not logged in|log ?in|sign[ -]?in|auth\w*|quota|rate[ -]?limit\w*|exhausted|timed? ?out|refused|not found|invalid|unknown|unsupported|panic|killed|exception|abort\w*)\b/i

const DIAGNOSTIC_LINES = 3
const DIAGNOSTIC_LINE_MAX = 160
const DIAGNOSTIC_MAX = 300

/**
 * The reason a failed CLI gives, short enough to keep and show anywhere: the hold file is global, so `mem status` and
 * the doctor of every project read it. Lines the CLI echoed from the prompt are dropped (Codex prints the whole prompt
 * before its error), only lines that read as errors are kept, the last few, each clipped, then redacted. Empty when the
 * output says nothing of the kind: the caller names the exit code instead.
 */
export function runnerDiagnostic(output: string, prompt: string): string {
  const echoed = (line: string): boolean => line.length >= 6 && prompt.includes(line)
  const lines = output.replace(ANSI, '').split('\n').map(l => l.trim()).filter(l => l !== '' && !echoed(l) && ERROR_LINE.test(l))
  const kept = lines.slice(-DIAGNOSTIC_LINES).map(l => (l.length > DIAGNOSTIC_LINE_MAX ? `${l.slice(0, DIAGNOSTIC_LINE_MAX - 1)}…` : l))
  const text = kept.join('; ')
  return redact(text.length > DIAGNOSTIC_MAX ? `${text.slice(0, DIAGNOSTIC_MAX - 1)}…` : text).text
}

export const RUNNER_UNAVAILABLE_BACKOFF_MS = 6 * 3600_000
export const RUNNER_FAILED_BACKOFF_MS = 30 * 60_000
export const RUNNER_REFUSED_BACKOFF_MS = 7 * 86_400_000

type Backoff = Partial<Record<Harness, { until: number, why: string, model?: string }>>

function readBackoff(): Backoff {
  const r = readJsonSafeSync<Backoff>(runnerBackoffFile())
  return r.ok && r.value !== null && typeof r.value === 'object' && !Array.isArray(r.value) ? r.value : {}
}

function withBackoffLock<T>(fn: () => T): T | undefined {
  const lock = `${runnerBackoffFile()}.lock`
  for (let attempt = 0; attempt < 40; attempt++) {
    const release = tryLock(lock, 5_000)
    if (release !== undefined) {
      try { return fn() } finally { release() }
    }
    Bun.sleepSync(5)
  }
  return undefined
}

function writeBackoff(h: Harness, until: number, why: string, model?: string): void {
  try {
    withBackoffLock(() => {
      const b = readBackoff()
      b[h] = { until, why: why.slice(0, 200), ...(model !== undefined ? { model } : {}) }
      atomicWriteSync(runnerBackoffFile(), JSON.stringify(b) + '\n', { mode: 0o600 })
    })
  } catch {  }
}

/** The harness CLIs the memory's model call waits for right now, with the reason each one gave and when it is tried again. */
export function runnerHolds(nowMs: number): Array<{ harness: Harness, until: number, why: string }> {
  const b = readBackoff()
  const out: Array<{ harness: Harness, until: number, why: string }> = []
  for (const h of HARNESSES) {
    const e = b[h]
    if (e !== undefined && typeof e.until === 'number' && e.until > nowMs) out.push({ harness: h, until: e.until, why: typeof e.why === 'string' ? e.why : '' })
  }
  return out
}

export function markRunnerUnavailable(h: Harness, nowMs: number, why: string): void {
  writeBackoff(h, nowMs + RUNNER_UNAVAILABLE_BACKOFF_MS, why)
}

export function markRunnerFailed(h: Harness, nowMs: number, why: string, forGood = false, model?: string): void {
  if (forGood) writeBackoff(h, nowMs + RUNNER_REFUSED_BACKOFF_MS, why, model ?? '')
  else writeBackoff(h, nowMs + RUNNER_FAILED_BACKOFF_MS, why)
}

export function runnerUnavailable(h: Harness, nowMs: number, opts: { which?: (bin: string) => string | null, model?: string } = {}): string | undefined {
  const b = readBackoff()[h]
  const sameModel = b?.model === undefined || opts.model === undefined || b.model === opts.model
  if (b !== undefined && typeof b.until === 'number' && nowMs < b.until && sameModel) return typeof b.why === 'string' ? b.why : `${h} is not on PATH`
  const bin = runnerArgv(h)[0] as string
  if ((opts.which ?? onPath)(bin) === null) {
    const why = `${bin} is not on PATH`
    markRunnerUnavailable(h, nowMs, why)
    return why
  }
  return undefined
}

const PERMANENT_REFUSALS: readonly RegExp[] = [
  /free tier can only be used from within opencode/i,
  /\b(unknown|invalid|unsupported) model\b/i,
  /\bmodel\b[^.\n]{0,60}\b(not found|does not exist|is not available|not supported)\b/i,
]

export function runnerRefusesForGood(error: string): boolean {
  return PERMANENT_REFUSALS.some(re => re.test(error))
}

/** The CLI has no usable login: another try of the same CLI fails the same way until the user signs in again. */
const LOGIN_FAILURES: readonly RegExp[] = [
  /\bnot (logged|signed) in\b/i,
  /\bplease run \/?login\b/i,
  /\b(login|sign[ -]?in|authentication) (is )?required\b/i,
  /\bauthentication failed\b/i,
  /\bunauthori[sz]ed\b/i,
  /\binvalid (api key|x-api-key|token)\b/i,
  /\bno (api key|credentials) (found|configured|provided)\b/i,
  /\b(oauth )?token (has )?expired\b/i,
]

/**
 * What a failed harness CLI says about its next try. `login` and `refused` will fail again the same way, so the call
 * moves on to the next harness at once and this one waits hours (a login) or days (a refusal); `transient` (a time-out,
 * a kill, a network or server error) may answer on a later try.
 */
export type RunnerFailure = 'login' | 'refused' | 'transient'

export function runnerFailureKind(error: string): RunnerFailure {
  if (LOGIN_FAILURES.some(re => re.test(error))) return 'login'
  if (runnerRefusesForGood(error)) return 'refused'
  return 'transient'
}

function onPath(bin: string): string | null {
  return Bun.which(bin, { PATH: process.env['PATH'] ?? '' })
}

/** The prompt as one stream-json `user` event: one NDJSON line on stdin. */
export function streamJsonPrompt(prompt: string): string {
  return `${JSON.stringify({ event: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] } })}\n`
}

/** The answer of a stream-json run: its terminal `result` event (`status` SUCCESS and the `response` text), or its error. */
export function streamJsonResult(stdout: string): { ok: true, text: string } | { ok: false, error: string } {
  let result: Record<string, unknown> | undefined
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{')) continue
    try {
      const v = JSON.parse(line) as Record<string, unknown>
      if (v['event'] === 'result' && v['result'] !== null && typeof v['result'] === 'object') result = v['result'] as Record<string, unknown>
    } catch {  }
  }
  if (result === undefined) return { ok: false, error: 'error: the run ended without a result event' }
  if (result['status'] === 'SUCCESS' && typeof result['response'] === 'string') return { ok: true, text: result['response'] }
  return { ok: false, error: `error: ${typeof result['error'] === 'string' && result['error'] !== '' ? result['error'] : `status ${String(result['status'])}`}` }
}

const INTERRUPTS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const

/**
 * The CLI runs in a process group of its own, so that a hung one ends with everything it started; Ctrl-C has to be passed
 * on to it. This process then ends as the signal asks, once `cleanup` ran: no other harness is tried and nothing is written.
 */
async function untilInterrupted<T>(fn: (signal: AbortSignal) => Promise<T>, cleanup: () => void): Promise<T> {
  const stop = new AbortController()
  let code: number | undefined
  const end = (): never => { cleanup(); process.exit(code) }
  const handlers = Object.entries(INTERRUPTS).map(([s, c]) => [s as NodeJS.Signals, (): void => {
    if (code !== undefined) return
    code = c
    stop.abort()
    setTimeout(end, 3_000)
  }] as const)
  for (const [s, on] of handlers) process.on(s, on)
  try { return await fn(stop.signal) } finally {
    for (const [s, on] of handlers) process.removeListener(s, on)
    if (code !== undefined) end()
  }
}

export function harnessRunner(h: Harness): ModelRunner {
  return async (prompt, opts) => {
    let scratch: string | undefined
    const cleanup = (): void => { if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true }) }
    const bin = runnerArgv(h)[0] as string
    // A print mode that takes no stdin prompt is fed through its stream-json input: the prompt never sits in argv.
    const streamJson = harnessProfile(h).noStdinPrint === true
    if (onPath(bin) === null) {
      markRunnerUnavailable(h, Date.now(), `${bin} is not on PATH`)
      return { ok: false, text: '', error: `${h}: ${bin} is not on PATH`, unavailable: true }
    }
    try {
      let cwd = paths.home()
      if (h === 'opencode') {
        scratch = mkdtempSync(join(tmpdir(), MEMORY_RUNNER_DIR_PREFIX))
        mkdirSync(join(scratch, '.opencode', 'agents'), { recursive: true })
        writeFileSync(join(scratch, '.opencode', 'agents', `${OPENCODE_RUNNER_AGENT}.md`), OPENCODE_RUNNER_AGENT_FILE)
        cwd = scratch
      } else if (harnessProfile(h).runnerKeepsTools === true || streamJson) {
        // A CLI that keeps its tools gets an empty folder: nothing of the user's is in reach of a tool it calls.
        scratch = mkdtempSync(join(tmpdir(), MEMORY_RUNNER_DIR_PREFIX))
        cwd = scratch
      }
      const stdin = streamJson ? streamJsonPrompt(prompt) : prompt
      const r = await untilInterrupted(signal => run(runnerArgv(h, opts.model, h === 'qwen' ? cliVersion(bin) : undefined), { stdin, timeoutMs: opts.timeoutMs, cwd, env: runnerChildEnv(cwd), processGroup: true, reapGroup: true, signal }), cleanup)
      if (r.code === 127 && /not found/i.test(r.stderr)) {
        markRunnerUnavailable(h, Date.now(), `${bin} is not on PATH`)
        return { ok: false, text: '', error: `${h}: ${bin} is not on PATH`, unavailable: true }
      }
      if (r.timedOut) return { ok: false, text: '', error: `${h}: no answer within ${Math.round(opts.timeoutMs / 1000)} s` }
      const streamed = streamJson ? streamJsonResult(r.stdout) : undefined
      if (r.code !== 0 || (streamed !== undefined && !streamed.ok)) {
        const streamError = streamed !== undefined && !streamed.ok ? streamed.error : undefined
        const why = runnerDiagnostic(streamError ?? (r.stderr.trim() !== '' ? r.stderr : r.stdout), prompt)
        // A kill by a signal says nothing about the prompt: the exit code names it (128 + the signal).
        const signal = r.code > 128 && r.code < 160 ? `: killed by signal ${r.code - 128}` : ''
        return { ok: false, text: '', error: `${h}: ${why !== '' ? why : `exit ${r.code}${signal}`}` }
      }
      return { ok: true, text: streamed !== undefined ? streamed.text : r.stdout.replace(ANSI, '') }
    } catch (e) {
      return { ok: false, text: '', error: `${h}: ${e instanceof Error ? e.message : String(e)}` }
    } finally {
      cleanup()
    }
  }
}

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HARNESSES, type Harness } from '../core/events'
import { harnessProfile } from '../core/harness/index'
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

export interface ModelAnswer { ok: boolean, text: string, error?: string, unavailable?: boolean }

export type ModelRunner = (prompt: string, opts: ModelCall) => Promise<ModelAnswer>

/** One harness CLI's time for one distillation: a reasoning model over a long session needs minutes, not seconds. */
export const RUNNER_TIMEOUT_MS = 300_000

/** The whole model call of one session, every harness tried included; it stays inside the finalizer's budget. */
export const RUNNER_DEADLINE_MS = 8 * 60_000

/** A harness is not started with less time than this left before the deadline: it could not answer anyway. */
export const RUNNER_MIN_TIME_MS = 45_000

/** The longest prompt a harness that takes its prompt as an argument gets: one argument stays far below the OS limit. */
export const RUNNER_ARG_PROMPT_MAX = 100_000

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

/**
 * The headless command line of a harness CLI. A harness whose print mode reads no stdin (`noStdinPrint`) gets the
 * prompt as the last argument from `harnessRunner`; every other one reads it on stdin. Codex runs at low reasoning
 * effort: a distillation is a summary, and the user's default effort can take longer than the runner's time.
 */
export function runnerArgv(h: Harness, model?: string): string[] {
  const m = runnerModelId(model)
  const withModel = m !== undefined ? ['--model', m] : []
  switch (h) {
    case 'claude': return ['claude', '-p', ...withModel, '--no-session-persistence', '--tools', '']
    case 'codex': return ['codex', 'exec', ...withModel, '-c', 'model_reasoning_effort="low"', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--color', 'never', '-']
    case 'opencode': return ['opencode', 'run', '--agent', OPENCODE_RUNNER_AGENT, ...withModel]
    case 'omp': return ['omp', '-p', ...withModel, '--no-session', '--no-tools', '--no-skills', '--no-rules', '--no-lsp', '--no-title']
    case 'qwen': return ['qwen', '-p', ...withModel, '--no-session-persistence', '--tools', '']
    case 'pi': return ['pi', '-p', ...withModel, '--no-session', '--no-tools', '--no-skills', '--no-extensions', '--no-mcp', '--no-prompt-templates', '--no-context-files']
    case 'agy': return ['agy', ...withModel, '--disable-slash-commands', '-p']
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

/** The end of a failed CLI's output: a CLI that echoes its prompt first (Codex) prints the error last. */
export function runnerErrorText(output: string, max = 500): string {
  const lines = output.replace(ANSI, '').split('\n').map(l => l.trimEnd()).filter(l => l.trim() !== '')
  let text = ''
  for (let i = lines.length - 1; i >= 0; i--) {
    const next = text === '' ? (lines[i] as string) : `${lines[i] as string}\n${text}`
    if (next.length > max) return text === '' ? next.slice(-max).trim() : text
    text = next
  }
  return text.trim()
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

export function harnessRunner(h: Harness): ModelRunner {
  return async (prompt, opts) => {
    let scratch: string | undefined
    const bin = runnerArgv(h)[0] as string
    const asArgument = harnessProfile(h).noStdinPrint === true
    if (asArgument && prompt.length > RUNNER_ARG_PROMPT_MAX) return { ok: false, text: '', error: `${h}: the prompt is longer than its print mode takes as one argument`, unavailable: true }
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
      }
      const argv = asArgument ? [...runnerArgv(h, opts.model), prompt] : runnerArgv(h, opts.model)
      const r = await run(argv, { ...(asArgument ? {} : { stdin: prompt }), timeoutMs: opts.timeoutMs, cwd, env: runnerChildEnv(cwd) })
      if (r.code === 127 && /not found/i.test(r.stderr)) {
        markRunnerUnavailable(h, Date.now(), `${bin} is not on PATH`)
        return { ok: false, text: '', error: `${h}: ${bin} is not on PATH`, unavailable: true }
      }
      if (r.code !== 0) {
        const why = runnerErrorText(r.stderr.trim() !== '' ? r.stderr : r.stdout)
        if (r.timedOut) return { ok: false, text: '', error: `${h}: no answer within ${Math.round(opts.timeoutMs / 1000)} s` }
        // A kill by a signal says nothing about the prompt: the exit code names it (128 + the signal).
        const signal = r.code > 128 && r.code < 160 ? ` (exit ${r.code}: killed by signal ${r.code - 128})` : ''
        return { ok: false, text: '', error: `${h}: ${why !== '' ? `${why}${signal}` : `exit ${r.code}${signal !== '' ? `: killed by signal ${r.code - 128}` : ''}`}` }
      }
      return { ok: true, text: r.stdout.replace(ANSI, '') }
    } catch (e) {
      return { ok: false, text: '', error: `${h}: ${e instanceof Error ? e.message : String(e)}` }
    } finally {
      if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
    }
  }
}

import { readdirSync } from 'node:fs'
import type { MemoryRunnerSetting } from '../core/config'
import { HARNESSES, type Harness } from '../core/events'
import { harnessProfile } from '../core/harness/index'
import { HEADROOM, type Headroom } from '../core/memory/budgets'
import { WINDOW_MINUTES, type RateWindow } from '../core/status/model'
import { loadConfigSync } from '../engine/config'
import { log } from '../engine/log'
import * as paths from '../engine/paths'
import { currentUsageEntry, readUsageCache } from '../usage/cache'
import { readTelemetry } from '../workflow/session-store'
import { harnessRunner, markRunnerFailed, markRunnerUnavailable, RUNNER_MIN_TIME_MS, runnerFailureKind, runnerModelId, runnerUnavailable, type ModelAnswer, type ModelRunner } from './runner'
import { isMemoryRunnerDir } from './spawn'

export interface HarnessPick {
  harness: Harness
  model?: string
  used?: number
}

export interface HarnessHold {
  harness: Harness
  why: string
  kind: 'window' | 'cli'
  window?: string
  pct?: number
  until?: string
}

export interface ModelChoice {
  picks: HarnessPick[]
  held: HarnessHold[]
  /** The one harness the user lets run the memory's model (`memory.runners.harness`); no other is ever in the lists then. */
  chosen?: Harness
  /** What is wrong with the configuration: who may run the model is unknown, so nobody is asked until it is repaired. */
  broken?: string
}

export const RECENT_HARNESS_MS = 7 * 86_400_000

function runnerTelemetry(t: NonNullable<ReturnType<typeof readTelemetry>>): boolean {
  return t.runner === true || isMemoryRunnerDir(t.cwd)
}

function newestTelemetry(h: Harness): ReturnType<typeof readTelemetry> {
  let best: ReturnType<typeof readTelemetry> | undefined
  let sids: string[] = []
  try { sids = readdirSync(paths.sessionsDir(h)) } catch { return undefined }
  for (const sid of sids) {
    if (!paths.isValidSessionId(sid)) continue
    const t = readTelemetry(h, sid)
    if (t !== undefined && !runnerTelemetry(t) && (best === undefined || t.at > best.at)) best = t
  }
  return best
}

export function latestWindows(h?: Harness, nowMs: number = Date.now()): RateWindow[] {
  let best: { at: number, windows: RateWindow[] } | undefined
  const cache = readUsageCache()
  for (const one of h !== undefined ? [h] : HARNESSES) {
    const entry = currentUsageEntry(cache, one, nowMs)
    const cachedAt = entry !== undefined ? Date.parse(entry.computed_at) : Number.NaN
    if (entry !== undefined && Number.isFinite(cachedAt) && entry.windows.length > 0 && (!best || cachedAt > best.at)) best = { at: cachedAt, windows: entry.windows }
    let sids: string[] = []
    try { sids = readdirSync(paths.sessionsDir(one)) } catch { continue }
    for (const sid of sids) {
      if (!paths.isValidSessionId(sid)) continue
      const t = readTelemetry(one, sid)
      if (t?.windows && t.windows.length > 0 && (!best || t.at > best.at)) best = { at: t.at, windows: t.windows }
    }
  }
  return best !== undefined ? currentWindows(best.windows, best.at, nowMs) : []
}

export function currentWindows(windows: readonly RateWindow[], atMs: number, nowMs: number): RateWindow[] {
  return windows.filter(w => {
    if (w.resetsAt !== undefined) {
      const reset = Date.parse(w.resetsAt)
      if (Number.isFinite(reset)) return reset > nowMs
    }
    const minutes = windowMinutes(w)
    return minutes === undefined || nowMs - atMs <= minutes * 60_000
  })
}

function windowMinutes(w: RateWindow): number | undefined {
  return w.windowMinutes ?? WINDOW_MINUTES[w.label]
}

export function windowLimit(w: RateWindow, limits: Headroom = HEADROOM): number | undefined {
  const minutes = windowMinutes(w)
  if (minutes === undefined) return undefined
  return minutes <= 300 ? limits.max5hPct : limits.max7dPct
}

export function rateLimitWindow(windows: readonly RateWindow[], limits: Headroom = HEADROOM): RateWindow | undefined {
  return windows.find(w => {
    const limit = windowLimit(w, limits)
    return limit !== undefined && Number.isFinite(w.pct) && w.pct >= limit
  })
}

const WINDOW_NAMES: Readonly<Record<string, string>> = { '5h': '5-hour', '1d': '1-day', '7d': '7-day', '30d': '30-day', '365d': '365-day' }

export function rateLimitBlock(windows: readonly RateWindow[], limits: Headroom = HEADROOM): string | undefined {
  const w = rateLimitWindow(windows, limits)
  if (w === undefined) return undefined
  return `${WINDOW_NAMES[w.label] ?? w.label} window at ${w.pct}% (limit ${windowLimit(w, limits)}%)`
}

export function latestModel(h: Harness): string | undefined {
  try { return runnerModelId(newestTelemetry(h)?.modelId) } catch { return undefined }
}

export interface ChooseOptions {
  prefer?: Harness
  model?: string
  nowMs?: number
  checkCli?: boolean
  which?: (bin: string) => string | null
  /** `memory.runners.withTools`; read from the configuration when not given. */
  withTools?: boolean
}

export const RUNNER_KEEPS_TOOLS_WHY = 'its headless mode cannot turn its tools off, so it takes no memory model call; `memory.runners.withTools: true` allows it (read-only, sandboxed, tried last)'

/** `memory.runners.withTools` from the configuration; off when it cannot be read. */
export function runnersWithTools(): boolean {
  try { return loadConfigSync({ repoRoot: paths.repoRoot() }).config.memory.runners?.withTools === true } catch { return false }
}

/** The installed harness CLIs the memory's model call leaves out because they keep their tools and the config does not allow them. */
export function runnersLeftOut(opts: { withTools?: boolean, which?: (bin: string) => string | null } = {}): Harness[] {
  if (opts.withTools ?? runnersWithTools()) return []
  const which = opts.which ?? ((bin: string) => Bun.which(bin, { PATH: process.env['PATH'] ?? '' }))
  // With a harness chosen for the memory, no other one is a candidate, so none of them is "left out".
  const only = memoryRunnerSetting()
  return HARNESSES.filter(h => (only === 'auto' || h === only) && harnessProfile(h).runnerKeepsTools === true && which(harnessProfile(h).bin) !== null)
}

export function chooseHarnesses(opts: ChooseOptions = {}): ModelChoice {
  const now = opts.nowMs ?? Date.now()
  const picks: HarnessPick[] = []
  const held: HarnessHold[] = []
  const candidates: Harness[] = []
  if (opts.prefer !== undefined) candidates.push(opts.prefer)
  for (const h of HARNESSES) {
    if (candidates.includes(h)) continue
    const t = newestTelemetry(h)
    if (t !== undefined && now - t.at <= RECENT_HARNESS_MS) candidates.push(h)
  }
  const others: HarnessPick[] = []
  const last: HarnessPick[] = []
  const withTools = opts.withTools ?? runnersWithTools()
  for (const h of candidates) {
    // A CLI whose headless mode keeps its tools runs only when the user allows it, and after every other one.
    const keepsTools = harnessProfile(h).runnerKeepsTools === true
    if (keepsTools && !withTools) {
      held.push({ harness: h, why: `${h}: ${RUNNER_KEEPS_TOOLS_WHY}`, kind: 'cli' })
      continue
    }
    const windows = latestWindows(h, now)
    const w = rateLimitWindow(windows)
    if (w !== undefined) {
      held.push({ harness: h, why: `${h}: ${rateLimitBlock([w]) as string}`, kind: 'window', window: w.label, pct: w.pct, ...(w.resetsAt !== undefined ? { until: w.resetsAt } : {}) })
      continue
    }
    const model = h === opts.prefer ? runnerModelId(opts.model) ?? latestModel(h) : latestModel(h)
    if (opts.checkCli !== false) {
      const why = runnerUnavailable(h, now, { model: model ?? '', ...(opts.which !== undefined ? { which: opts.which } : {}) })
      if (why !== undefined) { held.push({ harness: h, why: `${h}: ${why}`, kind: 'cli' }); continue }
    }
    const used = windows.reduce<number | undefined>((m, x) => Number.isFinite(x.pct) ? Math.max(m ?? 0, x.pct) : m, undefined)
    const pick: HarnessPick = { harness: h, ...(model !== undefined ? { model } : {}), ...(used !== undefined ? { used } : {}) }
    if (keepsTools) last.push(pick)
    else if (h === opts.prefer) picks.push(pick)
    else others.push(pick)
  }
  others.sort((a, b) => (a.used ?? 101) - (b.used ?? 101) || HARNESSES.indexOf(a.harness) - HARNESSES.indexOf(b.harness))
  picks.push(...others, ...last)
  return { picks, held }
}

/** The problems of config.yaml that hide what the user chose for the memory's model calls. A problem in another section does not. */
const HIDES_THE_CHOICE = /^(?:invalid YAML|\(root\)|E[A-Z]+: |memory: |memory\.runners|memory\.dream)/

/**
 * What the user allows the memory's model calls. In a file that cannot be read the defaults stand, and they allow more
 * than the user may have: `broken` says so, and then no call is made.
 */
export function memoryPolicy(): { harness: MemoryRunnerSetting, dream: boolean, broken?: string } {
  try {
    const { config, errors, files } = loadConfigSync({ repoRoot: paths.repoRoot() })
    const broken = errors.find(e => e.startsWith(`${files.user}: `) && HIDES_THE_CHOICE.test(e.slice(files.user.length + 2)))
    return { harness: config.memory.runners?.harness ?? 'auto', dream: config.memory.dream !== false, ...(broken !== undefined ? { broken } : {}) }
  } catch (e) {
    return { harness: 'auto', dream: false, broken: e instanceof Error ? e.message : String(e) }
  }
}

/** `memory.runners.harness` from the configuration; `auto` when it cannot be read. */
export function memoryRunnerSetting(): MemoryRunnerSetting {
  return memoryPolicy().harness
}

/**
 * Who runs a model call of the memory. It follows `memory.runners.harness`: with a harness named there, that one or none,
 * because falling back would hand the user's work to a provider they did not choose. Other model work (the second opinion)
 * asks `chooseHarnesses` itself.
 */
export function chooseForMemory(opts: ChooseOptions & { setting?: MemoryRunnerSetting } = {}): ModelChoice {
  const { setting: given, ...rest } = opts
  const { harness, broken } = given !== undefined ? { harness: given, broken: undefined } : memoryPolicy()
  if (broken !== undefined) return { picks: [], held: [], broken }
  const setting = harness
  if (setting === 'auto') return chooseHarnesses(rest)
  const { model, prefer, ...others } = rest
  const c = chooseHarnesses({ ...others, prefer: setting, ...(prefer === setting && model !== undefined ? { model } : {}) })
  return { picks: c.picks.filter(p => p.harness === setting), held: c.held.filter(x => x.harness === setting), chosen: setting }
}

export function choiceWhy(c: ModelChoice): string {
  if (c.broken !== undefined) return `the memory calls no model until config.yaml is repaired: ${c.broken}`
  if (c.held.length > 0) {
    const why = c.held.map(h => h.why).join('; ')
    const until = choiceUntil(c)
    return c.chosen === undefined ? why : `${why}; the memory waits for ${c.chosen} (memory.runners.harness)${until !== undefined ? ` until ${until}` : ''}`
  }
  return 'no harness ran a session in the last week, so none can run the memory\'s model'
}

export function choiceSkip(c: ModelChoice): 'rate-limit' | 'runner-unavailable' | 'no-harness' {
  if (c.held.some(h => h.kind === 'window')) return 'rate-limit'
  return c.held.length > 0 || c.broken !== undefined ? 'runner-unavailable' : 'no-harness'
}

export function choiceHoldsRunner(c: ModelChoice): boolean {
  return c.picks.length === 0 && (c.broken !== undefined || c.held.some(h => h.kind === 'window'))
}

/** The call waits for something only the user can change (the harness they chose, a broken config.yaml): that is no failed try. */
export function choiceWaits(c: ModelChoice): boolean {
  return c.chosen !== undefined || c.broken !== undefined
}

export function choiceUntil(c: ModelChoice): string | undefined {
  return c.held.map(h => h.until).filter((u): u is string => u !== undefined).sort()[0]
}

export interface ChoiceRunnerDeps {
  harnessRunner?: (h: Harness) => ModelRunner
  nowMs?: () => number
  onNext?: (from: HarnessPick, error: string, to: HarnessPick | undefined) => void
}

export interface ChoiceRunner extends ModelRunner {
  current: HarnessPick | undefined
}

export function choiceRunner(choice: ModelChoice, deps: ChoiceRunnerDeps = {}): ChoiceRunner {
  const picks = [...choice.picks]
  const runners = deps.harnessRunner ?? harnessRunner
  const run = async (prompt: string, opts: Parameters<ModelRunner>[1]): Promise<ModelAnswer> => {
    const errors: string[] = []
    let unavailable = picks.length > 0
    let asked = false
    const now = deps.nowMs ?? Date.now
    for (let i = 0; i < picks.length; i++) {
      const pick = picks[i] as HarnessPick
      // The whole call has a deadline: a harness that cannot get its minimum time is not started.
      const left = opts.deadlineMs !== undefined ? opts.deadlineMs - now() : Number.POSITIVE_INFINITY
      if (left < RUNNER_MIN_TIME_MS) {
        errors.push(`${pick.harness}: not started, the model call's time is up`)
        unavailable = false
        break
      }
      run.current = pick
      const { model: _m, deadlineMs: _d, ...rest } = opts
      const out = await runners(pick.harness)(prompt, { ...rest, timeoutMs: Math.min(rest.timeoutMs, left), ...(pick.model !== undefined ? { model: pick.model } : {}) })
      if (out.ok) return out
      const error = out.error ?? `${pick.harness}: the model did not answer`
      errors.push(error)
      const kind = runnerFailureKind(error)
      // No login: the next harness takes the call, and this one waits like a missing CLI; no try of the session is spent.
      if (out.unavailable !== true && kind === 'login') markRunnerUnavailable(pick.harness, now(), error)
      else if (out.unavailable !== true) {
        unavailable = false
        asked = true
        markRunnerFailed(pick.harness, now(), error, kind === 'refused', pick.model)
      }
      const next = picks[i + 1]
      deps.onNext?.(pick, error, next)
      if (next !== undefined) log('info', 'memory: a harness CLI failed; the call moves to the next harness', { from: pick.harness, to: next.harness, error })
    }
    return { ok: false, text: '', error: errors.join('; ') || 'no harness can run the memory\'s model now', ...(unavailable ? { unavailable: true } : {}), ...(asked ? {} : { asked: false as const }) }
  }
  run.current = undefined as HarnessPick | undefined
  return run
}

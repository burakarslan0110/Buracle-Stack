import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dreamOn } from '../../src/memory/dream'
import { runnerBackoffFile } from '../../src/memory/layout'
import { chooseForMemory, chooseHarnesses, choiceHoldsRunner, choiceRunner, choiceSkip, choiceUntil, choiceWhy, latestModel, rateLimitBlock, RUNNER_KEEPS_TOOLS_WHY, runnersLeftOut } from '../../src/memory/model'
import { markRunnerFailed, RUNNER_FAILED_BACKOFF_MS, RUNNER_MIN_TIME_MS, RUNNER_REFUSED_BACKOFF_MS, RUNNER_UNAVAILABLE_BACKOFF_MS, runnerUnavailable, type ModelRunner } from '../../src/memory/runner'
import { MEMORY_RUNNER_DIR_PREFIX } from '../../src/memory/spawn'
import { writeUsageEntries } from '../../src/usage/cache'
import { writeTelemetry } from '../../src/workflow/session-store'
import { withEnv, withSandbox } from '../helpers/sandbox'

const SID = '0199a213-81c0-7800-8aa1-bbab2a035b10'
const SID2 = '0199a213-81c0-7800-8aa1-bbab2a035b11'
const SID3 = '0199a213-81c0-7800-8aa1-bbab2a035b12'
const onPath = () => '/usr/bin/x'

describe('the choice', () => {
  test('the preferred harness first with its model, then the harnesses used this week with the most room first; held ones with their reason', async () => {
    await withSandbox(async () => {
      const now = Date.now()
      writeTelemetry('codex', SID, { at: now - 60_000, modelId: 'gpt-6-luna', windows: [{ label: '5h', pct: 40 }, { label: '7d', pct: 60 }] })
      writeTelemetry('claude', SID2, { at: now - 120_000, modelId: 'claude-opus-5-5', windows: [{ label: '5h', pct: 10 }, { label: '7d', pct: 20 }] })
      writeTelemetry('omp', SID3, { at: now - 9 * 86_400_000, modelId: 'openai-codex/gpt-6-luna' })
      const free = chooseHarnesses({ nowMs: now, which: onPath })
      expect(free.picks).toEqual([{ harness: 'claude', model: 'claude-opus-5-5', used: 20 }, { harness: 'codex', model: 'gpt-6-luna', used: 60 }])
      expect(free.held).toEqual([])
      const own = chooseHarnesses({ prefer: 'codex', model: 'gpt-6-sol', nowMs: now, which: onPath })
      expect(own.picks.map(p => `${p.harness}:${p.model ?? 'default'}`)).toEqual(['codex:gpt-6-sol', 'claude:claude-opus-5-5'])
      expect(chooseHarnesses({ prefer: 'opencode', nowMs: now, which: onPath }).picks[0]).toEqual({ harness: 'opencode' })
      expect(latestModel('codex')).toBe('gpt-6-luna')
      expect(latestModel('opencode')).toBeUndefined()
      const weekReset = new Date(now + 4 * 3_600_000).toISOString()
      writeTelemetry('codex', SID, { at: now, modelId: 'gpt-6-luna', windows: [{ label: '7d', pct: 90, resetsAt: weekReset }] })
      const held = chooseHarnesses({ prefer: 'codex', nowMs: now, which: onPath })
      expect(held.picks.map(p => p.harness)).toEqual(['claude'])
      expect(held.held).toEqual([{ harness: 'codex', why: 'codex: 7-day window at 90% (limit 85%)', kind: 'window', window: '7d', pct: 90, until: weekReset }])
      expect(choiceUntil(held)).toBe(weekReset)
      writeTelemetry('claude', SID2, { at: now, modelId: 'claude-opus-5-5', windows: [{ label: '5h', pct: 80 }] })
      const all = chooseHarnesses({ prefer: 'codex', nowMs: now, which: onPath })
      expect(all.picks).toEqual([])
      expect(choiceSkip(all)).toBe('rate-limit')
      expect(choiceHoldsRunner(all)).toBe(true)
      expect(choiceWhy(all)).toBe('codex: 7-day window at 90% (limit 85%); claude: 5-hour window at 80% (limit 75%)')
    })
  })

  test('a harness the user chose is the only candidate: free, held, or not recently used, no other one ever takes the call', async () => {
    await withSandbox(async () => {
      const now = Date.now()
      writeTelemetry('codex', SID, { at: now, modelId: 'gpt-6-luna', windows: [{ label: '5h', pct: 10 }] })
      writeTelemetry('claude', SID2, { at: now, modelId: 'claude-opus-5-5', windows: [{ label: '5h', pct: 20 }] })
      const base = { nowMs: now, which: onPath }
      expect(chooseForMemory({ ...base, prefer: 'codex', model: 'gpt-6-sol', setting: 'auto' })).toEqual(chooseHarnesses({ ...base, prefer: 'codex', model: 'gpt-6-sol' }))
      // The session's model belongs to the session's harness, never to the chosen one.
      expect(chooseForMemory({ ...base, prefer: 'codex', model: 'gpt-6-sol', setting: 'claude' })).toEqual({ picks: [{ harness: 'claude', model: 'claude-opus-5-5', used: 20 }], held: [], chosen: 'claude' })
      expect(chooseForMemory({ ...base, prefer: 'codex', model: 'gpt-6-sol', setting: 'codex' }).picks).toEqual([{ harness: 'codex', model: 'gpt-6-sol', used: 10 }])
      expect(chooseForMemory({ ...base, setting: 'opencode' }).picks).toEqual([{ harness: 'opencode' }])
      const until = new Date(now + 3_600_000).toISOString()
      writeTelemetry('claude', SID2, { at: now, modelId: 'claude-opus-5-5', windows: [{ label: '5h', pct: 90, resetsAt: until }] })
      const held = chooseForMemory({ ...base, prefer: 'codex', setting: 'claude' })
      expect(held.picks).toEqual([])
      expect(held.held.map(x => x.harness)).toEqual(['claude'])
      expect(choiceWhy(held)).toBe(`claude: 5-hour window at 90% (limit 75%); the memory waits for claude (memory.runners.harness) until ${until}`)
      expect(chooseForMemory({ ...base, prefer: 'codex', setting: 'claude', which: () => null })).toMatchObject({ picks: [], held: [{ harness: 'claude' }] })
      // Naming a CLI that keeps its tools does not open the tools gate.
      expect(chooseForMemory({ ...base, setting: 'agy', withTools: false }).picks).toEqual([])
      expect(chooseForMemory({ ...base, setting: 'agy', withTools: true }).picks.map(p => p.harness)).toEqual(['agy'])
    })
  })

  test('the memory\'s own runner children make no harness a candidate and set no model: telemetry tagged runner, or written from a runner folder, is left out; its windows still count', async () => {
    await withSandbox(async () => {
      const now = Date.now()
      writeTelemetry('opencode', SID, { at: now - 60_000, modelId: 'opencode/big-pickle', cwd: `/tmp/${MEMORY_RUNNER_DIR_PREFIX}abc123` })
      writeTelemetry('codex', SID2, { at: now - 86_400_000, modelId: 'gpt-6-sol', cwd: '/srv/app' })
      const fiveReset = new Date(now + 4 * 3_600_000).toISOString()
      await withEnv({ BURACLE_MEMORY_RUNNER: '1' }, () => { writeTelemetry('codex', SID3, { at: now - 60_000, modelId: 'gpt-6-luna', windows: [{ label: '5h', pct: 90, resetsAt: fiveReset }] }) })
      expect(latestModel('opencode')).toBeUndefined()
      expect(latestModel('codex')).toBe('gpt-6-sol')
      const c = chooseHarnesses({ nowMs: now, which: onPath })
      expect(c.picks).toEqual([])
      expect(c.held).toEqual([{ harness: 'codex', why: 'codex: 5-hour window at 90% (limit 75%)', kind: 'window', window: '5h', pct: 90, until: fiveReset }])
      expect(chooseHarnesses({ prefer: 'opencode', nowMs: now, which: onPath }).picks).toEqual([{ harness: 'opencode' }])
    })
  })

  test('every window counts: a day, a month or a year at the 7-day share holds a harness like the week; a window of unknown length holds nothing', async () => {
    await withSandbox(async () => {
      const now = Date.now()
      const dayReset = new Date(now + 6 * 3_600_000).toISOString()
      writeTelemetry('codex', SID, { at: now - 60_000, modelId: 'gpt-6-luna', windows: [{ label: '5h', pct: 10 }, { label: '1d', pct: 86, resetsAt: dayReset }] })
      writeTelemetry('omp', SID2, { at: now - 60_000, modelId: 'openai-codex/gpt-6-luna', windows: [{ label: '30d', pct: 90, windowMinutes: 43_200 }] })
      writeTelemetry('claude', SID3, { at: now - 60_000, modelId: 'claude-opus-5-5', windows: [{ label: 'credits', pct: 100 }, { label: '7d', pct: 20 }] })
      const c = chooseHarnesses({ nowMs: now, which: onPath })
      expect(c.picks).toEqual([{ harness: 'claude', model: 'claude-opus-5-5', used: 100 }])
      expect(c.held).toEqual([
        { harness: 'codex', why: 'codex: 1-day window at 86% (limit 85%)', kind: 'window', window: '1d', pct: 86, until: dayReset },
        { harness: 'omp', why: 'omp: 30-day window at 90% (limit 85%)', kind: 'window', window: '30d', pct: 90 },
      ])
      expect(rateLimitBlock([{ label: 'five', pct: 76, windowMinutes: 300 }])).toBe('five window at 76% (limit 75%)')
      expect(rateLimitBlock([{ label: '1d', pct: 84 }])).toBeUndefined()
    })
  })

  test('the usage cache is a source of windows too: omp, which reports its windows there only, is held by them; the newer report wins', async () => {
    await withSandbox(async () => {
      const now = Date.now()
      const entry = (h: 'omp' | 'codex', atMs: number, windows: Array<{ label: string, pct: number }>) => ({ harness: h, computed_at: new Date(atMs).toISOString(), windows })
      writeTelemetry('omp', SID, { at: now - 60_000, modelId: 'openai-codex/gpt-6-luna' })
      writeTelemetry('codex', SID2, { at: now - 60_000, modelId: 'gpt-6-luna', windows: [{ label: '5h', pct: 20 }] })
      writeUsageEntries([entry('omp', now - 30_000, [{ label: '5h', pct: 90 }]), entry('codex', now - 120_000, [{ label: '5h', pct: 99 }])], now)
      const c = chooseHarnesses({ nowMs: now, which: onPath })
      expect(c.picks).toEqual([{ harness: 'codex', model: 'gpt-6-luna', used: 20 }])
      expect(c.held).toEqual([{ harness: 'omp', why: 'omp: 5-hour window at 90% (limit 75%)', kind: 'window', window: '5h', pct: 90 }])
    })
  })

  test('a CLI that is not on PATH holds its harness (runner-unavailable); without a candidate at all the skip is no-harness', async () => {
    await withSandbox(async () => {
      const now = Date.now()
      expect(chooseHarnesses({ nowMs: now })).toEqual({ picks: [], held: [] })
      expect(choiceSkip({ picks: [], held: [] })).toBe('no-harness')
      expect(choiceWhy({ picks: [], held: [] })).toContain('no harness ran a session')
      const c = chooseHarnesses({ prefer: 'codex', nowMs: now, which: () => null })
      expect(c.picks).toEqual([])
      expect(c.held).toEqual([{ harness: 'codex', why: 'codex: codex is not on PATH', kind: 'cli' }])
      expect(choiceSkip(c)).toBe('runner-unavailable')
      expect(choiceHoldsRunner(c)).toBe(false)
      expect(runnerUnavailable('codex', now + 3600_000, { which: onPath })).toContain('not on PATH')
      expect(chooseHarnesses({ prefer: 'codex', nowMs: now, checkCli: false }).picks).toEqual([{ harness: 'codex' }])
    })
  })
})

describe('the runner over a choice', () => {
  const answer = (text: string): ModelRunner => async () => ({ ok: true, text })
  const failing = (error: string, unavailable = false): ModelRunner => async () => ({ ok: false, text: '', error, ...(unavailable ? { unavailable: true } : {}) })

  test('the first harness that answers wins, with its own model; a failed CLI moves the call on and waits a while', async () => {
    await withSandbox(async () => {
      const now = Date.now()
      const calls: string[] = []
      const runners: Record<string, ModelRunner> = {
        codex: async (_p, o) => { calls.push(`codex:${o.model ?? '-'}`); return { ok: false, text: '', error: 'codex: stream disconnected before completion' } },
        claude: async (_p, o) => { calls.push(`claude:${o.model ?? '-'}`); return { ok: true, text: 'OK' } },
      }
      const choice = { picks: [{ harness: 'codex' as const, model: 'gpt-6-luna' }, { harness: 'claude' as const, model: 'claude-opus-5-5' }], held: [] }
      const moved: string[] = []
      const run = choiceRunner(choice, { harnessRunner: h => runners[h] as ModelRunner, nowMs: () => now, onNext: (from, error, to) => moved.push(`${from.harness}->${to?.harness ?? 'none'}: ${error}`) })
      expect(await run('p', { model: 'ignored', maxOutputTokens: 10, timeoutMs: 1000 })).toEqual({ ok: true, text: 'OK' })
      expect(calls).toEqual(['codex:gpt-6-luna', 'claude:claude-opus-5-5'])
      expect(run.current).toEqual({ harness: 'claude', model: 'claude-opus-5-5' })
      expect(moved).toEqual(['codex->claude: codex: stream disconnected before completion'])
      expect(runnerUnavailable('codex', now + 60_000, { which: onPath })).toBe('codex: stream disconnected before completion')
      expect(runnerUnavailable('codex', now + RUNNER_FAILED_BACKOFF_MS + 1, { which: onPath })).toBeUndefined()
      const refused = choiceRunner({ picks: [{ harness: 'omp', model: 'x' }], held: [] }, { harnessRunner: () => failing('omp: unknown model x'), nowMs: () => now })
      expect((await refused('p', { maxOutputTokens: 10, timeoutMs: 1000 })).ok).toBe(false)
      expect(runnerUnavailable('omp', now + RUNNER_FAILED_BACKOFF_MS + 1, { which: onPath })).toBe('omp: unknown model x')
      expect(runnerUnavailable('omp', now + RUNNER_FAILED_BACKOFF_MS + 1, { which: onPath, model: 'x' })).toBe('omp: unknown model x')
      expect(runnerUnavailable('omp', now + RUNNER_FAILED_BACKOFF_MS + 1, { which: onPath, model: 'y' })).toBeUndefined()
      expect(runnerUnavailable('omp', now + RUNNER_REFUSED_BACKOFF_MS + 1, { which: onPath, model: 'x' })).toBeUndefined()
      writeTelemetry('omp', SID3, { at: now, modelId: 'x' })
      expect(chooseHarnesses({ nowMs: now + 3600_000, which: onPath }).held).toEqual([{ harness: 'omp', why: 'omp: omp: unknown model x', kind: 'cli' }])
      writeTelemetry('omp', SID3, { at: now + 1, modelId: 'y' })
      expect(chooseHarnesses({ nowMs: now + 3600_000, which: onPath }).picks).toEqual([{ harness: 'omp', model: 'y' }])
    })
  })

  test('the back-off file is written under a lock: a stale lock left by a dead process never blocks a mark, and marks for two harnesses both survive', async () => {
    await withSandbox(async () => {
      const now = Date.now()
      const lock = `${runnerBackoffFile()}.lock`
      mkdirSync(join(lock, '..'), { recursive: true })
      writeFileSync(lock, JSON.stringify({ pid: 2_000_000_000, at: new Date(now - 60_000).toISOString(), token: 't' }))
      const old = new Date(now - 60_000)
      utimesSync(lock, old, old)
      markRunnerFailed('codex', now, 'codex: not logged in')
      markRunnerFailed('omp', now, 'omp: unknown model x', true, 'x')
      expect(runnerUnavailable('codex', now + 60_000, { which: onPath })).toBe('codex: not logged in')
      expect(runnerUnavailable('omp', now + 60_000, { which: onPath, model: 'x' })).toBe('omp: unknown model x')
      expect(existsSync(lock)).toBe(false)
    })
  })

  test('every pick failing joins the errors; only missing CLIs make the answer unavailable; no pick answers at once', async () => {
    await withSandbox(async () => {
      const both = choiceRunner({ picks: [{ harness: 'codex' }, { harness: 'claude' }], held: [] }, { harnessRunner: h => failing(`${h}: down`), nowMs: Date.now })
      expect(await both('p', { maxOutputTokens: 10, timeoutMs: 1000 })).toEqual({ ok: false, text: '', error: 'codex: down; claude: down' })
      const missing = choiceRunner({ picks: [{ harness: 'codex' }], held: [] }, { harnessRunner: () => failing('codex: codex is not on PATH', true), nowMs: Date.now })
      expect(await missing('p', { maxOutputTokens: 10, timeoutMs: 1000 })).toMatchObject({ ok: false, unavailable: true })
      const none = choiceRunner({ picks: [], held: [] }, { harnessRunner: () => answer('never') })
      expect(await none('p', { maxOutputTokens: 10, timeoutMs: 1000 })).toEqual({ ok: false, text: '', error: 'no harness can run the memory\'s model now', asked: false })
    })
  })

  test('a CLI with no login moves the call on and waits hours like a missing CLI; signed out everywhere, the answer is unavailable (no try spent)', async () => {
    await withSandbox(async () => {
      const now = Date.now()
      const runners: Record<string, ModelRunner> = { claude: failing('claude: Not logged in · Please run /login'), codex: answer('OK') }
      const run = choiceRunner({ picks: [{ harness: 'claude' }, { harness: 'codex' }], held: [] }, { harnessRunner: h => runners[h] as ModelRunner, nowMs: () => now })
      expect(await run('p', { maxOutputTokens: 10, timeoutMs: 1000 })).toEqual({ ok: true, text: 'OK' })
      expect(runnerUnavailable('claude', now + RUNNER_FAILED_BACKOFF_MS + 1, { which: onPath })).toBe('claude: Not logged in · Please run /login')
      expect(runnerUnavailable('claude', now + RUNNER_UNAVAILABLE_BACKOFF_MS + 1, { which: onPath })).toBeUndefined()
      const alone = choiceRunner({ picks: [{ harness: 'qwen' }], held: [] }, { harnessRunner: () => failing('qwen: authentication required'), nowMs: () => now })
      expect(await alone('p', { maxOutputTokens: 10, timeoutMs: 1000 })).toMatchObject({ ok: false, unavailable: true })
    })
  })

  test('a CLI that keeps its tools (AGY) takes no call unless memory.runners.withTools allows it, and then goes last, even for its own session', async () => {
    await withSandbox(async () => {
      const now = Date.now()
      writeTelemetry('codex', SID, { at: now, modelId: 'gpt-6-luna' })
      const off = chooseHarnesses({ prefer: 'agy', nowMs: now, which: onPath, withTools: false })
      expect(off.picks.map(p => p.harness)).toEqual(['codex'])
      expect(off.held).toEqual([{ harness: 'agy', why: `agy: ${RUNNER_KEEPS_TOOLS_WHY}`, kind: 'cli' }])
      const on = chooseHarnesses({ prefer: 'agy', nowMs: now, which: onPath, withTools: true })
      expect(on.picks.map(p => p.harness)).toEqual(['codex', 'agy'])
      expect(runnersLeftOut({ withTools: false, which: onPath })).toEqual(['agy'])
      expect(runnersLeftOut({ withTools: true, which: onPath })).toEqual([])
    })
  })

  test('the whole call has a deadline: each CLI gets at most the time left, and none starts without its minimum time', async () => {
    await withSandbox(async () => {
      let clock = 1_000_000
      const given: number[] = []
      const slow: ModelRunner = async (_p, o) => { given.push(o.timeoutMs); clock += o.timeoutMs; return { ok: false, text: '', error: 'x: no answer' } }
      const run = choiceRunner({ picks: [{ harness: 'codex' }, { harness: 'claude' }, { harness: 'omp' }], held: [] }, { harnessRunner: () => slow, nowMs: () => clock })
      const out = await run('p', { maxOutputTokens: 10, timeoutMs: 300_000, deadlineMs: clock + 300_000 + RUNNER_MIN_TIME_MS + 10_000 })
      expect(given).toEqual([300_000, RUNNER_MIN_TIME_MS + 10_000])
      expect(out.ok).toBe(false)
      expect(out.error).toContain('omp: not started, the model call\'s time is up')
    })
  })

  test('a config.yaml that hides the user\'s choice stops every call and the dream; a problem elsewhere does not', async () => {
    await withSandbox(async ({ buracleHome }) => {
      const now = Date.now()
      writeTelemetry('codex', SID, { at: now, modelId: 'gpt-6-luna' })
      mkdirSync(buracleHome, { recursive: true })
      const chosen = 'memory:\n  runners:\n    harness: claude\n  dream: false\n'
      const pick = (yaml: string) => {
        writeFileSync(join(buracleHome, 'config.yaml'), yaml)
        return chooseForMemory({ nowMs: now, which: onPath, prefer: 'codex' })
      }
      for (const yaml of [`${chosen}  exclude: [`, '- a\n', 'memory: 3\n', 'memory:\n  runners:\n    harness: clod\n', 'memory:\n  runners:\n    harnes: claude\n', 'memory:\n  dream: "no"\n']) {
        const c = pick(yaml)
        expect({ yaml, picks: c.picks, dream: dreamOn(), holds: choiceHoldsRunner(c), skip: choiceSkip(c) }).toEqual({ yaml, picks: [], dream: false, holds: true, skip: 'runner-unavailable' })
        expect(choiceWhy(c)).toContain('calls no model until config.yaml is repaired')
      }
      for (const yaml of ['', 'nonsense: 1\n', 'memory:\n  nonsense: 1\n']) {
        expect(pick(yaml).picks.map(p => p.harness)).toEqual(['codex'])
        expect(dreamOn()).toBe(true)
      }
      expect(pick(`${chosen}nonsense: 1\n`)).toMatchObject({ picks: [{ harness: 'claude' }], chosen: 'claude' })
    })
  })
})

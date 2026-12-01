import { describe, expect, test } from 'bun:test'
import { claudeStatusPayload, effectiveStatusCommand, isBuracleStatusCommand, stackStatusText } from '../../../src/core/status/agents'
import { readClaudePayload } from '../../../src/usage/bar'

describe('the mod\'s status line helpers', () => {
  test('the statusLine command: local over project over user; an unparsable file is skipped', () => {
    const s = (command: string) => JSON.stringify({ statusLine: { type: 'command', command } })
    expect(effectiveStatusCommand([s('orca-wrapper'), undefined, '{ broken'])).toBe('orca-wrapper')
    expect(effectiveStatusCommand([s('orca-wrapper'), s('/h/.buracle/bin/buracle statusline claude')])).toBe('/h/.buracle/bin/buracle statusline claude')
    expect(effectiveStatusCommand([JSON.stringify({ model: 'opus' })])).toBeUndefined()
    expect(isBuracleStatusCommand('"/h/.buracle/bin/buracle" statusline claude')).toBe(true)
    expect(isBuracleStatusCommand('orca-wrapper')).toBe(false)
  })

  test('Buracle Stack\'s rows go under the foreign text, cut at maxRows', () => {
    expect(stackStatusText('orca: main\n', 'a\nb\n', 5)).toBe('orca: main\na\nb')
    expect(stackStatusText(null, 'a\nb', 5)).toBe('a\nb')
    expect(stackStatusText('', 'a\nb', 5)).toBe('a\nb')
    expect(stackStatusText('x\ny', 'a\nb', 3)).toBe('x\ny\na')
  })

  test('the payload built from mod facts reads back as Claude Code\'s statusLine JSON does', () => {
    const payload = claudeStatusPayload({
      sessionId: 'sess-1', cwd: '/w/app', projectDir: '/w', model: 'claude-opus-5-5', version: '2.1.333',
      context: { tokens: 50_000, window: 200_000, percent: 25 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 40, resetsAt: '2026-11-01T14:00:00.000Z' }, { kind: 'seven_day', percentUsed: 12 }],
      costUsd: 1.5,
    })
    const p = readClaudePayload(payload, '/fallback')
    expect(p).toMatchObject({ sessionId: 'sess-1', cwd: '/w/app', projectDir: '/w', modelId: 'claude-opus-5-5', version: '2.1.333', costUsd: 1.5, hasRateLimits: true })
    expect(p.ctx).toEqual({ pct: 25, tokens: 50_000, window: 200_000 })
    expect(p.windows).toEqual([
      { pct: 40, label: '5h', windowMinutes: 300, resetsAt: '2026-11-01T14:00:00.000Z' },
      { pct: 12, label: '7d', windowMinutes: 10080 },
    ])
  })
})

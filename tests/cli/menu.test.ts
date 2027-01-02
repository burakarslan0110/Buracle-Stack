import { describe, expect, test } from 'bun:test'
import { menuFits, runMenu, updateSummary } from '../../src/cli/menu'
import type { Key } from '../../src/cli/ui/keys'
import { makeStyle } from '../../src/cli/ui/style'
import type { Terminal } from '../../src/cli/ui/terminal'
import { UPDATE_KINDS, type UpdatesCache } from '../../src/engine/update/updates-cache'

function fakeTerminal(keys: Key[]) {
  const events: string[] = []
  const frames: string[][] = []
  const terminal: Terminal = {
    size: () => ({ columns: 80, rows: 24 }),
    draw: lines => { frames.push(lines) },
    nextKey: async () => keys.shift() ?? 'ctrl-c',
    onResize: () => {  },
    close: () => { events.push('close') },
  }
  return { terminal, events, frames }
}

const plain = makeStyle(0, { unicode: false })

describe('the main menu', () => {
  test('it shows the choices and the waiting updates; Enter closes the menu, runs the selected command and returns its exit code', async () => {
    const f = fakeTerminal(['up', 'down', 'enter'])
    const code = await runMenu({ terminal: f.terminal, version: '0.5.0', summary: { updates: 2, failed: 0, checkedAt: '3 min ago' }, style: plain, run: async argv => { f.events.push(`run ${argv.join(' ')}`); return 2 } })
    expect(code).toBe(2)
    expect(f.events).toEqual(['close', 'run update'])
    expect(f.frames[0]?.join('\n')).toContain('2 updates waiting - last check 3 min ago')
    expect(f.frames[0]?.join('\n')).toContain('> u  Update')
    expect(f.frames[1]?.join('\n')).toContain('> i  Install or repair')
    expect(f.frames.at(-1)?.join('\n')).toContain('> u  Update')
  })

  test('a resize while the menu waits for a key stays in force after the key', async () => {
    const f = fakeTerminal([])
    let size = { columns: 80, rows: 24 }
    let resized = (): void => {  }
    const keys: Key[] = ['down', 'escape']
    const terminal: Terminal = {
      ...f.terminal,
      size: () => size,
      onResize: on => { resized = on },
      nextKey: async () => {
        await Promise.resolve()
        if (size.columns === 80) { size = { columns: 40, rows: 10 }; resized() }
        return keys.shift() ?? 'ctrl-c'
      },
    }
    await runMenu({ terminal, version: '0.5.0', style: plain, run: async () => 0 })
    expect(f.frames.map(l => l.length)).toEqual([24, 10, 10])
  })

  test('the saved check becomes the status: counts, age, and whether some parts were never checked', () => {
    const now = Date.parse('2026-10-10T12:00:00.000Z')
    const cache: UpdatesCache = { v: 1, checked_at: '2026-10-10T11:55:00.000Z', kinds: ['tools'], items: [], held: [], errors: [{ kind: 'tools', id: 'jq', error: 'x' }] }
    expect(updateSummary(undefined, UPDATE_KINDS, now)).toEqual({ updates: 0, failed: 0 })
    expect(updateSummary(cache, UPDATE_KINDS, now)).toEqual({ updates: 0, failed: 1, checkedAt: '5 min ago', partial: true })
    expect(updateSummary({ ...cache, kinds: [...UPDATE_KINDS], errors: [], checked_at: 'x' }, UPDATE_KINDS, now)).toEqual({ updates: 0, failed: 0, partial: false })
  })

  test('a failed update check shows as failed', async () => {
    const f = fakeTerminal(['escape'])
    await runMenu({ terminal: f.terminal, version: '0.5.0', summary: { updates: 0, failed: 2, checkedAt: '3 min ago' }, style: plain, run: async () => 0 })
    expect(f.frames[0]?.join('\n')).toContain('! 2 update checks failed - last check 3 min ago')
  })

  test('q, Escape and Ctrl-C quit with 0 and run nothing; the terminal comes back', async () => {
    for (const key of [{ char: 'q' }, 'escape', 'ctrl-c'] as const) {
      const f = fakeTerminal([key])
      expect(await runMenu({ terminal: f.terminal, version: '0.5.0', style: plain, run: async () => { f.events.push('run'); return 1 } })).toBe(0)
      expect(f.events).toEqual(['close'])
    }
  })

  test('it opens only with a terminal on both ends, no --json, a TERM that is not dumb and at least 40 by 10', () => {
    const ok = { stdinTTY: true, stdoutTTY: true, json: false, term: 'xterm-256color', columns: 40, rows: 10 }
    expect(menuFits(ok)).toBe(true)
    for (const over of [{ stdinTTY: false }, { stdoutTTY: false }, { json: true }, { term: 'dumb' }, { columns: 39 }, { rows: 9 }, { columns: undefined }]) expect(menuFits({ ...ok, ...over })).toBe(false)
  })
})

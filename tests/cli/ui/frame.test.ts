import { describe, expect, test } from 'bun:test'
import { clean, commandHeader, footerLine, headerKind, headerLines, screenHeader, sectionHeading, statusLine, type Summary } from '../../../src/cli/ui/frame'
import { initialMenu, renderMenu } from '../../../src/cli/ui/menu'
import { progressSteps } from '../../../src/cli/ui/steps'
import { ICON, LOGO, makeStyle, stripAnsi, visibleWidth, type Style } from '../../../src/cli/ui/style'

const color = makeStyle(3, { unicode: true })
const plain = makeStyle(0, { unicode: false })
const NO_CHECK: Summary = { updates: 0, failed: 0 }
const head = (st: Style, columns: number, rows: number, summary: Summary = NO_CHECK): string[] =>
  headerLines(st, { version: '0.8.0', columns, rows, summary }).map(stripAnsi)
const STATUS = '  ℹ Updates not checked yet'

describe('header sizes', () => {
  test('the size depends only on the terminal size and the color level', () => {
    expect(headerKind(96, 20, 3)).toBe('logo')
    expect(headerKind(120, 40, 1)).toBe('logo')
    expect(headerKind(95, 20, 3)).toBe('icon')
    expect(headerKind(96, 19, 3)).toBe('icon')
    expect(headerKind(40, 18, 2)).toBe('icon')
    expect(headerKind(120, 17, 3)).toBe('side')
    expect(headerKind(40, 10, 1)).toBe('side')
    expect(headerKind(35, 10, 3)).toBe('wordmark')
    expect(headerKind(80, 6, 3)).toBe('wordmark')
    expect(headerKind(120, 40, 0)).toBe('wordmark')
  })

  test('the full logo at 96 by 20 and up: the logo rows, the version with the tagline when it fits, then the status', () => {
    expect(head(color, 96, 20)).toEqual(['', ...LOGO.map(l => `  ${l}`.trimEnd()), '  v0.8.0  ·  One engineering setup, one memory, every coding agent', '', STATUS, ''])
    expect(head(color, 120, 40)[7]).toBe('  v0.8.0  ·  One engineering setup, one memory, every coding agent')
  })

  test('the icon with the name, the version and the tagline beside it at 43 to 95 columns', () => {
    for (const columns of [43, 54, 95]) {
      const raw = headerLines(color, { version: '0.8.0', columns, rows: 20, summary: NO_CHECK })
      const lines = raw.map(stripAnsi)
      expect(lines).toHaveLength(10)
      expect(lines.slice(1, 7).map(l => l.slice(0, 10).trimEnd())).toEqual(ICON.map(l => `  ${l}`.trimEnd()))
      expect(lines[3]?.slice(13)).toBe('buracle stack')
      expect(lines[4]?.slice(13)).toBe('v0.8.0')
      expect(lines.slice(5, 7).map(l => l.slice(13)).join(' ').trim()).toBe('One engineering setup, one memory, every coding agent')
      expect(lines.slice(7)).toEqual(['', STATUS, ''])
      for (const l of raw) expect(visibleWidth(l)).toBeLessThanOrEqual(columns - 1)
    }
  })

  test('with color the logo or its icon is there at every size the menu opens at', () => {
    for (const level of [1, 2, 3] as const) for (let columns = 40; columns <= 130; columns++) for (let rows = 10; rows <= 40; rows++) {
      expect(headerKind(columns, rows, level)).not.toBe('wordmark')
    }
  })

  test('without color the one-line wordmark, with fewer empty lines in a low window', () => {
    const title = '  buracle stack v0.8.0 - One engineering setup, one memory, every coding agent'
    const status = '  i Updates not checked yet'
    expect(head(plain, 80, 16)).toEqual(['', title, '', status, ''])
    expect(head(plain, 80, 12)).toEqual([title, status, ''])
    expect(head(plain, 80, 11)).toEqual([title, status])
    expect(head(plain, 40, 10)).toEqual(['  buracle stack v0.8.0', status])
  })

  test('at color level 0 the header is the wordmark line with no escape code, no Unicode symbol and no block', () => {
    for (const [columns, rows] of [[120, 40], [55, 20], [50, 20], [40, 10]] as const) {
      const out = headerLines(plain, { version: '0.8.0', columns, rows, summary: { updates: 1, failed: 2, checkedAt: '5 min ago' } }).join('\n')
      expect(out).not.toContain('\u001b')
      expect(out).toMatch(/^[\n\x20-\x7e]*$/)
      expect(out).toContain('buracle stack v0.8.0')
    }
    expect(head(plain, 120, 40, { updates: 1, failed: 2, checkedAt: '5 min ago' })).toEqual(['', '  buracle stack v0.8.0 - One engineering setup, one memory, every coding agent', '', '  ! 1 update waiting - 2 update checks failed - last check 5 min ago', ''])
  })
  test('every header line fits the width at every size from 40 by 10, and external text is sanitized', () => {
    const odd: Summary = { updates: 12, failed: 3, checkedAt: '48\u001b]0;owned\u0007 min ago' }
    for (const st of [plain, makeStyle(1), makeStyle(2), color]) {
      for (const [columns, rows] of [[40, 10], [42, 18], [43, 20], [50, 12], [54, 20], [55, 20], [62, 20], [63, 20], [80, 24], [100, 30], [120, 40]] as const) {
        const lines = headerLines(st, { version: '0.8.0\u001b[2J', columns, rows, summary: odd })
        for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(columns - 1)
        expect(lines.join('\n').replace(/\u001b\[[0-9;]*m/g, '')).not.toContain('\u001b')
      }
    }
  })
})

describe('status line', () => {
  const status = (summary: Summary, width = 79) => stripAnsi(statusLine(plain, summary, width))
  test('what the saved update check found and when it ran; the line never claims that the install is healthy', () => {
    expect(status(NO_CHECK)).toBe('  i Updates not checked yet')
    expect(status({ updates: 0, failed: 0, checkedAt: '5 min ago' })).toBe('  + No updates waiting - last check 5 min ago')
    expect(status({ updates: 1, failed: 0, checkedAt: 'just now' })).toBe('  i 1 update waiting - last check just now')
    expect(status({ updates: 2, failed: 1, checkedAt: '5 min ago' })).toBe('  ! 2 updates waiting - 1 update check failed - last check 5 min ago')
    expect(status({ updates: 2, failed: 0 })).toBe('  i 2 updates waiting')
  })

  test('a failed check never reads as no updates', () => {
    expect(status({ updates: 0, failed: 2, checkedAt: '5 min ago' })).toBe('  ! 2 update checks failed - last check 5 min ago')
  })

  test('a check of some parts only is not "no updates"', () => {
    expect(status({ updates: 0, failed: 0, checkedAt: 'just now', partial: true })).toBe('  i Updates not fully checked yet - last check just now')
    expect(status({ updates: 0, failed: 0, checkedAt: '48 min ago', partial: true }, 39)).toBe('  i Updates not fully checked yet')
    expect(status({ updates: 1, failed: 0, checkedAt: 'just now', partial: true })).toBe('  i 1 update waiting - last check just now')
  })

  test('at 40 columns an old check keeps its age, and a failure goes before the age', () => {
    expect(status({ updates: 0, failed: 0, checkedAt: '48 min ago' }, 39)).toBe('  + No updates - last check 48 min ago')
    expect(status({ updates: 12, failed: 0, checkedAt: '31 d ago' }, 39)).toBe('  i 12 updates - last check 31 d ago')
    expect(status({ updates: 12, failed: 2, checkedAt: '31 d ago' }, 39)).toBe('  ! 12 updates - 2 update checks failed')
    expect(status({ updates: 10, failed: 10, checkedAt: '31 d ago' }, 39)).toBe('  ! 10 updates - 10 checks failed')
  })
})

describe('key-hint footer', () => {
  const hints = [{ key: '↑↓', word: 'move', drop: 2 }, { key: 'enter', word: 'choose' }, { key: 'o', word: 'full output', drop: 1 }, { key: 'q', word: 'quit' }]
  test('key and word pairs joined by a middle dot, at the shared margin', () => {
    expect(stripAnsi(footerLine(color, hints, 79))).toBe('  ↑↓ move · enter choose · o full output · q quit')
  })

  test('hints drop in their order until the line fits, and the line never gets wider than the width', () => {
    expect(stripAnsi(footerLine(color, hints, 34))).toBe('  ↑↓ move · enter choose · q quit')
    expect(stripAnsi(footerLine(color, hints, 26))).toBe('  enter choose · q quit')
    for (const w of [1, 5, 10, 20, 40]) expect(visibleWidth(footerLine(color, hints, w))).toBeLessThanOrEqual(w)
  })
})

describe('the screens the menu opens', () => {
  const top = (st: Style, columns: number, rows: number) => screenHeader(st, '0.8.0', 'update', { columns, rows }).map(stripAnsi)

  test('they start with the logo of the menu at the same place, then the version and the command', () => {
    expect(top(color, 120, 30)).toEqual(['', ...LOGO.map(l => `  ${l}`.trimEnd()), '  v0.8.0  ·  update'])
    expect(top(color, 120, 30).slice(0, 7)).toEqual(head(color, 120, 30).slice(0, 7))
    for (const [columns, rows] of [[80, 24], [40, 18], [80, 12], [40, 10]] as const) {
      const lines = top(color, columns, rows)
      expect(lines.slice(-6).map(l => l.slice(0, 10).trimEnd())).toEqual(ICON.map(l => `  ${l}`.trimEnd()))
      expect(lines.at(-4)?.slice(13)).toBe('buracle stack')
      expect(lines.at(-3)?.slice(13)).toBe('v0.8.0  ·  update')
    }
  })

  test('the logo never moves between the menu and the screen of a choice, at every size the menu opens at', () => {
    const row = (lines: readonly string[]) => lines.findIndex(l => stripAnsi(l).startsWith('  ██'))
    for (let rows = 10; rows <= 32; rows++) for (const columns of [40, 60, 80, 95, 96, 120]) {
      const menu = renderMenu(color, initialMenu('0.8.0', NO_CHECK, { columns, rows }))
      const screen = screenHeader(color, '0.8.0', 'update', { columns, rows })
      expect(row(screen)).toBe(row(menu))
      const art = headerKind(columns, rows, 3) === 'logo' ? 94 : 10
      const cells = (lines: readonly string[]) => lines.slice(row(lines), row(lines) + 6).map(l => stripAnsi(l).slice(0, art).trimEnd())
      expect(cells(screen)).toEqual(cells(menu))
    }
  })

  test('with stderr redirected the header goes to the terminal on stdout, with the logo as well', () => {
    const was = { NO_COLOR: process.env['NO_COLOR'], FORCE_COLOR: process.env['FORCE_COLOR'], TERM: process.env['TERM'] }
    delete process.env['NO_COLOR']
    delete process.env['FORCE_COLOR']
    process.env['TERM'] = 'xterm-256color'
    try {
      const out: string[] = []
      const err: string[] = []
      const io = { stdout: { isTTY: true, columns: 80, rows: 24, write: (s: string) => { out.push(s) } }, stderr: { write: (s: string) => { err.push(s) } }, flags: { json: false, verbose: false } }
      progressSteps(io, false).title('update')
      expect(stripAnsi(out.join(''))).toContain(`${ICON[2]}   buracle stack\n`)
      expect(err).toEqual([])
    } finally {
      for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  })

  test('without color they start with the one line of text; every line fits and external text is sanitized', () => {
    expect(top(plain, 120, 30)).toEqual(['', '  buracle stack v0.8.0 · update'])
    for (const st of [plain, color]) for (const columns of [10, 30, 40, 96, 120]) for (const rows of [5, 10, 24]) {
      const lines = screenHeader(st, '0.8.0\u001b[2J', 'up\u001b[3Jdate', { columns, rows })
      for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(columns - 1)
      expect(lines.join('\n').replace(/\u001b\[[0-9;]*m/g, '')).not.toContain('\u001b')
    }
  })
})

describe('command output', () => {
  test('one header line: the wordmark, the version and the command name', () => {
    expect(stripAnsi(commandHeader(color, '0.8.0', 'doctor'))).toBe('  ◉ buracle stack v0.8.0 · doctor')
    expect(commandHeader(plain, '0.8.0', 'install preview')).toBe('  buracle stack v0.8.0 · install preview')
    expect(commandHeader(plain, '0.8.0\u001b[2J', 'x')).not.toContain('\u001b')
  })

  test('a section heading starts at the shared margin and fits the width, at most 72 columns', () => {
    expect(stripAnsi(sectionHeading(color, 'Harnesses', 79))).toBe(`  ── Harnesses ${'─'.repeat(72 - 2 - 2 - 1 - 9 - 1)}`)
    expect(sectionHeading(plain, 'Result', 39)).toBe(`  -- Result ${'-'.repeat(39 - 2 - 2 - 1 - 6 - 1)}`)
    for (const w of [8, 20, 39, 72, 120]) expect(visibleWidth(sectionHeading(color, 'MCP servers', w))).toBeLessThanOrEqual(Math.min(w, 72))
  })
})

describe('clean', () => {
  test('control characters, escape sequences and bidi controls never pass; surrounding space goes', () => {
    expect(clean(undefined)).toBe('')
    const out = clean('  a\u001b[2Jb\u202ec  ')
    expect(out).not.toMatch(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/)
    expect(out.startsWith('a') && out.endsWith('bc')).toBe(true)
    expect(clean('İstanbul ılık')).toBe('İstanbul ılık')
  })
})

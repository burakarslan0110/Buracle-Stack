import { describe, expect, test } from 'bun:test'
import type { Key } from '../../../src/cli/ui/keys'
import { initialMenu, MENU, menuStep, renderMenu, type MenuView } from '../../../src/cli/ui/menu'
import { headerLines } from '../../../src/cli/ui/frame'
import { ICON, LOGO, makeStyle, stripAnsi, visibleWidth, type ColorLevel } from '../../../src/cli/ui/style'

const plain = makeStyle(0, { unicode: false })
const color = makeStyle(3, { unicode: true })
const style = (level: ColorLevel) => makeStyle(level, { unicode: level > 0 })

const NO_CHECK = { updates: 0, failed: 0 }
const menu = (columns: number, rows: number, summary: MenuView['summary'] = NO_CHECK): MenuView => initialMenu('0.5.0', summary, { columns, rows })
const shown = (st = plain, v: MenuView = menu(80, 24)) => renderMenu(st, v).map(l => stripAnsi(l))
const press = (v: MenuView, ...keys: Key[]): MenuView => keys.reduce((acc, k) => menuStep(acc, k).view, v)
const ch = (c: string): Key => ({ char: c })

const ITEMS_80 = [
  '  > i  Install or repair  set up your agents, or repair them',
  '    u  Update             find new versions and apply them',
  '    d  Health check       check every part and show the fixes',
  '    m  Memory             open the Console in your browser',
  '    q  Quit',
]
const HINT = '  ↑↓ move · enter choose · q quit'
const PLAIN_HINT = '  Up/Down move - enter choose - q quit'

describe('main menu frames', () => {
  test('80 by 24 at color level 0: the title, the status, every choice with what it does, and the key hints', () => {
    expect(renderMenu(plain, menu(80, 24))).toEqual([
      '',
      '  buracle stack v0.5.0 - One engineering setup, one memory, every coding agent',
      '',
      '  i Updates not checked yet',
      '',
      ...ITEMS_80,
      ...Array<string>(13).fill(''),
      PLAIN_HINT,
    ])
  })

  test('with color and room, the pixel logo stands on top with the version and the tagline under it', () => {
    const lines = shown(color, menu(96, 24))
    expect(lines.slice(1, 7)).toEqual(LOGO.map(l => `  ${l}`.trimEnd()))
    expect(lines[7]).toBe('  v0.5.0  ·  One engineering setup, one memory, every coding agent')
    expect(lines.slice(11, 16)).toEqual(ITEMS_80.map(l => l.replace('  > ', '  ❯ ')))
    expect(lines).toHaveLength(24)
    expect(lines.at(-1)).toBe(HINT)
  })

  test('below 96 columns the icon stands for the logo; descriptions that do not all fit move under the list, for the selected choice only', () => {
    const v = menu(54, 20)
    const lines = shown(color, v)
    expect(lines.slice(1, 7).map(l => l.slice(0, 10).trimEnd())).toEqual(ICON.map(l => `  ${l}`.trimEnd()))
    expect(lines.join('\n')).toContain('buracle')
    expect(lines.slice(10, 15)).toEqual(['  ❯ i  Install or repair', '    u  Update', '    d  Health check', '    m  Memory', '    q  Quit'])
    expect(lines.at(-4)).toBe('  set up your agents, or repair them')
    expect(shown(color, press(v, 'down')).at(-4)).toBe('  find new versions and apply them')
    expect(shown(color, press(v, 'end')).at(-4)).toBe('')
  })

  test('a low window keeps the logo: its icon stands beside the name and the choices', () => {
    const icon = ICON.map(l => `  ${l}`)
    const beside = (...texts: string[]) => icon.map((l, i) => `${l}   ${texts[i]}`)
    const STATUS = '  ℹ Updates not checked yet'
    const WIDE = beside('buracle stack v0.5.0', ...ITEMS_80.map(l => l.slice(2).replace('> ', '❯ ')))
    expect(shown(color, menu(80, 12))).toEqual(['', ...WIDE, '', STATUS, '', '', HINT])
    expect(shown(color, menu(80, 10))).toEqual([...WIDE, '', STATUS, '', HINT])
    expect(shown(color, menu(80, 7))).toEqual([...WIDE, HINT])
    expect(shown(color, menu(40, 10))).toEqual([
      ...beside('buracle stack v0.5.0', '❯ i  Install or repair', '  u  Update', '  d  Health check', '  m  Memory', '  q  Quit'),
      '', STATUS, '  set up your agents, or repair them', HINT,
    ])
  })

  test('with color the logo or its icon is on the screen at every size the menu opens at', () => {
    for (const rows of [10, 11, 12, 15, 17, 18, 19, 20, 24, 40]) for (const columns of [40, 42, 43, 60, 80, 95, 96, 120]) {
      const text = shown(color, menu(columns, rows)).join('\n')
      for (const row of ICON) expect(text).toContain(row.trimEnd())
      for (const item of MENU) expect(text).toContain(`${item.key}  ${item.label}`)
    }
  })

  test('below 40 by 10, after a resize, only the list stays when nothing else fits', () => {
    expect(shown(color, menu(80, 6))).toEqual([...ITEMS_80.map(l => l.replace('  > ', '  ❯ ')), HINT])
    expect(shown(plain, { ...menu(80, 4), selected: 4 })).toEqual([...ITEMS_80.slice(2, 4), '  > q  Quit', PLAIN_HINT])
  })

  test('at 40 by 10 every choice shows its key and its whole description', () => {
    MENU.forEach((item, selected) => {
      const lines = shown(color, { ...menu(40, 10), selected })
      expect(lines[1 + selected]?.slice(13)).toBe(`❯ ${item.key}  ${item.label}`)
      expect(lines[8]).toBe(item.does === '' ? '' : `  ${item.does}`)
    })
  })

  test('it opens on Update when updates wait, else on the first choice', () => {
    expect(menu(80, 24).selected).toBe(0)
    expect(MENU[menu(80, 24, { updates: 1, failed: 0, checkedAt: 'just now' }).selected]?.id).toBe('update')
    expect(menu(80, 24, { updates: 0, failed: 2, checkedAt: 'just now' }).selected).toBe(0)
  })

  test('the menu starts with the shared header lines of its size and color level', () => {
    for (const level of [0, 1, 2, 3] as const) {
      for (const [columns, rows] of [[40, 18], [42, 18], [43, 20], [54, 20], [55, 20], [80, 24], [100, 30], [120, 40]] as const) {
        const v = menu(columns, rows, { updates: 2, failed: 1, checkedAt: '5 min ago' })
        const header = headerLines(style(level), v)
        expect(renderMenu(style(level), v).slice(0, header.length)).toEqual(header)
      }
    }
  })

  test('every line fits the width and the frame never has more lines than the terminal', () => {
    for (const level of [0, 1, 2, 3] as const) {
      for (const [columns, rows] of [[120, 40], [100, 30], [80, 24], [55, 20], [54, 20], [50, 12], [43, 18], [42, 18], [40, 10], [30, 8], [20, 6], [12, 4], [1, 1]] as const) {
        for (const v of [menu(columns, rows), press(menu(columns, rows, { updates: 12, failed: 3, checkedAt: '48 min ago' }), 'end')]) {
          const lines = renderMenu(style(level), v)
          expect(lines.length).toBe(rows)
          for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(columns)
        }
      }
    }
    expect(renderMenu(plain, menu(80, 0))).toEqual([])
  })
})

describe('main menu text safety', () => {
  test('external text is sanitized: no escape sequence other than the style\'s own SGR reaches the screen', () => {
    const v = initialMenu('0.5.0\u001b[2J', { updates: 1, failed: 0, checkedAt: '5\u001b]0;owned\u0007 min' }, { columns: 100, rows: 30 })
    for (const lines of [renderMenu(color, v), renderMenu(color, { ...v, columns: 50 })]) {
      const out = lines.join('\n')
      expect(out).toMatch(/\u001b\[[0-9;]*m/)
      const rest = out.replace(/\u001b\[[0-9;]*m/g, '')
      expect(rest).not.toContain('\u001b')
      expect(rest).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/)
    }
  })

  test('color level 0 writes printable ASCII only, from 40 by 10 up', () => {
    for (const v of [menu(100, 30), press(menu(100, 30, { updates: 1, failed: 1, checkedAt: '31 d ago' }), 'down'), menu(50, 20), ...MENU.map((_, selected) => ({ ...menu(40, 10), selected }))]) {
      const out = renderMenu(plain, v).join('\n')
      expect(out).toMatch(/^[\n\x20-\x7e]*$/)
    }
  })
})

describe('main menu keys', () => {
  test('up, down, k and j move by one choice and go around at the ends; Home, End, g and G jump', () => {
    const v = menu(80, 24)
    expect(press(v, 'down').selected).toBe(1)
    expect(press(v, ch('j'), ch('j'), ch('k')).selected).toBe(1)
    expect(press(v, 'up').selected).toBe(MENU.length - 1)
    expect(press(v, 'end').selected).toBe(MENU.length - 1)
    expect(press(v, 'end', 'down').selected).toBe(0)
    expect(press(v, ch('G'), ch('g')).selected).toBe(0)
    expect(press(v, 'pagedown', 'pageup').selected).toBe(0)
  })

  test('Enter runs the selected choice: the commands and quit', () => {
    const enterAt = (n: number) => menuStep({ ...menu(80, 24), selected: n }, 'enter').action
    expect([0, 1, 2, 3, 4].map(enterAt)).toEqual([
      { kind: 'run', argv: ['install'] },
      { kind: 'run', argv: ['update'] },
      { kind: 'run', argv: ['doctor'] },
      { kind: 'run', argv: ['mem', 'ui', '--open'] },
      { kind: 'quit' },
    ])
  })

  test('the letter keys select their choice and run it', () => {
    const v = menu(80, 24)
    for (const [key, argv, at] of [['i', ['install'], 0], ['u', ['update'], 1], ['d', ['doctor'], 2], ['m', ['mem', 'ui', '--open'], 3]] as const) {
      const step = menuStep(v, ch(key))
      expect(step.action).toEqual({ kind: 'run', argv: [...argv] })
      expect(step.view.selected).toBe(at)
    }
    expect(menuStep(v, ch('v')).action).toBeUndefined()
    expect(menuStep(v, ch('c')).action).toBeUndefined()
    expect(menuStep(v, 'left').action).toBeUndefined()
  })

  test('q, Escape and Ctrl-C quit; an action never shares the menu\'s own argv', () => {
    const v = menu(80, 24)
    for (const k of [ch('q'), 'escape', 'ctrl-c'] as const) expect(menuStep(v, k).action).toEqual({ kind: 'quit' })
    const step = menuStep(v, 'enter')
    if (step.action?.kind === 'run') step.action.argv.push('--yes')
    expect(menuStep(v, 'enter').action).toEqual({ kind: 'run', argv: ['install'] })
  })
})

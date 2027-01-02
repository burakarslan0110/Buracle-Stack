import { sanitizeText, textWidth, truncateToWidth } from '../../core/status/format'
import type { ColorLevel, Style } from './style'
import { ICON, paintLogo, padEnd, PRODUCT_WORD, stripAnsi, TAGLINE, visibleWidth, wordmark } from './style'

// One frame for every screen of the interactive CLI: the logo header (the whole logo, or its icon) with the status line
// under it, the screen's own lines, and one key-hint line at the bottom. Every screen at one terminal size and color
// level shows the same header lines, so moving between screens never moves the logo.

export const MARGIN = '  '

/**
 * What the header's status line tells, all from the saved update check: waiting updates, checks that failed, the age of
 * the last check, and whether some parts were never checked.
 */
export interface Summary { updates: number; failed: number; checkedAt?: string; partial?: boolean }

export type HeaderKind = 'logo' | 'icon' | 'side' | 'wordmark'

export interface HeaderView { version: string; columns: number; rows: number; summary: Summary }

export interface Hint { key: string; word: string; drop?: number; shrink?: boolean } // drop: the order in which hints go when the line is too narrow; shrink: this word is cut before the line is

const LOGO_MIN = { columns: 96, rows: 20 } as const // the 92-column logo, its margin and room to spare
const ICON_MIN = { columns: 30, rows: 18 } as const // the icon over the list and its description
const SIDE_MIN = { columns: 36, rows: 7 } as const // the icon with the list beside it
/** In a low window the menu starts with an empty line from this height; the screens it opens do the same. */
export const SIDE_GAP_ROWS = 12
const ICON_WIDTH = 8
const ICON_GAP = '   '
/** The column where text beside the icon starts. */
export const BESIDE_ICON = MARGIN.length + ICON_WIDTH + ICON_GAP.length
const BIDI_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/gu

// Every value that comes from outside goes through here before it reaches the screen.
export function clean(s: string | undefined): string {
  return s === undefined ? '' : sanitizeText(s).replace(BIDI_CONTROLS, '').trim()
}

// Lines are built to fit; this only guards the corner cases (a terminal narrower than the fixed parts).
export function fitLine(line: string, width: number): string {
  return visibleWidth(line) <= width ? line : truncateToWidth(stripAnsi(line), width)
}

/**
 * The header for a terminal: the full logo, the icon with the name beside it, or in a low window the icon with the
 * screen's own lines beside it. The logo is there at every size the menu opens at; one line of text stands for it only
 * without color (plain text) and in a window too small for the icon.
 */
export function headerKind(columns: number, rows: number, level: ColorLevel): HeaderKind {
  if (level === 0) return 'wordmark'
  if (columns >= LOGO_MIN.columns && rows >= LOGO_MIN.rows) return 'logo'
  if (columns >= ICON_MIN.columns && rows >= ICON_MIN.rows) return 'icon'
  return columns >= SIDE_MIN.columns && rows >= SIDE_MIN.rows ? 'side' : 'wordmark'
}

function wrapWords(text: string, width: number, maxLines: number): string[] | undefined {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    if (line === '') line = word
    else if (textWidth(line) + 1 + textWidth(word) <= width) line = `${line} ${word}`
    else { lines.push(line); line = word }
  }
  lines.push(line)
  return lines.length <= maxLines && lines.every(l => textWidth(l) <= width) ? lines : undefined
}

function titleLine(st: Style, version: string, width: number): string {
  const head = `${MARGIN}${st.level === 0 ? st.bold(PRODUCT_WORD) : wordmark(st)}${version === '' ? '' : ` ${st.muted(`v${version}`)}`}`
  const full = `${head}${st.muted(` ${st.sym.sep} ${TAGLINE}`)}`
  return visibleWidth(full) <= width ? full : head
}

/**
 * One line under the logo: what the saved update check lists and when the last check ran. The menu runs no check of its
 * own, so the line never speaks for the health of the install. A check can cover some parts only (an install checks the
 * tools alone), so the time is "last check", and nothing found in a partial check is not "no updates". On a narrow line
 * the words get shorter first, then the time goes.
 */
export function statusLine(st: Style, summary: Summary, width: number): string {
  const { updates, failed } = summary
  const checked = clean(summary.checkedAt)
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const sep = st.muted(` ${st.sym.sep} `)
  const line = (sym: string, ...parts: string[]) => `${MARGIN}${sym} ${parts.filter(p => p !== '').join(sep)}`
  const when = checked === '' ? '' : st.muted(`last check ${checked}`)
  const fit = (...lines: string[]): string => lines.find(l => visibleWidth(l) <= width) ?? lines.at(-1) ?? ''
  const info = st.accent(st.sym.info)
  if (updates === 0 && failed === 0) {
    if (checked === '') return line(info, 'Updates not checked yet')
    if (summary.partial === true) return fit(line(info, 'Updates not fully checked yet', when), line(info, 'Updates not fully checked yet'))
    const ok = st.ok(st.sym.ok)
    return fit(line(ok, 'No updates waiting', when), line(ok, 'No updates', when), line(ok, 'No updates waiting'))
  }
  const sym = failed > 0 ? st.warn(st.sym.warn) : info
  const long = updates === 0 ? '' : st.accent(count(updates, 'update waiting', 'updates waiting'))
  const short = updates === 0 ? '' : st.accent(count(updates, 'update', 'updates'))
  const failures = failed === 0 ? '' : st.warn(count(failed, 'update check failed', 'update checks failed'))
  const failuresShort = failed === 0 ? '' : st.warn(count(failed, 'check failed', 'checks failed'))
  return fit(line(sym, long, failures, when), line(sym, short, failures, when), line(sym, long, failures), line(sym, short, failures), line(sym, short, failuresShort))
}

function logoLines(st: Style, metas: readonly string[], width: number): string[] {
  const meta = metas.find(m => textWidth(MARGIN + m) <= width) ?? ''
  return [...paintLogo(st).map(l => `${MARGIN}${l}`), `${MARGIN}${st.muted(meta)}`]
}

/** The icon's six lines with a text beside each. */
export function besideIcon(st: Style, texts: readonly string[]): string[] {
  return paintLogo(st, ICON).map((l, i) => {
    const text = texts[i] ?? ''
    return text === '' ? `${MARGIN}${l}` : `${MARGIN}${padEnd(l, ICON_WIDTH)}${ICON_GAP}${text}`
  })
}

/** The name and the version as the line beside the icon writes them. */
export function nameLine(st: Style, version: string): string {
  const v = clean(version)
  return `${st.bold(st.gradient(PRODUCT_WORD))}${v === '' ? '' : ` ${st.muted(`v${v}`)}`}`
}

function iconLines(st: Style, version: string, width: number): string[] {
  const tagline = wrapWords(TAGLINE, width - BESIDE_ICON, 2) ?? []
  return besideIcon(st, ['', '', st.bold(st.gradient(PRODUCT_WORD)), st.muted(`v${version}`), ...tagline.map(l => st.muted(l))])
}

/**
 * The header over the menu: the logo in the size `headerKind` picks, then the status line. It depends only on the size,
 * the color level and the data. In a low window ('side') the menu puts its list beside the icon itself.
 */
export function headerLines(st: Style, view: HeaderView): string[] {
  const width = Math.max(0, view.columns - 1)
  const version = clean(view.version)
  const status = statusLine(st, view.summary, width)
  const lines = ((): string[] => {
    switch (headerKind(view.columns, view.rows, st.level)) {
      case 'logo': return ['', ...logoLines(st, [`v${version}  ${st.sym.sep}  ${TAGLINE}`, `v${version}`], width), '', status, '']
      case 'side':
      case 'icon': return ['', ...iconLines(st, version, width), '', status, '']
      case 'wordmark': {
        const title = titleLine(st, version, width)
        if (view.rows >= 16) return ['', title, '', status, '']
        return view.rows >= 12 ? [title, status, ''] : [title, status]
      }
    }
  })()
  return lines.map(l => fitLine(l, width))
}

/**
 * The top of a screen the menu opens (install, update, doctor, the memory): the same logo at the same place as in the
 * menu, with the version and the command. Without color it is the one line of `commandHeader`.
 */
export function screenHeader(st: Style, version: string, command: string, size: { columns: number; rows: number }): string[] {
  const width = Math.max(0, size.columns - 1)
  const meta = `v${clean(version)}  ${st.sym.sep}  ${clean(command)}`
  const lines = ((): string[] => {
    switch (headerKind(size.columns, size.rows, st.level)) {
      case 'logo': return ['', ...logoLines(st, [meta], width)]
      case 'icon':
      case 'side': return [...(size.rows >= SIDE_GAP_ROWS ? [''] : []), ...besideIcon(st, ['', '', st.bold(st.gradient(PRODUCT_WORD)), st.muted(meta)])]
      case 'wordmark': return ['', commandHeader(st, version, command)]
    }
  })()
  return lines.map(l => fitLine(l, width))
}

/** The first line of a command's output in a terminal: the wordmark, the version and the command. */
export function commandHeader(st: Style, version: string, command: string): string {
  const v = clean(version)
  return `${MARGIN}${st.level === 0 ? st.bold(PRODUCT_WORD) : wordmark(st)}${v === '' ? '' : ` ${st.muted(`v${v}`)}`}${st.muted(` · ${clean(command)}`)}`
}

/** A section title over the rows of one group in command output. */
export function sectionHeading(st: Style, title: string, width: number): string {
  const total = Math.min(width, 72)
  const rest = Math.max(2, total - MARGIN.length - 2 - 1 - textWidth(title) - 1)
  return fitLine(`${MARGIN}${st.muted(st.sym.line.repeat(2))} ${st.bold(st.accent(title))} ${st.muted(st.sym.line.repeat(rest))}`, width)
}

/** The key hints of a screen as `key word` pairs; hints go in their `drop` order until the line fits the width. */
export function footerLine(st: Style, hints: readonly Hint[], width: number): string {
  const sep = ` ${st.sym.sep} `
  const widthOf = (hs: readonly Hint[]) =>
    MARGIN.length + hs.reduce((n, h) => n + textWidth(h.key) + (h.word === '' ? 0 : 1 + textWidth(h.word)), 0) + sep.length * Math.max(0, hs.length - 1)
  let shown = [...hints]
  const orders = [...new Set(hints.map(h => h.drop).filter((d): d is number => d !== undefined))].sort((a, b) => a - b)
  for (const order of orders) {
    if (widthOf(shown) <= width) break
    shown = shown.filter(h => h.drop !== order)
  }
  const over = widthOf(shown) - width
  if (over > 0) shown = shown.map(h => (h.shrink === true ? { ...h, word: truncateToWidth(h.word, Math.max(0, textWidth(h.word) - over)) } : h))
  const line = MARGIN + shown.map(h => (h.word === '' ? h.key : `${h.key} ${st.muted(h.word)}`)).join(st.muted(sep))
  return fitLine(line, width)
}

import { formatPct, formatTokens, gauge, sanitizeText, stripEmoji, textWidth, truncateToWidth } from './format'
import type { Segment, StatusLayout } from './model'
import { renderAnsi } from './render'

/** The context thresholds the Claude Code layout uses (canonical/statusline.yaml) when no layout is at hand, as in the mod. */
export const DEFAULT_STATUS_THRESHOLDS: StatusLayout['thresholds'] = { ctxWarn: 75, ctxCrit: 90 }

function record(x: unknown): Record<string, unknown> {
  return x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {}
}

/**
 * One subagent's row body: name, model and effort, the context gauge, a status that is not `running`,
 * then the task's description where room is left. `agent` is a subagentStatusLine task or Claude Code's
 * AgentInfo (both name the fields alike). ANSI styled, cut to `cols`.
 */
export function agentRowText(agent: unknown, thresholds: StatusLayout['thresholds'], cols: number, emoji: boolean): string {
  const t = record(agent)
  const str = (k: string) => (typeof t[k] === 'string' && (t[k] as string).trim() !== '' ? (t[k] as string).trim() : undefined)
  const segs: Segment[] = []
  const name = str('label') ?? str('name') ?? str('type')
  if (name !== undefined) segs.push({ id: 'agent', text: name, color: 'cyan' })
  const model = str('model')?.replace(/^claude-/u, '')
  const effort = typeof t['effort'] === 'string' ? t['effort'] : typeof t['effort'] === 'number' ? `${formatTokens(t['effort'])} think` : undefined
  if (model !== undefined) segs.push({ id: 'model', text: effort !== undefined ? `${model} · ${effort}` : model })
  const tokens = typeof t['tokenCount'] === 'number' ? t['tokenCount'] : undefined
  const window = typeof t['contextWindowSize'] === 'number' && t['contextWindowSize'] > 0 ? t['contextWindowSize'] : undefined
  if (tokens !== undefined && window !== undefined) {
    const pct = (tokens / window) * 100
    const color = pct >= thresholds.ctxCrit ? 'red' : pct >= thresholds.ctxWarn ? 'yellow' : 'green'
    segs.push({ id: 'ctx', text: `ctx ${gauge(pct)} ${formatPct(pct)}% (${formatTokens(tokens)}/${formatTokens(window)})`, color })
  } else if (tokens !== undefined) segs.push({ id: 'ctx', text: `${formatTokens(tokens)} tok` })
  const status = str('status')
  if (status !== undefined && status !== 'running') segs.push({ id: 'status', text: status, color: status === 'failed' || status === 'error' ? 'red' : 'gray' })
  const clean = segs.map(s => ({ ...s, text: emoji ? sanitizeText(s.text) : stripEmoji(sanitizeText(s.text)) }))
  const width = (l: Segment[]) => l.reduce((n, s) => n + textWidth(s.text), 0) + 3 * Math.max(0, l.length - 1)
  const desc = str('description')
  const room = cols - width(clean) - 3
  if (desc !== undefined && room >= 8) clean.push({ id: 'desc', text: truncateToWidth(sanitizeText(desc), room), dim: true })
  while (clean.length > 1 && width(clean) > cols) clean.pop()
  const first = clean[0]
  if (first !== undefined && clean.length === 1 && width(clean) > cols) clean[0] = { ...first, text: truncateToWidth(first.text, cols) }
  return renderAnsi([clean])
}

/** The rows for Claude Code's subagentStatusLine JSON (`{ columns, tasks: [...] }`): one `{ id, content }` per task with an id. */
export function subagentRows(input: unknown, layout: Pick<StatusLayout, 'thresholds'>, fallbackWidth: number, emoji: boolean): Array<{ id: string, content: string }> {
  const o = record(input)
  const cols = typeof o['columns'] === 'number' && o['columns'] > 0 ? Math.floor(o['columns']) : fallbackWidth
  const tasks = Array.isArray(o['tasks']) ? o['tasks'] : []
  const out: Array<{ id: string, content: string }> = []
  for (const raw of tasks) {
    const id = record(raw)['id']
    if (typeof id !== 'string') continue
    out.push({ id, content: agentRowText(raw, layout.thresholds, cols, emoji) })
  }
  return out
}

/** Whether a settings `statusLine.command` runs Buracle Stack's own status line. */
export function isBuracleStatusCommand(command: string): boolean {
  return /\bstatusline claude\b/u.test(command)
}

/**
 * The `statusLine.command` Claude Code runs, from settings texts in rising precedence (user, project, local).
 * A later file that names `statusLine` wins; one that cannot be parsed is skipped. Undefined when none names one.
 */
export function effectiveStatusCommand(settingsTexts: ReadonlyArray<string | undefined>): string | undefined {
  let out: string | undefined
  for (const text of settingsTexts) {
    if (text === undefined) continue
    let parsed: unknown
    try { parsed = JSON.parse(text) as unknown } catch { continue }
    const o = record(parsed)
    if (!('statusLine' in o)) continue
    const cmd = record(o['statusLine'])['command']
    out = typeof cmd === 'string' && cmd.trim() !== '' ? cmd : undefined
  }
  return out
}

/** What a Claude Code mod can read about the session, for the status line JSON Claude Code would send a statusLine command. */
export interface ModSessionFacts {
  sessionId?: string
  cwd?: string
  projectDir?: string
  model?: string
  version?: string
  context?: { tokens?: number, window: number, percent?: number }
  rateLimits?: ReadonlyArray<{ kind: string, percentUsed: number, resetsAt?: string }>
  costUsd?: number
}

/**
 * The statusLine JSON (the fields `readClaudePayload` reads) built from a mod's session facts, so the mod can run
 * `buracle statusline claude` with the same input Claude Code gives it. `resets_at` is in epoch seconds as Claude Code sends it.
 */
export function claudeStatusPayload(f: ModSessionFacts): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (f.sessionId !== undefined) out['session_id'] = f.sessionId
  if (f.cwd !== undefined) {
    out['cwd'] = f.cwd
    const ws: Record<string, unknown> = { current_dir: f.cwd }
    if (f.projectDir !== undefined) ws['project_dir'] = f.projectDir
    out['workspace'] = ws
  }
  if (f.model !== undefined && f.model.trim() !== '') out['model'] = { id: f.model, display_name: f.model }
  if (f.context !== undefined && f.context.window > 0) {
    const cw: Record<string, unknown> = { context_window_size: f.context.window }
    if (f.context.tokens !== undefined) cw['current_usage'] = { input_tokens: f.context.tokens }
    if (f.context.percent !== undefined) cw['used_percentage'] = f.context.percent
    out['context_window'] = cw
  }
  if (f.rateLimits !== undefined && f.rateLimits.length > 0) {
    const rl: Record<string, unknown> = {}
    for (const w of f.rateLimits) {
      if (!Number.isFinite(w.percentUsed)) continue
      const entry: Record<string, unknown> = { used_percentage: w.percentUsed }
      const at = w.resetsAt !== undefined ? Date.parse(w.resetsAt) : Number.NaN
      if (Number.isFinite(at)) entry['resets_at'] = Math.floor(at / 1000)
      rl[w.kind] = entry
    }
    out['rate_limits'] = rl
  }
  if (f.costUsd !== undefined && Number.isFinite(f.costUsd)) out['cost'] = { total_cost_usd: f.costUsd }
  if (f.version !== undefined) out['version'] = f.version
  return out
}

/**
 * The status line text with Buracle Stack's rows under another tool's: the foreign lines first, then ours, cut to
 * `maxRows` lines (ours lose their last rows first). Empty foreign text leaves ours alone.
 */
export function stackStatusText(foreign: string | null, ours: string, maxRows: number): string {
  const head = (foreign ?? '').replace(/\n+$/u, '')
  const top = head.trim() === '' ? [] : head.split('\n')
  const mine = ours.replace(/\n+$/u, '').split('\n').filter(l => l !== '')
  return [...top, ...mine].slice(0, Math.max(0, maxRows)).join('\n')
}

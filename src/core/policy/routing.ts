import type { Harness } from '../events'
import { HARNESS_LABEL, harnessProfile, harnessTable, mcpToolName, mcpToolPattern } from '../harness/index'
import type { CatalogMcp } from '../catalog'

/** `off`: turned off for this harness (Buracle Stack's `mcp.off` or the harness's own setting); never stored in health.json. */
export type McpHealth = Record<string, 'ok' | 'down' | 'unknown' | 'off'>

/** Whether the model should not be told of this server: it is down, or it is off. */
export function mcpUnavailable(state: McpHealth[string] | undefined): boolean {
  return state === 'down' || state === 'off'
}

function isObj(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === 'object' && !Array.isArray(x)
}

function healthEntry(v: unknown, nowMs: number): McpHealth[string] | undefined {
  if (v === 'ok' || v === 'down' || v === 'unknown') return v
  if (typeof v === 'boolean') return v ? 'ok' : 'down'
  if (!isObj(v)) return undefined
  if (typeof v['status'] !== 'string') return typeof v['ok'] === 'boolean' ? (v['ok'] ? 'ok' : 'down') : undefined
  const status = healthEntry(v['status'], nowMs)
  const until = typeof v['until'] === 'string' ? Date.parse(v['until']) : Number.NaN
  return status === 'down' && Number.isFinite(until) && until <= nowMs ? 'unknown' : status
}

export function mcpHealthOf(raw: unknown, nowMs: number): McpHealth {
  const out: McpHealth = {}
  if (!isObj(raw)) return out
  const table = isObj(raw['mcp']) ? raw['mcp'] : isObj(raw['servers']) ? raw['servers'] : raw
  for (const [id, v] of Object.entries(table)) {
    const s = healthEntry(v, nowMs)
    if (s !== undefined) out[id] = s
  }
  return out
}

export { CLAUDE_PLUGIN_NAME } from '../harness/index'

export function harnessMcpToolName(harness: Harness, server: string, tool: string): string {
  return mcpToolName(harnessProfile(harness).mcp, server, tool)
}

export function harnessMcpPattern(harness: Harness, server: string): string {
  return mcpToolPattern(harnessProfile(harness).mcp, server)
}

const SKILL_HOWTO: Record<Harness, string> = harnessTable(p => p.skills.howto)
const MCP_SYNTAX: Record<Harness, string> = harnessTable(p => p.mcp.syntax)
const HIDDEN_NOTE: Record<Harness, string> = harnessTable(p => p.mcp.hiddenNote)

export const CAPABILITY_CARD_MAX_LINES = 30

function firstClause(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  let cut = t
  for (const sep of ['. ', ': ', '; ', ' — ']) {
    const at = t.indexOf(sep)
    if (at >= 20 && at < cut.length) cut = t.slice(0, at)
  }
  cut = cut.replace(/[.:;]+$/, '')
  if (cut.length <= max) return cut
  const room = cut.slice(0, max - 1)
  const space = room.lastIndexOf(' ')
  return `${(space > max / 2 ? room.slice(0, space) : room).replace(/[,;:\s]+$/, '')}…`
}

function wrapList(prefix: string, items: string[], width = 110): string[] {
  const lines: string[] = []
  let cur = prefix
  for (const [i, it] of items.entries()) {
    const piece = it + (i < items.length - 1 ? ',' : '')
    if (cur.length + 1 + piece.length > width && cur !== prefix) { lines.push(cur); cur = '  ' + piece }
    else cur = cur === prefix ? `${prefix} ${piece}` : `${cur} ${piece}`
  }
  lines.push(cur)
  return lines
}

function byId<T extends { id: string }>(xs: readonly T[]): T[] {
  const seen = new Set<string>()
  return [...xs].filter(x => x && typeof x.id === 'string').sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).filter(x => (seen.has(x.id) ? false : (seen.add(x.id), true)))
}

// The card lists no skills: every harness lists the skills it loaded itself. It keeps the one line on how a skill is started and loaded here.
export function capabilityCard(input: { mcp: CatalogMcp[], plugins: string[], harness: Harness, lsp?: string[] }): string {
  const h = input.harness
  const hiddenNote = HIDDEN_NOTE[h]
  const servers = byId(Array.isArray(input.mcp) ? input.mcp : []).filter(m => !Array.isArray(m.harnesses) || m.harnesses.includes(h))
  const plugins = [...new Set((Array.isArray(input.plugins) ? input.plugins : []).filter(p => typeof p === 'string' && p.trim() !== '').map(p => p.trim().split('@')[0] as string))].sort()
  const head = [`Buracle Stack capabilities (${HARNESS_LABEL[h]}). Which tool to use is your choice; "Tools" in your rules says what each one is good at.`]
  const mcpHeader = `MCP servers (tools are named ${MCP_SYNTAX[h]}${servers.some(s => !s.critical) ? `; ${hiddenNote}` : ''}):`
  const mcpLines = servers.map(s => `- ${s.id}${!s.critical ? '*' : ''}: ${firstClause(s.description ?? '', 80)}`)
  const skillLine = [`Skills: ${SKILL_HOWTO[h]}.`]
  const pluginLine = plugins.length > 0 ? [`Plugins: ${plugins.join(', ')}`] : []
  const lsp = [...new Set((Array.isArray(input.lsp) ? input.lsp : []).filter(x => typeof x === 'string' && x.trim() !== '').map(x => x.trim()))].sort()
  if (lsp.length > 0) pluginLine.push(`Language servers (LSP tool: definitions, references, hover, diagnostics): ${lsp.join(', ')}`)

  const assemble = (mcpBlock: string[]): string[] => [...head, ...mcpBlock, ...skillLine, ...pluginLine]
  let lines = assemble(servers.length > 0 ? [mcpHeader, ...mcpLines] : [])
  if (lines.length > CAPABILITY_CARD_MAX_LINES && servers.length > 0) {
    lines = assemble(wrapList(`MCP servers (${MCP_SYNTAX[h]}):`, servers.map(s => s.id)))
  }
  if (lines.length > CAPABILITY_CARD_MAX_LINES) {
    const kept = lines.slice(0, CAPABILITY_CARD_MAX_LINES - 1)
    kept.push(`… ${lines.length - kept.length} more lines omitted (run buracle doctor for the full list)`)
    lines = kept
  }
  return lines.join('\n')
}

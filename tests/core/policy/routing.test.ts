import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Harness, ToolCall } from '../../../src/core/events'
import { HARNESSES, classifyTool, parseMcpName } from '../../../src/core/events'
import type { CatalogMcp } from '../../../src/core/catalog'
import { catalogMcp, catalogSkills } from '../../../src/core/catalog'
import { CAPABILITY_CARD_MAX_LINES, capabilityCard, harnessMcpPattern, harnessMcpToolName, mcpHealthOf, mcpUnavailable } from '../../../src/core/policy/routing'
import { checkCall, emptyLedger } from '../../../src/core/policy/usage'
import { loadCanonicalSync } from '../../../src/engine/canonical'
import * as paths from '../../../src/engine/paths'

const CANON = paths.canonicalDir()
const MCP_IDS = ['buracle-memory', 'chrome-devtools', 'codegraph', 'context7', 'grep', 'semble', 'web-fetch', 'web-search']

function call(harness: Harness, tool: string, input: Record<string, unknown>): ToolCall {
  return { harness, sessionId: 's', cwd: '/repo', tool, input, ...classifyTool(harness, tool, input, '/repo', MCP_IDS) }
}
const WEB: Array<[Harness, string, Record<string, unknown>]> = [
  ['claude', 'WebSearch', { query: 'x' }], ['claude', 'WebFetch', { url: 'https://docs.rs/serde' }],
  ['codex', 'web_search', { query: 'x' }],
  ['opencode', 'websearch', { query: 'x' }], ['opencode', 'webfetch', { url: 'https://docs.rs/serde' }],
  ['omp', 'web_search', { query: 'x' }], ['omp', 'fetch', { url: 'https://docs.rs/serde' }], ['omp', 'read', { path: 'https://docs.rs/serde' }],
  ['qwen', 'web_search', { query: 'x' }], ['qwen', 'web_fetch', { url: 'https://docs.rs/serde' }],
  ['agy', 'search_web', { query: 'x' }], ['agy', 'read_url_content', { url: 'https://docs.rs/serde' }],
]

/** Text that turns a preference into a duty, in the rules every session reads and in the workflows. */
const FORCING = /\bstrict(?:ly)?\b(?! (?:mode|on)\b)|\buse first\b|\b(?:is|are|be) denied\b|\brouted tools?\b|\btool routing\b|\bMCP first\b|\btraining memory is not a source\b|\bnever write (?:signatures|code)\b.*\bmemory\b/i

function markdown(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.md')).map(f => join(dir, f)).sort()
}

describe('tools are the agent\'s choice', () => {
  test('a built-in web search or page fetch passes the usage check on every harness that has one, with no note', () => {
    for (const [h, tool, input] of WEB) {
      const r = checkCall(emptyLedger(), call(h, tool, input), {})
      expect({ h, tool, deny: r.deny, context: r.context }).toEqual({ h, tool, deny: undefined, context: undefined })
    }
  })

  test('the always-loaded rules are a preference list: no duty to use a tool, and a missing server is no problem', () => {
    for (const file of markdown(join(CANON, 'rules', 'always'))) {
      for (const line of readFileSync(file, 'utf8').split('\n')) expect({ file, line, forces: FORCING.test(line) }).toEqual({ file, line, forces: false })
    }
    const tooling = readFileSync(join(CANON, 'rules', 'always', 'tooling.md'), 'utf8')
    for (const id of MCP_IDS) expect(tooling).toContain(`\`${id}\``)
    expect(tooling).toContain('Consider only the tools in your own tool list')
    expect(tooling.length).toBeLessThan(2_500)
  })

  test('the workflow skills and the path rules suggest tools and force none', () => {
    const files = [...['plan-build', 'goal-build', 'bugfix', 'requirements', 'research', 'inspect', 'dead-code'].flatMap(id => markdown(join(CANON, 'skills', id))), ...markdown(join(CANON, 'rules', 'paths'))]
    for (const file of files) {
      const hits = readFileSync(file, 'utf8').split('\n').filter(l => /\brouted tools?\b|\btool routing\b|\bMCP first\b|route tools strictly|never write signatures|when Buracle Stack denies a call, switch/i.test(l))
      expect({ file, hits }).toEqual({ file, hits: [] })
    }
  })

  test('no skill, agent or rule names a run budget, a run size or a round limit', () => {
    for (const file of ['skills', 'agents', 'rules'].flatMap(d => markdown(join(CANON, d)))) {
      const hits = readFileSync(file, 'utf8').split('\n').filter(l => /plan set size|plan budget|flow budget|--grant\b|\brun size\b|round[- ]limit outcome|budget'?s cap/i.test(l))
      expect({ file, hits }).toEqual({ file, hits: [] })
    }
  })
})

describe('mcpHealthOf', () => {
  test('a failed start keeps a server down only until its `until`', () => {
    const now = Date.UTC(2026, 9, 10, 12, 0, 0)
    const raw = {
      v: 1, checked_at: '2026-10-10T11:00:00.000Z',
      mcp: {
        'web-search': { status: 'down', source: 'launch', error: 'exited with code 1 while starting', until: new Date(now + 60_000).toISOString() },
        'web-fetch': { status: 'down', source: 'launch', until: new Date(now - 1).toISOString() },
        context7: { status: 'down', error: 'handshake failed' },
        semble: 'ok', codegraph: { status: 'bogus' }, grep: { status: 'down', until: 'not a date' },
      },
    }
    expect(mcpHealthOf(raw, now)).toEqual({ 'web-search': 'down', 'web-fetch': 'unknown', context7: 'down', semble: 'ok', grep: 'down' })
    expect(mcpHealthOf(raw, now + 60_000)['web-search']).toBe('unknown')
    expect(mcpHealthOf({ servers: { a: true, b: { ok: false } } }, now)).toEqual({ a: 'ok', b: 'down' })
    expect(mcpHealthOf({ v: 1, checked_at: 'x', a: 'down', b: 'unknown' }, now)).toEqual({ a: 'down', b: 'unknown' })
    expect(mcpHealthOf(null, now)).toEqual({})
  })

  test('off and down are unavailable', () => {
    expect(mcpUnavailable('off')).toBe(true)
    expect(mcpUnavailable('down')).toBe(true)
    expect(mcpUnavailable('ok')).toBe(false)
    expect(mcpUnavailable(undefined)).toBe(false)
  })
})

describe('harness MCP tool names', () => {
  test('match each harness convention and round-trip through parseMcpName', () => {
    expect(harnessMcpToolName('claude', 'web-search', 'search')).toBe('mcp__plugin_buracle_web-search__search')
    expect(harnessMcpToolName('claude', 'context7', 'query-docs')).toBe('mcp__plugin_buracle_context7__query-docs')
    expect(harnessMcpToolName('codex', 'web-search', 'search')).toBe('mcp__web_search__search')
    expect(harnessMcpToolName('codex', 'context7', 'query-docs')).toBe('mcp__context7__query_docs')
    expect(harnessMcpToolName('opencode', 'web-search', 'search')).toBe('web-search_search')
    expect(harnessMcpToolName('omp', 'context7', 'query-docs')).toBe('mcp__context7_query_docs')
    expect(harnessMcpToolName('omp', 'codegraph', 'codegraph_explore')).toBe('mcp__codegraph_explore')
    expect(harnessMcpToolName('omp', 'buracle-memory', 'memory_search')).toBe('mcp__buracle_memory_memory_search')
    for (const h of HARNESSES) {
      for (const [server, tool] of [['web-search', 'search'], ['context7', 'query-docs'], ['buracle-memory', 'memory_search'], ['chrome-devtools', 'take_snapshot']] as const) {
        expect({ h, server, parsed: parseMcpName(h, harnessMcpToolName(h, server, tool), MCP_IDS)?.server }).toEqual({ h, server, parsed: server })
      }
    }
    expect(harnessMcpPattern('claude', 'grep')).toBe('mcp__plugin_buracle_grep__*')
    expect(harnessMcpPattern('omp', 'web-fetch')).toBe('mcp__web_fetch_*')
  })
})

describe('capabilityCard (H15)', () => {
  const bundle = loadCanonicalSync(CANON)
  const card = (h: Harness, extra: Partial<{ mcp: CatalogMcp[], plugins: string[] }> = {}): string =>
    capabilityCard({ mcp: extra.mcp ?? catalogMcp(bundle.mcp, h), plugins: extra.plugins ?? [], harness: h })

  test('fits in 30 lines for every harness with the real catalog', () => {
    expect(CAPABILITY_CARD_MAX_LINES).toBe(30)
    for (const h of HARNESSES) expect(card(h).split("\n").length).toBeLessThanOrEqual(CAPABILITY_CARD_MAX_LINES)
  })

  test('the real card of each harness (Claude with its LSP line) fits in 30 lines with every server on its own line and no skill list', () => {
    const skills = catalogSkills(bundle.skills)
    const lsp = bundle.tools.tools.flatMap(t => (t.lsp !== undefined ? [t.lsp.id] : []))
    expect(lsp.length).toBeGreaterThan(0)
    const plugins: Record<Harness, string[]> = { claude: [], codex: [], opencode: [], omp: [], qwen: [], pi: [], agy: [] }
    for (const h of HARNESSES) {
      const mcp = catalogMcp(bundle.mcp, h)
      const c = capabilityCard({ mcp, plugins: plugins[h], harness: h, ...(h === 'claude' ? { lsp } : {}) })
      const lines = c.split('\n')
      expect({ h, lines: lines.length, fits: lines.length <= CAPABILITY_CARD_MAX_LINES }).toEqual({ h, lines: lines.length, fits: true })
      for (const m of mcp) expect({ h, server: m.id, listed: lines.some(l => l.startsWith(`- ${m.id}${m.critical ? '' : '*'}: `)) }).toEqual({ h, server: m.id, listed: true })
      for (const s of skills) expect({ h, skill: s.id, oneLiner: lines.some(l => l.startsWith(`- ${s.id}: `)) }).toEqual({ h, skill: s.id, oneLiner: false })
      expect({ h, skillLines: lines.filter(l => l.startsWith('Skills')).length }).toEqual({ h, skillLines: 1 })
      expect(c).not.toContain('more lines omitted')
    }
    const claude = capabilityCard({ mcp: catalogMcp(bundle.mcp, 'claude'), plugins: plugins.claude, harness: 'claude', lsp })
    expect(claude).toContain('Language servers (LSP tool: definitions, references, hover, diagnostics): ')
    expect(claude.split('\n')[0]).toBe('Buracle Stack capabilities (Claude Code). Which tool to use is your choice; "Tools" in your rules says what each one is good at.')
  })

  test('lists installed servers, says how skills start and load in the harness, and points to the tool list', () => {
    const c = card('claude')
    expect(c).toContain('Which tool to use is your choice')
    expect(c).toContain('mcp__plugin_buracle_<server>__<tool>')
    expect(c).toContain('Skills: the user starts a workflow with /<id>; you load the others with the Skill tool as buracle:<id>.')
    for (const id of MCP_IDS) expect(c).toContain(`- ${id}`)
    expect(c).not.toContain('Plugins:')
    expect(card('claude', { plugins: ['lint-lsp@acme-market'] })).toContain('Plugins: lint-lsp')
    expect(capabilityCard({ mcp: [], plugins: [], harness: 'claude', lsp: ['typescript', 'pyright', 'gopls'] })).toContain('Language servers (LSP tool: definitions, references, hover, diagnostics): gopls, pyright, typescript')
    expect(card('omp')).not.toContain('chrome-devtools')
    expect(card('codex')).toContain('Skills: the user starts a workflow with $<id>; you load one by reading ~/.agents/skills/<id>/SKILL.md.')
    expect(card('omp')).toContain('Skills: the user starts a workflow with /<id>; you load one by reading skill://<id>.')
  })

  test('no skill is listed: the harness lists its skills itself; the catalog still marks the workflows that start on request', () => {
    const c = card('claude')
    const skills = catalogSkills(bundle.skills)
    for (const s of skills) {
      expect(s.short).toBeDefined()
      expect(c).not.toContain(`- ${s.id}: `)
    }
    expect(skills.filter(s => s.invocation === 'explicit').map(s => s.id)).toEqual(['bugfix', 'dead-code', 'goal-build', 'inspect', 'plan-build', 'requirements', 'share-skill'])
    expect(card('codex').split('\n').filter(l => /skill/i.test(l)).length).toBe(1)
  })

  test('OpenCode v2: skills load through the skill tool; non-critical servers sit behind Code Mode', () => {
    const c = card('opencode')
    expect(c).toContain('Skills: the user starts a workflow with /<id>; you load one with the skill tool.')
    expect(c).toContain('execute tool')
    expect(c).not.toContain('tool search')
    expect(c).toMatch(/^- grep\*: /m)
    expect(c).toMatch(/^- context7: /m)
    expect(card('claude')).toContain('find its tools with tool search')
  })

  test('Codex and omp: the * of a non-critical server says how the harness hides it', () => {
    expect(card('codex')).toContain('may be deferred: find its tools with tool_search')
    expect(card('codex')).toMatch(/^- grep\*: /m)
    expect(card('codex')).toMatch(/^- context7: /m)
    expect(card('omp')).toContain('may be an xd:// device instead of a tool')
    expect(card('omp')).toMatch(/^- grep\*: /m)
  })

  test('does not repeat the table of tooling.md', () => {
    expect(card('claude')).not.toContain('| Need |')
  })

  test('is deterministic: input order and duplicates do not change the text', () => {
    const mcp = catalogMcp(bundle.mcp, 'claude')
    const a = card('claude', { mcp, plugins: ['b@m', 'a@m'] })
    const b = card('claude', { mcp: [...mcp].reverse().concat(mcp[0] as CatalogMcp), plugins: ['a@m', 'b@m', 'a@m'] })
    expect(a).toBe(b)
    expect(card('claude')).toBe(card('claude'))
  })

  test('compacts long catalogs instead of exceeding the limit', () => {
    const mcp: CatalogMcp[] = Array.from({ length: 30 }, (_, i) => ({ id: `srv-${String(i).padStart(2, '0')}`, description: 'A server.', transport: 'stdio', critical: true, routing: [], harnesses: ['claude'] }))
    const c = card('claude', { mcp })
    expect(c.split('\n').length).toBeLessThanOrEqual(CAPABILITY_CARD_MAX_LINES)
    expect(c).toContain('srv-00')
  })

  test('works with empty inputs', () => {
    const c = capabilityCard({ mcp: [], plugins: [], harness: 'codex' })
    expect(c.split('\n')).toEqual([c.split('\n')[0] as string, 'Skills: the user starts a workflow with $<id>; you load one by reading ~/.agents/skills/<id>/SKILL.md.'])
    expect(c).toStartWith('Buracle Stack capabilities (Codex). ')
    expect(c).toContain('Which tool to use is your choice')
  })
})

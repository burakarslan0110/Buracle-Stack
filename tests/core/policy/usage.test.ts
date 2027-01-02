import { describe, expect, test } from 'bun:test'
import type { Harness, ToolCall } from '../../../src/core/events'
import { classifyTool } from '../../../src/core/events'
import { isGuardContinuation } from '../../../src/core/policy/intents'
import type { PathRuleSource } from '../../../src/core/policy/path-rules'
import type { PromptRoute } from '../../../src/core/policy/skill-router'
import type { CallContext, UsageLedger, WorkspaceFacts } from '../../../src/core/policy/usage'
import {
  checkCall, emptyLedger, ledgerAudited, ledgerCall, ledgerForgetRules, ledgerMcpResult, ledgerPrompt, MCP_SESSION_DOWN_ERRORS, parseLedger, rootProblem, sessionMcpHealth, skillOf, turnAudit,
} from '../../../src/core/policy/usage'

const MCP_IDS = ['buracle-memory', 'chrome-devtools', 'codegraph', 'context7', 'grep', 'semble', 'web-fetch', 'web-search']
const NOW = 1_800_000_000_000

function call(harness: Harness, tool: string, input: Record<string, unknown>, cwd = '/repo'): ToolCall {
  return { harness, sessionId: 's', cwd, tool, input, ...classifyTool(harness, tool, input, cwd, MCP_IDS) }
}
const route = (p: Partial<PromptRoute> = {}): PromptRoute => ({ invoked: [], load: [], candidates: [], ...p })
const ctx = (over: CallContext = {}): CallContext => ({
  facts: { root: '/Users/u/code/app', home: '/Users/u', excluded: ['/Users/u/Documents/Buracle', '/Users/u/.buracle'] },
  ...over,
})
const fresh = (r: PromptRoute = route()): UsageLedger => ledgerPrompt(emptyLedger(), r, NOW)
const mcp = (server: string, tool: string, input: Record<string, unknown> = {}): ToolCall => call('claude', `mcp__plugin_buracle_${server}__${tool}`, input)

describe('ledger records', () => {
  test('a prompt advances the turn and keeps the route', () => {
    let l = fresh(route({ invoked: ['plan-build'] }))
    expect(l.turn).toBe(1)
    expect(l.skills['plan-build']).toEqual({ n: 1, turn: 1 })
    l = ledgerPrompt(l, route({ load: ['bugfix'] }), NOW + 1)
    expect(l.turn).toBe(2)
    expect(l.prompt).toEqual({ turn: 2, at: NOW + 1, route: route({ load: ['bugfix'] }) })
  })

  test('skill loads are recognized on every harness', () => {
    expect(skillOf(call('claude', 'Skill', { skill: 'buracle:research' }), 'claude')).toBe('research')
    expect(skillOf(call('claude', 'Skill', { skill: 'research', args: 'x' }), 'claude')).toBe('research')
    expect(skillOf(call('claude', 'Skill', { skill: 'anthropic-skills:pdf' }), 'claude')).toBeUndefined()
    expect(skillOf(call('claude', 'Read', { file_path: '/Users/u/.claude/plugins/cache/buracle/skills/plan-build/SKILL.md' }), 'claude')).toBe('plan-build')
    expect(skillOf(call('claude', 'Read', { file_path: '/repo/src/skills.ts' }), 'claude')).toBeUndefined()
    expect(skillOf(call('codex', 'Bash', { command: 'cat ~/.codex/skills/plan-build/SKILL.md' }), 'codex')).toBe('plan-build')
    expect(skillOf(call('codex', 'Bash', { command: "sed -n '1,120p' /Users/u/.agents/skills/bugfix/SKILL.md" }), 'codex')).toBe('bugfix')
    expect(skillOf(call('opencode', 'skill', { id: 'research' }), 'opencode')).toBe('research')
    expect(skillOf(call('omp', 'read', { path: 'skill://research' }), 'omp')).toBe('research')
    expect(skillOf(call('omp', 'read', { path: 'skill://plan-build/references/phases.md' }), 'omp')).toBe('plan-build')
    expect(skillOf(call('codex', 'Bash', { command: 'ls skills' }), 'codex')).toBeUndefined()
  })

  test('MCP calls and the memory CLI are counted', () => {
    let l = ledgerCall(fresh(), mcp('codegraph', 'codegraph_callers', { symbol: 'routePrompt' }))
    expect(l.mcp['codegraph']).toEqual({ n: 1, turn: 1 })
    l = ledgerCall(l, call('codex', 'Bash', { command: 'buracle mem search "cache layer"' }))
    expect(l.mcp['buracle-memory']?.n).toBe(1)
  })

  test('an MCP server that failed two calls in a row counts as down for the session; a success clears it', () => {
    let l = fresh()
    l = ledgerMcpResult(l, 'web-search', false)
    expect(sessionMcpHealth({ 'web-search': 'ok' }, l)).toEqual({ 'web-search': 'ok' })
    l = ledgerMcpResult(l, 'web-search', false)
    const health = sessionMcpHealth({ 'web-search': 'ok', context7: 'unknown' }, l)
    expect(health).toEqual({ 'web-search': 'down', context7: 'unknown' })
    expect(parseLedger(JSON.parse(JSON.stringify(l))).mcpErrors).toEqual({ 'web-search': MCP_SESSION_DOWN_ERRORS })
    l = ledgerMcpResult(l, 'web-search', true)
    expect(sessionMcpHealth({ 'web-search': 'ok' }, l)).toEqual({ 'web-search': 'ok' })
    expect(l.mcpErrors).toBeUndefined()
  })

  test('parseLedger reads what it wrote and drops malformed parts', () => {
    let l = fresh(route({ load: ['plan-build'] }))
    l = ledgerCall(l, mcp('codegraph', 'codegraph_impact', { symbol: 'foo' }))
    expect(parseLedger(JSON.parse(JSON.stringify(l)))).toEqual(l)
    expect(parseLedger(null)).toEqual(emptyLedger())
    expect(parseLedger({ v: 2 })).toEqual(emptyLedger())
    const odd = parseLedger({ v: 1, turn: 'x', mcp: { a: { n: 1, turn: 1 }, b: 'no' }, prompt: { turn: 1, at: 2, route: 'bad' } })
    expect(odd.turn).toBe(0)
    expect(odd.mcp).toEqual({ a: { n: 1, turn: 1 } })
    expect(odd.prompt).toBeUndefined()
  })

  test('a ledger an earlier version wrote still reads: its counters are left out and a pending skill request holds', () => {
    const old = parseLedger({
      v: 1, turn: 3, mcp: {}, skills: {}, usedOnce: ['R5:go'], shown: { 'web-search': 2 }, streak: { search: 4 },
      turnTools: { calls: 9, search: 4, read: ['a.ts'], graph: 0, memory: 0 },
      prompt: { turn: 3, at: NOW, route: { invoked: [], load: ['plan-build'], candidates: [], categories: ['web-search'], libs: ['zod'] } },
    })
    expect(old).toEqual({ v: 1, turn: 3, mcp: {}, skills: {}, usedOnce: ['R5:go'], prompt: { turn: 3, at: NOW, route: route({ load: ['plan-build'] }) } })
    expect(turnAudit(old).action).toBe('block')
  })
})

describe('gate: the semble repo and codegraph projectPath', () => {
  test('home, /, an excluded folder or a parent of the project is denied and the root named', () => {
    for (const [server, key, value] of [['semble', 'repo', '/Users/u'], ['semble', 'repo', '/'], ['codegraph', 'projectPath', '/Users/u/code'], ['semble', 'repo', '/Users/u/Documents/Buracle/projects'], ['semble', 'repo', '~']] as const) {
      const c = mcp(server, server === 'semble' ? 'search' : 'codegraph_callers', { [key]: value, query: 'x' })
      const r = checkCall(fresh(), c, ctx())
      expect({ value, deny: r.deny?.key }).toEqual({ value, deny: 'root' })
      expect(r.deny?.reason).toContain('/Users/u/code/app')
      expect(r.next.mcp[server]).toBeUndefined()
    }
  })

  test('the root, a folder inside it or no argument are fine', () => {
    for (const value of ['/Users/u/code/app', '/Users/u/code/app/packages/core', undefined]) {
      const r = checkCall(fresh(), mcp('semble', 'search', value === undefined ? { query: 'x' } : { repo: value, query: 'x' }), ctx())
      expect(r.deny).toBeUndefined()
      expect(r.next.mcp['semble']?.n).toBe(1)
    }
    const ci = checkCall(fresh(), mcp('semble', 'search', { repo: '/users/U/' }), ctx({ facts: { home: '/Users/u', caseInsensitive: true } }))
    expect(ci.deny?.key).toBe('root')
  })

  test('one rule for every harness: a folder of projects, parents of home, index.exclude names and globs, the real path', () => {
    const exclusion = { home: '/Users/u', buracleHome: '/Users/u/.buracle', vault: '/Users/u/Documents/Buracle', exclude: ['vendor', '**/build'], caseInsensitive: false }
    const folder: WorkspaceFacts = { home: '/Users/u', exclusion, cwd: '/Users/u/dev', children: ['/Users/u/dev/alpha', '/Users/u/dev/beta'] }
    const deny = (repo: string, facts: WorkspaceFacts = folder) => checkCall(fresh(), mcp('semble', 'search', { repo, query: 'x' }), ctx({ facts })).deny?.reason
    expect(deny('/Users/u/dev')).toContain('/Users/u/dev, a folder of projects, not a project')
    expect(deny('/Users/u/dev/')).toContain('Pass one of its projects instead (alpha, beta), as /Users/u/dev/<name>.')
    expect(deny('/Users')).toContain('a parent of your home folder')
    expect(deny('/Users/u/dev/alpha/vendor')).toContain('excluded by index.exclude (vendor)')
    expect(deny('/Users/u/dev/beta/app/build')).toContain('excluded by index.exclude (**/build)')
    expect(deny('/Users/u/Documents/Buracle/projects')).toContain('inside the memory vault')
    expect(deny('/Users/u/dev/alpha')).toBeUndefined()
    expect(deny('alpha')).toBeUndefined()
    const linked: WorkspaceFacts = { ...folder, realpath: p => (p === '/link/home' ? '/Users/u' : p) }
    expect(deny('/link/home', linked)).toContain('your home folder')
    expect(deny('/Users/u/dev', { ...folder, root: '/Users/u/dev/alpha', children: [] })).toContain('a parent folder of the project; indexing it is slow and searches the wrong tree. Pass the project root /Users/u/dev/alpha instead.')
    expect(rootProblem('/Users/u/dev', folder)).toBe('a folder of projects, not a project')
    expect(rootProblem('~', { home: '/Users/u' })).toBe('your home folder')
    expect(rootProblem('/Users/u/dev', undefined)).toBeUndefined()
  })
})

describe('path rules: a note with the first edit of a file they cover (Codex, OpenCode)', () => {
  const RULE_DIR = '/Users/u/.buracle/rules/paths'
  const BODIES: Record<string, string> = {
    typescript: '---\npaths:\n  - "**/*.ts"\n---\n# TypeScript\n\n- Keep strict on.\n',
    frontend: '---\npaths:\n  - "**/*.tsx"\n---\n# Frontend\n\n- Semantic elements first.\n',
    go: '# Go\n\n- gofmt every file.\n',
  }
  const rules = (over: Partial<PathRuleSource> = {}): PathRuleSource => ({
    rules: [{ id: 'frontend', globs: ['**/*.tsx'] }, { id: 'go', globs: ['**/*.go'] }, { id: 'typescript', globs: ['**/*.ts', '**/*.tsx'] }],
    dir: RULE_DIR, body: id => BODIES[id], ...over,
  })
  const APP = '/Users/u/code/app'
  const write = (file: string, h: Harness = 'opencode'): ToolCall => call(h, 'write', { filePath: file, content: 'x' }, APP)
  const patch = (path: string): ToolCall => call('codex', 'apply_patch', { input: ['*** Begin Patch', `*** Add File: ${path}`, '+package main', '*** End Patch'].join('\n') }, APP)

  test('the first edit runs and carries every matching rule in one note; one delivery per rule', () => {
    const first = checkCall(fresh(), write(`${APP}/src/App.tsx`), ctx({ pathRules: rules() }))
    expect(first.deny).toBeUndefined()
    expect(first.rules).toEqual(['frontend', 'typescript'])
    expect(first.context).toContain('src/App.tsx matches the path rules `frontend`, `typescript`')
    expect(first.context).toContain('Nothing was held back')
    expect(first.context).toContain('# Frontend\n\n- Semantic elements first.')
    expect(first.context).toContain('# TypeScript\n\n- Keep strict on.')
    expect(first.context).not.toContain('paths:')
    expect(first.next.usedOnce).toEqual(['R5:frontend', 'R5:typescript'])
    const again = checkCall(first.next, write(`${APP}/src/App.tsx`), ctx({ pathRules: rules() }))
    expect({ deny: again.deny, context: again.context }).toEqual({ deny: undefined, context: undefined })
    expect(checkCall(again.next, write(`${APP}/cmd/main.go`), ctx({ pathRules: rules() })).rules).toEqual(['go'])
  })

  test('an edit that never ran gives its rules back: the next matching edit carries them again', () => {
    const first = checkCall(fresh(), write(`${APP}/cmd/main.go`), ctx({ pathRules: rules() }))
    const back = ledgerForgetRules(first.next, first.rules ?? [])
    expect(back.usedOnce).toEqual([])
    expect(checkCall(back, write(`${APP}/cmd/main.go`), ctx({ pathRules: rules() })).rules).toEqual(['go'])
  })

  test('a Codex patch is judged on its files, relative ones under the working folder', () => {
    const r = checkCall(fresh(), patch('cmd/main.go'), ctx({ pathRules: rules() }))
    expect(r.deny).toBeUndefined()
    expect(r.context).toContain('cmd/main.go matches the path rule `go`')
    expect(checkCall(fresh(), patch('README.md'), ctx({ pathRules: rules() })).context).toBeUndefined()
  })

  test('deleting a file is no edit: a patch that only deletes gets no rule, its other files still do', () => {
    const del = (...lines: string[]): ToolCall => call('codex', 'apply_patch', { input: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') }, APP)
    const gone = checkCall(fresh(), del('*** Delete File: cmd/old.go'), ctx({ pathRules: rules() }))
    expect(gone.context).toBeUndefined()
    expect(gone.next.usedOnce).toEqual([])
    const moved = checkCall(fresh(), del('*** Delete File: cmd/old.go', '*** Add File: src/new.ts', '+export {}'), ctx({ pathRules: rules() }))
    expect(moved.context).toContain('src/new.ts matches the path rule `typescript`')
    const diff = call('opencode', 'apply_patch', { patchText: ['--- a/cmd/old.go', '+++ /dev/null', '@@ -1 +0,0 @@', '-package main'].join('\n') }, APP)
    expect(checkCall(fresh(), diff, ctx({ pathRules: rules() })).context).toBeUndefined()
  })

  test('reading the rule file counts as delivery: Codex shell reads and file-tool reads', () => {
    const cat = checkCall(fresh(), call('codex', 'Bash', { command: 'cat ~/.buracle/rules/paths/go.md' }, APP), ctx({ pathRules: rules() }))
    expect(cat.next.usedOnce).toEqual(['R5:go'])
    expect(checkCall(cat.next, patch('cmd/main.go'), ctx({ pathRules: rules() })).context).toBeUndefined()
    const shell = (command: string): string[] => checkCall(fresh(), call('codex', 'Bash', { command }, APP), ctx({ pathRules: rules() })).next.usedOnce
    expect(shell('cat "$BURACLE_HOME/rules/paths/go.md"')).toEqual(['R5:go'])
    expect(shell("sed -n '1,80p' ${BURACLE_HOME}/rules/paths/go.md")).toEqual(['R5:go'])
    expect(shell('head -n 100 "$HOME/.buracle/rules/paths/go.md" | tail -n 50')).toEqual(['R5:go'])
    expect(shell(`nl ${RULE_DIR}/frontend.md`)).toEqual(['R5:frontend'])
    expect(shell('echo ~/.buracle/rules/paths/go.md')).toEqual([])
    expect(shell('ls -l ~/.buracle/rules/paths/go.md')).toEqual([])
    expect(shell('rg -n gofmt ~/.buracle/rules/paths/go.md')).toEqual([])
    expect(shell('cat "$OTHER/rules/paths/go.md"')).toEqual([])
    expect(shell("cat '~/.buracle/rules/paths/go.md'")).toEqual([])
    expect(shell('cat "~/.buracle/rules/paths/go.md"')).toEqual([])
    expect(shell('cat /tmp/x/.buracle/rules/paths/go.md')).toEqual([])
    expect(shell('cat "${HOME}/.buracle/rules/paths/go.md"')).toEqual(['R5:go'])
    const read = checkCall(fresh(), call('opencode', 'read', { filePath: `${RULE_DIR}/frontend.md` }, APP), ctx({ pathRules: rules() }))
    expect(read.next.usedOnce).toEqual(['R5:frontend'])
    expect(checkCall(read.next, write(`${APP}/src/App.tsx`), ctx({ pathRules: rules() })).rules).toEqual(['typescript'])
  })

  test('OpenCode delivers the rules with the first read of a matching file, so the edit adds nothing', () => {
    const read = checkCall(fresh(), call('opencode', 'read', { filePath: `${APP}/src/App.tsx` }, APP), ctx({ pathRules: rules({ onRead: true }) }))
    expect(read.deny).toBeUndefined()
    expect(read.context).toContain('src/App.tsx matches the path rules `frontend`, `typescript`; follow them when you change files like this one.')
    expect(checkCall(read.next, write(`${APP}/src/App.tsx`), ctx({ pathRules: rules() })).context).toBeUndefined()
    expect(checkCall(fresh(), call('opencode', 'read', { filePath: `${APP}/src/App.tsx` }, APP), ctx({ pathRules: rules() })).context).toBeUndefined()
  })

  test('no rule source: nothing to add', () => {
    expect(checkCall(fresh(), write(`${APP}/cmd/main.go`), ctx()).context).toBeUndefined()
  })

  test('a rule whose file is not installed is not delivered and stays pending', () => {
    const missing = rules({ body: id => (id === 'typescript' ? undefined : BODIES[id]) })
    const r = checkCall(fresh(), write(`${APP}/src/App.tsx`), ctx({ pathRules: missing }))
    expect(r.rules).toEqual(['frontend'])
    expect(r.next.usedOnce).toEqual(['R5:frontend'])
    expect(checkCall(fresh(), write(`${APP}/src/a.ts`), ctx({ pathRules: missing })).context).toBeUndefined()
    expect(checkCall(r.next, write(`${APP}/src/a.ts`), ctx({ pathRules: rules() })).rules).toEqual(['typescript'])
  })
})

describe('the agent chooses its tools', () => {
  test('a long run of searches, reads and web calls gets no reminder', () => {
    let l = fresh()
    for (let i = 0; i < 12; i++) {
      for (const c of [
        call('claude', 'Grep', { pattern: 'where is the config loaded' }), call('claude', 'Read', { file_path: `/repo/${i}.ts` }), call('claude', 'Bash', { command: `rg -n f${i} src` }),
        call('claude', 'WebSearch', { query: 'x' }), mcp('web-fetch', 'fetch_url', { url: 'https://docs.rs/serde/latest/serde/' }),
      ]) {
        const r = checkCall(l, c, ctx())
        expect({ tool: c.tool, deny: r.deny, context: r.context }).toEqual({ tool: c.tool, deny: undefined, context: undefined })
        l = r.next
      }
    }
  })
})

describe('H23 turn audit', () => {
  test('an explicit request that was not loaded blocks once, with a continuation marker', () => {
    const l = fresh(route({ load: ['plan-build'] }))
    const d = turnAudit(l)
    expect(d.action).toBe('block')
    if (d.action !== 'block') return
    expect(d.hook).toBe('H23')
    expect(d.reason).toContain('the user asked for plan-build')
    expect(isGuardContinuation(d.reason)).toBe(true)
    expect(turnAudit(ledgerAudited(l))).toEqual({ action: 'allow' })
    expect(turnAudit(ledgerCall(l, call('claude', 'Read', { file_path: '/plugin/skills/plan-build/SKILL.md' })))).toEqual({ action: 'allow' })
  })

  test('nothing required, no prompt, or the next prompt: allow', () => {
    expect(turnAudit(emptyLedger())).toEqual({ action: 'allow' })
    expect(turnAudit(fresh(route({ candidates: ['research'] })))).toEqual({ action: 'allow' })
    const audited = ledgerAudited(fresh(route({ load: ['plan-build'] })))
    expect(turnAudit(ledgerPrompt(audited, route({ load: ['bugfix'] }), NOW + 5)).action).toBe('block')
  })
})

describe('H23 and the memory backlog', () => {
  test('the memory backlog never blocks a stop: only a skill the user asked for does', () => {
    expect(turnAudit(fresh())).toEqual({ action: 'allow' })
    expect(ledgerAudited(fresh(), { action: 'allow' }).prompt?.audited).toBe(true)
    expect(parseLedger({ v: 1, upkeepTouched: true, upkeepAudited: true })).toEqual(emptyLedger())
  })
})

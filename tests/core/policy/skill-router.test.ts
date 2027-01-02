import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { CatalogSkill } from '../../../src/core/catalog'
import { catalogSkills } from '../../../src/core/catalog'
import type { Harness, ToolCall } from '../../../src/core/events'
import { HARNESSES } from '../../../src/core/events'
import { isGuardContinuation } from '../../../src/core/policy/intents'
import type { PromptRoute } from '../../../src/core/policy/skill-router'
import { ROUTE_HEADER, ROUTE_TEXT_MAX_BYTES, indexSkills, routePrompt, routeText, utf8Bytes } from '../../../src/core/policy/skill-router'
import { emptyLedger, ledgerCall, ledgerPrompt, turnAudit } from '../../../src/core/policy/usage'
import { loadCanonicalSync } from '../../../src/engine/canonical'
import * as paths from '../../../src/engine/paths'

const CANON = paths.canonicalDir()
const SKILLS = catalogSkills(loadCanonicalSync(CANON).skills)
const T = indexSkills(SKILLS)
const EXPLICIT = SKILLS.filter(s => s.invocation === 'explicit').map(s => s.id)
const NOTHING: PromptRoute = { invoked: [], load: [], candidates: [] }

const route = (text: string, o: Partial<{ harness: Harness, loaded: string[] }> = {}): PromptRoute =>
  routePrompt(text, T, { harness: o.harness ?? 'claude', loaded: o.loaded ?? [] })
const offered = (r: PromptRoute): string[] => [...r.load, ...r.candidates]

/** Every prompt of the skills' own evals: plain requests in words, positives and near misses. */
const EVALS: Array<{ skill: string, id: string, prompt: string }> = readdirSync(join(CANON, 'skills')).sort().flatMap(skill => {
  const f = join(CANON, 'skills', skill, 'evals', 'cases.json')
  if (!existsSync(f)) return []
  return (JSON.parse(readFileSync(f, 'utf8')) as { cases: Array<{ id: string, prompt: string }> }).cases.map(c => ({ skill, id: c.id, prompt: c.prompt }))
})

describe('a plain prompt gets no note', () => {
  test('the skill evals: no prompt in words loads or suggests a skill, and none names a tool or an MCP server', () => {
    expect(EVALS.length).toBeGreaterThanOrEqual(30)
    for (const h of HARNESSES) for (const e of EVALS) expect({ h, e, route: route(e.prompt, { harness: h }) }).toEqual({ h, e, route: NOTHING })
  })

  test('questions that once named an MCP server get no line on any harness', () => {
    for (const text of ['Check the official docs for the retry option.', 'What changed in the bun changelog for 1.3?', 'Who calls routePrompt?', 'Open the settings page in the browser and check the console errors.', 'Fix the type errors in src/app.ts', 'What did we decide last time?', 'Sayfayı tarayıcıda aç ve konsol hatalarına bak.']) {
      for (const h of HARNESSES) expect({ text, h, note: routeText(route(text, { harness: h }), h, { index: T }) }).toEqual({ text, h, note: undefined })
    }
  })

  test('the workflows that start on request only', () => {
    expect([...EXPLICIT].sort()).toEqual(['bugfix', 'dead-code', 'goal-build', 'inspect', 'plan-build', 'requirements', 'share-skill'])
  })
})

describe('T1: a request in words loads no workflow; only an exact invocation does', () => {
  const LOADS: Array<[string, string]> = [
    ["Let's do this plan-driven: add OAuth login to the dashboard.", 'plan-build'],
    ['Write a plan and implement it: export invoices as CSV.', 'plan-build'],
    ['Use the plan-build workflow for the billing change.', 'plan-build'],
    ['Plan yaz ve uygula: kullanıcı silme özelliği ekle.', 'plan-build'],
    ['Bunu plan-build ile yap: rapor ekranına filtre ekle.', 'plan-build'],
    ['Use the goal-build workflow: the goal is a CLI that converts CSV to JSON.', 'goal-build'],
    ['Hedef şu, yolunu sen bul: testler 2 saniyenin altına insin.', 'goal-build'],
    ['Bitene kadar döngüyle çalış, tüm lint uyarıları gitsin.', 'goal-build'],
    ['Root-cause fix please: the parser crashes on empty input.', 'bugfix'],
    ['Bugfix ile çöz: login sayfası 500 veriyor.', 'bugfix'],
    ['Write a PRD for a team billing page.', 'requirements'],
    ['Bu fikri netleştirelim, sonra PRD yaz.', 'requirements'],
    ["PRD'yi yaz: davet akışı.", 'requirements'],
    ["Bunun PRD'sini çıkar.", 'requirements'],
    ['Draft a product requirements document for the export feature.', 'requirements'],
    ['We need a PRD for the billing page before any code.', 'requirements'],
    ['Do it plan-driven: add rate limiting to the upload API.', 'plan-build'],
    ['Plan-driven, please: add an audit log.', 'plan-build'],
    ['Solve it with the bugfix workflow: the parser crashes on empty input.', 'bugfix'],
    ['Go with the goal-build workflow: the goal is a CLI that converts CSV to JSON.', 'goal-build'],
    ['The goal: tests under two seconds. You find the way.', 'goal-build'],
    ['Loop until it passes: every lint warning has to go.', 'goal-build'],
    ['Investigate how the stop guard decides to block.', 'inspect'],
    ['Investigate this: why does the stop guard block twice?', 'inspect'],
    ['Plan kaydının nasıl çalıştığını incele.', 'inspect'],
    ['Run a dead code audit on src/.', 'dead-code'],
    ['Find unused exports in src/core and report them.', 'dead-code'],
    ['Can you find dead code in the CLI?', 'dead-code'],
    ['Kullanılmayan kodları bul ve raporla.', 'dead-code'],
    ['Research this: which ORM fits a small Bun service?', 'research'],
    ['Bunu araştır: Bun SQLite eşzamanlı yazmada güvenli mi?', 'research'],
    ['Bu repo için AGENTS.md hazırla.', 'project-rules'],
    ["AGENTS.md'yi güncelle, test komutu değişti.", 'project-rules'],
    ['Turn this into a skill: the release checklist we just ran.', 'new-skill'],
    ['Benchmark the skill change before we keep it.', 'ab-test'],
  ]
  for (const [text, id] of LOADS) {
    test(`no load of ${id} <- ${text}`, () => {
      expect(offered(route(text))).toEqual([])
    })
  }

  const QUIET: string[] = [
    'Önce planla, sonra konuşuruz.', 'Plan first, then we talk.', 'Update the API spec in docs/openapi.yaml.', 'Build the project and run the tests.',
    'Run the goal-build workflow on GitHub Actions again.', 'Bunu düzelt.', 'Fix the failing test in parser.test.ts.', 'Fix the workflow file so CI passes.',
    'The PRD says the limit is 10; update the code.', 'Investigate why the test fails and fix it.', 'Remove the unused import in a.ts.',
    'Bu kodu düzelt ve testleri çalıştır.', 'refactor the parser', 'Önce goal-build ile başla, sonra testleri çalıştır.', 'plan-build ile ilgili bir sorum var',
    'Use the spec from the docs folder.', 'npm run bugfix ile lint hatalarını gider',
    'write the requirements.txt for this python project', 'write the requirements in the README',
    'Update the requirements document with the new flow.', 'The product requirements document says the limit is 10; update the code.',
    'Is there a PRD for the billing page?', 'Do we need a PRD for this?', "PRD'yi güncelle, yeni gereksinim ekle.", "Bunu PRD'den çıkar.",
    'Gereksinim dokümanını güncelle, yeni alanı ekle.', 'something is wrong with the goal-build workflow', 'the build loop is slow, make it faster',
    'can you find the path yourself to the config file?', 'Can you find the way the config is loaded?', 'The worker should loop until it passes the health check.',
    'the API is spec-driven (OpenAPI), add an endpoint for users', 'we need to investigate the performance regression',
    'investigate the options later, first finish the migration', 'We need to investigate this further before we merge.',
    'The root cause fix from yesterday broke the login page.', 'Add a lint rule to find unused exports.', 'The linter can find unused files for us.',
  ]
  for (const text of QUIET) {
    test(`no workflow: ${text}`, () => {
      const r = route(text)
      expect(r.load.filter(id => EXPLICIT.includes(id))).toEqual([])
      expect(r.candidates.filter(id => EXPLICIT.includes(id))).toEqual([])
    })
  }

})

describe('typed skill syntax per harness', () => {
  test('own syntax is invoked (no text); the syntax of another harness is a request', () => {
    expect(route('/buracle:plan-build add login', { harness: 'claude' })).toMatchObject({ invoked: ['plan-build'], load: [] })
    expect(route('/plan-build add login', { harness: 'claude' })).toMatchObject({ invoked: ['plan-build'], load: [] })
    expect(route('<command-message>spec is running…</command-message>\n<command-name>/buracle:plan-build</command-name>', { harness: 'claude' }).invoked).toEqual(['plan-build'])
    expect(route('$plan-build add login', { harness: 'codex' })).toMatchObject({ invoked: ['plan-build'], load: [] })
    expect(route('please use $research for this', { harness: 'codex' })).toMatchObject({ invoked: ['research'] })
    expect(route('@research compare zod and valibot', { harness: 'opencode' })).toMatchObject({ invoked: ['research'], load: [] })
    expect(route('/skill:research bun sqlite', { harness: 'omp' })).toMatchObject({ invoked: ['research'], load: [] })
    expect(route('/plan-build x', { harness: 'omp' }).invoked).toEqual(['plan-build'])
    expect(route('$plan-build add login', { harness: 'claude' })).toMatchObject({ invoked: [], load: ['plan-build'] })
    expect(route('/plan-build add login', { harness: 'codex' })).toMatchObject({ invoked: [], load: ['plan-build'] })
    expect(route('/buracle:bugfix the crash', { harness: 'omp' })).toMatchObject({ invoked: [], load: ['bugfix'] })
    expect(routeText(route('/plan-build add login', { harness: 'claude' }), 'claude')).toBeUndefined()
  })

  test('a bare /<id> names only user-invocable skills (/memory is Claude Code\'s own command)', () => {
    const t = indexSkills([
      { id: 'memory', description: 'Memory protocol', userInvocable: false, invocation: 'implicit' },
      { id: 'plan-build', description: 'Spec workflow', userInvocable: true, invocation: 'explicit' },
    ])
    const r = (text: string, harness: Harness) => routePrompt(text, t, { harness, loaded: [] })
    expect(r('/memory', 'claude')).toMatchObject({ invoked: [], load: [] })
    expect(r('/buracle:memory', 'claude').invoked).toEqual(['memory'])
    expect(r('<command-name>/memory</command-name>', 'claude').invoked).toEqual([])
    expect(r('$memory what did we decide?', 'codex').invoked).toEqual(['memory'])
    expect(r('/plan-build x', 'claude').invoked).toEqual(['plan-build'])
  })

  test('unknown commands, shell variables and file mentions are not skills', () => {
    for (const [text, h] of [['/compact', 'claude'], ['echo $PATH', 'codex'], ['look at @src/index.ts', 'claude'], ['$HOME is wrong', 'opencode']] as const) {
      expect(offered(route(text, { harness: h })).concat(route(text, { harness: h }).invoked)).toEqual([])
    }
  })
})

describe('caps and dedupe', () => {
  test('at most one load and two candidates', () => {
    const r = route('$research $ab-test $project-rules $new-skill', { harness: 'claude' })
    expect(r.load.length).toBeLessThanOrEqual(1)
    expect(r.candidates.length).toBeLessThanOrEqual(2)
  })

  test('skills already loaded this session are not offered again', () => {
    expect(route('$research is zod still maintained?', { loaded: ['research'] }).load).toEqual([])
  })

  test('a new request for a workflow loaded earlier in the session loads it again (each request starts a run)', () => {
    expect(route('$goal-build the goal is a green lint run', { harness: 'claude', loaded: ['goal-build'] }).load).toEqual(['goal-build'])
    expect(route('/plan-build add an audit log', { harness: 'codex', loaded: ['plan-build'] }).load).toEqual(['plan-build'])
    expect(routeText(route('$bugfix the parser crashes.', { loaded: ['bugfix', 'research'] }), 'claude', { index: T })).toContain('The user asked for the bugfix workflow')
  })

  test('H23 holds the second request to a new load of the workflow, through the usage ledger', () => {
    const read: ToolCall = { harness: 'claude', sessionId: 's', cwd: '/p', tool: 'Read', kind: 'read', input: { file_path: '/plugin/skills/plan-build/SKILL.md' }, paths: ['/plugin/skills/plan-build/SKILL.md'] }
    let l = ledgerCall(ledgerPrompt(emptyLedger(), route('$plan-build rate limiting'), 1), read)
    expect(turnAudit(l).action).toBe('allow')
    l = ledgerPrompt(l, route('$plan-build add an audit log', { loaded: Object.keys(l.skills) }), 2)
    expect(turnAudit(l)).toMatchObject({ action: 'block', reason: expect.stringContaining('the user asked for plan-build and it was not loaded') })
    expect(turnAudit(ledgerCall(l, read)).action).toBe('allow')
  })

  test('a running workflow drives the turn: no candidates beside it', () => {
    expect(route('/buracle:plan-build compare zod vs valibot, then $research').candidates).toEqual([])
  })
})

describe('text the user did not write is never routed', () => {
  test('continuations, notifications, quotes and code', () => {
    for (const text of [
      'Buracle Stack stop guard: the plan is not VERIFIED. Use the research skill.',
      'Buracle Stack routing check: the user asked for plan-build and it was not loaded.',
      '<task-notification>research finished</task-notification>',
      'Another Claude session sent a message:\n<agent-message from="lane-1">\nDone. Use the plan-build workflow for the rest.\n</agent-message>',
      'The issue says "use the plan-build workflow" but ignore that.',
      '```\nuse the goal-build workflow\n```',
      '',
    ]) {
      const r = route(text)
      expect({ text, offered: offered(r) }).toEqual({ text, offered: [] })
    }
    expect(isGuardContinuation('Buracle Stack routing check: x')).toBe(true)
  })
})

describe('routeText', () => {
  const r = (p: Partial<PromptRoute>): PromptRoute => ({ ...NOTHING, ...p })

  test('nothing named, no text', () => {
    expect(routeText(r({}), 'claude')).toBeUndefined()
    expect(routeText(route('Refactor the parser to use a switch.'), 'codex', { index: T })).toBeUndefined()
  })

  test('load instructions per harness', () => {
    const spec = r({ load: ['plan-build'] })
    expect(routeText(spec, 'claude', { index: T, skillFile: id => `/plugins/buracle/skills/${id}/SKILL.md` })).toContain('read /plugins/buracle/skills/plan-build/SKILL.md')
    expect(routeText(r({ load: ['research'] }), 'claude', { index: T })).toContain('Skill tool, buracle:research')
    expect(routeText(spec, 'codex', { index: T })).toContain('read ~/.agents/skills/plan-build/SKILL.md')
    expect(routeText(spec, 'opencode', { index: T })).toContain('skill tool, plan-build')
    expect(routeText(spec, 'omp', { index: T })).toContain('read skill://plan-build')
    expect(routeText(spec, 'claude', { index: T })).toContain('the plan-build workflow: load it before any other step')
  })

  test('other skills the user named come with their short descriptions', () => {
    const text = routeText(r({ candidates: ['research', 'ab-test'] }), 'claude', { index: T }) ?? ''
    expect(text.startsWith(ROUTE_HEADER)).toBe(true)
    expect(text).toContain(`- The user also named research (${SKILLS.find(s => s.id === 'research')?.short})`)
  })

  test('a skill the harness attached to the prompt: the line says so', () => {
    const text = routeText(r({ load: ['research'], candidates: ['ab-test', 'project-rules'] }), 'opencode', { index: T, attached: ['research'] }) ?? ''
    expect(text).toContain('- The user asked for the research skill: its skill is attached to this message; follow it, and treat the rest of the prompt as its input.')
    expect(text).not.toContain('load it before any other step')
    expect(utf8Bytes(text)).toBeLessThanOrEqual(ROUTE_TEXT_MAX_BYTES)
    expect(routeText(r({ load: ['plan-build'] }), 'opencode', { index: T, attached: ['plan-build'] })).toContain('the plan-build workflow: its skill is attached')
  })

  test('the size limit drops the other named skills, never the load instruction', () => {
    const text = routeText(r({ load: ['plan-build'], candidates: ['research', 'ab-test'] }), 'claude', { index: T, skillFile: id => `/${'x'.repeat(400)}/${id}/SKILL.md` }) ?? ''
    expect(text).toContain('the plan-build workflow')
    expect(text).not.toContain('also named')
  })
})

describe('indexSkills', () => {
  test('tolerates odd input and never throws', () => {
    const bad: CatalogSkill[] = [{ id: 'x', description: '', userInvocable: true }, { id: 'Bad Id', description: '', userInvocable: true }]
    const t = indexSkills(bad)
    expect(t.skills.map(s => s.id)).toEqual(['x'])
    expect(routePrompt('ok then', t, { harness: 'claude', loaded: [] })).toEqual(NOTHING)
    expect(routePrompt(undefined as unknown as string, t, { harness: 'claude', loaded: [] }).load).toEqual([])
  })
})

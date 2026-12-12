import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { catalogSkills } from '../../../src/core/catalog'
import type { ToolCall } from '../../../src/core/events'
import { HARNESSES } from '../../../src/core/events'
import { harnessProfile } from '../../../src/core/harness/index'
import {
  ROUTE_HEADER, compileTriggers, deliveredDomain, domainCallText, domainState, domainsForCall, parseSkillTriggers, promptPaths, routePrompt, routeText, validateSkillTriggers,
  type CompiledTriggers, type DomainState,
} from '../../../src/core/policy/skill-router'
import { emptyLedger, ledgerPrompt, markDomainNamed } from '../../../src/core/policy/usage'
import { loadCanonicalSync } from '../../../src/engine/canonical'
import * as paths from '../../../src/engine/paths'

const BUNDLE = loadCanonicalSync(paths.canonicalDir())
const T: CompiledTriggers = compileTriggers(catalogSkills(BUNDLE.skills), BUNDLE.routing)
const FRESH: DomainState = { named: [] }

const domainOf = (text: string, o: { loaded?: string[], named?: string[] } = {}): string[] =>
  routePrompt(text, T, { harness: 'claude', loaded: o.loaded ?? [], available: [], domain: { named: o.named ?? [] } }).domain ?? []

const call = (kind: ToolCall['kind'], files: string[], input: Record<string, unknown> = {}): ToolCall =>
  ({ harness: 'claude', sessionId: 's1', cwd: '/work/app', tool: 'Edit', kind, input, paths: files.map(f => `/work/app/${f}`) })
const onEdit = (files: string[], input: Record<string, unknown> = {}, state = FRESH): string[] =>
  domainsForCall(call('edit', files, input), T, { base: { root: '/work/app', cwd: '/work/app' }, loaded: [], state, reads: [] }).map(h => h.id)

// Per skill: a prompt that must name it (English and Turkish), a near miss that must not, a file of its work that an
// edit names it for, and a near-miss file that must not.
const CASES: Record<string, { en: string, tr: string, near: string, file: string, nearFile: string }> = {
  'testing-quality': { en: 'write unit tests for the parser', tr: 'parser icin birim testleri yaz', near: 'run the tests and paste the output', file: 'src/parser.test.ts', nearFile: 'src/parser.ts' },
  'devops-delivery': { en: 'our github actions job times out', tr: 'surekli entegrasyon adimi cok yavas', near: 'deploy this branch when you are done', file: '.github/workflows/ci.yml', nearFile: 'docs/workflows.md' },
  'cloud-infrastructure': { en: 'add a terraform module for the bucket', tr: 'bulut maliyetini dusurmek istiyorum', near: 'store the file in the cloud folder', file: 'infra/main.tf', nearFile: 'src/cloud.ts' },
  'data-engineering': { en: 'write a migration that adds an index to orders', tr: 'bu sql sorgusunu hizlandir', near: 'read the migration guide for react 19', file: 'db/migrations/0042_add_index.sql', nearFile: 'src/migrate-config.ts' },
  'frontend-engineering': { en: 'the modal fails keyboard navigation', tr: 'erisilebilirlik sorunlarini duzelt', near: 'update the user interface of the cli help', file: 'src/components/Modal.tsx', nearFile: 'src/components.md' },
  'backend-engineering': { en: 'add exponential backoff to the webhook handler', tr: 'mesaj kuyrugu tuketicisini duzelt', near: 'call the api with curl and show me', file: 'src/handlers/orders.ts', nearFile: 'src/handlers.md' },
  'llmops': { en: 'tighten the system prompt of the summarizer', tr: 'prompt sablonunu guncelle', near: 'what model are you running on', file: 'prompts/summarize.prompt', nearFile: 'src/prompt-toolkit-cli.ts' },
  'mlops': { en: 'we see data drift in the churn model', tr: 'modeli yeniden egit', near: 'update the data model of the settings page', file: 'notebooks/churn.ipynb', nearFile: 'src/model.ts' },
  'observability-reliability': { en: 'define an slo and burn rate alerts for checkout', tr: 'hata butcesi tukeniyor', near: 'log in to the staging box', file: 'monitoring/alerts/checkout.rules.yml', nearFile: 'src/logger-name.ts' },
  'performance-engineering': { en: 'the p99 latency doubled after the release', tr: 'bu serviste darbogaz nerede', near: 'make the button text bigger', file: 'bench/parse.bench.ts', nearFile: 'src/benchmarks.md' },
  'security-engineering': { en: 'review the login form for xss', tr: 'kimlik doğrulama akışını incele', near: 'the security section of the readme has a typo', file: 'src/auth/session.ts', nearFile: 'src/author.ts' },
  'system-architecture': { en: 'write an architecture decision record for the queue choice', tr: 'mimari karar kaydini yaz', near: 'how does the router work', file: 'docs/adr/0007-queue.md', nearFile: 'docs/adrs.txt' },
}

describe('the domain-skill table (canonical/skill-triggers.yaml domains)', () => {
  test('all twelve domain skills are compiled, every one implicit, with topics in English and Turkish and file globs', () => {
    const domain = T.skills.filter(s => s.domain !== undefined)
    expect(domain.map(s => s.id).sort()).toEqual(Object.keys(CASES).sort())
    for (const s of domain) expect({ id: s.id, explicit: s.explicit, topic: s.domain?.topic !== undefined, paths: s.domain?.paths !== undefined }).toEqual({ id: s.id, explicit: false, topic: true, paths: true })
    const raw = parseSkillTriggers(parseYaml(readFileSync(join(paths.canonicalDir(), 'skill-triggers.yaml'), 'utf8')))
    for (const [id, t] of Object.entries(raw.table.domains)) expect({ id, langs: Array.isArray(t.topic) && t.topic.length > 0 }).toEqual({ id, langs: true })
  })

  for (const [id, c] of Object.entries(CASES)) {
    test(`${id}: prompt and file positives name it; near misses do not`, () => {
      expect({ prompt: c.en, got: domainOf(c.en) }).toEqual({ prompt: c.en, got: [id] })
      expect({ prompt: c.tr, got: domainOf(c.tr) }).toEqual({ prompt: c.tr, got: [id] })
      expect({ prompt: c.near, got: domainOf(c.near) }).toEqual({ prompt: c.near, got: [] })
      expect({ file: c.file, got: onEdit([c.file]) }).toEqual({ file: c.file, got: [id] })
      expect({ file: c.nearFile, got: onEdit([c.nearFile]) }).toEqual({ file: c.nearFile, got: [] })
    })
  }

  test('validation: unknown skills, explicit skills, bad globs and bad package names are reported', () => {
    const errs = validateSkillTriggers({
      version: 1,
      domains: { ghost: { topic: ['x'] }, 'plan-build': { topic: ['plan'] }, 'testing-quality': { paths: ['/abs/**', '[bad'], imports: ['Not A Package'], extra: 1 }, 'mlops': {} },
    }, { skills: [{ id: 'plan-build', invocation: 'explicit' }, { id: 'testing-quality', invocation: 'implicit' }, { id: 'mlops', invocation: 'implicit' }] }).join('\n')
    for (const needle of ['domains.ghost: no canonical skill', 'domains.plan-build: plan-build is explicit-only', 'write a project-relative glob', 'expected a package name', 'domains.testing-quality.extra: unknown key', 'domains.mlops: needs topic, paths or imports']) expect(errs).toContain(needle)
  })
})

describe('the prompt signal (H22)', () => {
  test('a project path in the prompt names the skill of its work; a URL, a version or fenced code does not', () => {
    expect(domainOf('look at .github/workflows/release.yml, it fails')).toEqual(['devops-delivery'])
    expect(domainOf('the bug is in `src/auth/token.ts`')).toEqual(['security-engineering'])
    expect(domainOf('see https://example.com/tests/a.test.ts')).toEqual([])
    expect(domainOf('bump the version to 1.2.3')).toEqual([])
    expect(domainOf('explain this:\n```\nimport x from "tests/a.test.ts"\n```')).toEqual([])
    expect(promptPaths('edit tests/a.test.ts and Dockerfile.dev, then https://x.io/a/b.ts')).toEqual(['tests/a.test.ts', 'Dockerfile.dev'])
  })

  test('at most two skills, earliest mention first', () => {
    expect(domainOf('review the auth flow for sql injection, write unit tests for it, and add an slo')).toEqual(['security-engineering', 'testing-quality'])
  })

  test('a skill the session loaded or was told about, or one the user invoked, is not named again', () => {
    expect(domainOf('fix the flaky test', { named: ['testing-quality'] })).toEqual([])
    expect(domainOf('fix the flaky test', { loaded: ['testing-quality'] })).toEqual([])
    expect(routePrompt('$testing-quality fix the flaky test', T, { harness: 'codex', loaded: [], available: [], domain: FRESH }).domain).toBeUndefined()
    // A prompt that starts a workflow gets no domain line; its edits still name the skills of their files.
    expect(routePrompt('/plan-build add rate limiting to the webhook handler', T, { harness: 'claude', loaded: [], available: [], domain: FRESH }).domain).toBeUndefined()
  })

  test('without a domain state (skills.autoload off) nothing is named', () => {
    expect(routePrompt('fix the flaky test', T, { harness: 'claude', loaded: [], available: [] }).domain).toBeUndefined()
    expect(domainState(emptyLedger(), false)).toBeUndefined()
    expect(domainState(emptyLedger(), true)).toEqual({ named: [] })
  })

  test('the ledger records a named skill once its note was delivered, so the next prompt of the session names it no more', () => {
    const route = routePrompt('fix the flaky test', T, { harness: 'claude', loaded: [], available: [], domain: domainState(emptyLedger(), true) })
    const note = routeText(route, 'claude', BUNDLE.routing, { triggers: T }) ?? ''
    // Recording the prompt is not delivery: a note the context budget dropped names nothing.
    expect(domainState(ledgerPrompt(emptyLedger(), route, 1), true)).toEqual({ named: [] })
    expect(deliveredDomain(route, note, ['another part'])).toEqual([])
    const l = markDomainNamed(ledgerPrompt(emptyLedger(), route, 1), deliveredDomain(route, note, ['another part', note]))
    expect(domainState(l, true)).toEqual({ named: ['testing-quality'] })
    expect(routePrompt('the flaky test again', T, { harness: 'claude', loaded: [], available: [], domain: domainState(l, true) }).domain).toBeUndefined()
  })

  test('the note names the skill in each harness\'s own load syntax and keeps its line within the note', () => {
    for (const h of HARNESSES) {
      const text = routeText({ invoked: [], load: [], candidates: [], categories: [], domain: ['testing-quality', 'security-engineering'] }, h, BUNDLE.routing, { triggers: T }) ?? ''
      expect(text.startsWith(ROUTE_HEADER)).toBe(true)
      expect(text).toContain(`- Domain skills for this task: load testing-quality (${harnessProfile(h).skills.load('testing-quality', false, undefined)}) and security-engineering (${harnessProfile(h).skills.load('security-engineering', false, undefined)}) before you start, and apply them.`)
    }
  })
})

describe('the file signal (H24)', () => {
  test('an edit whose new text imports a package of the skill\'s work names it, in JavaScript and Python', () => {
    expect(onEdit(['src/summarize.ts'], { new_string: "import Anthropic from '@anthropic-ai/sdk'\n" })).toEqual(['llmops'])
    expect(onEdit(['app/train_model.py'], { content: 'import torch\nfrom sklearn.model_selection import train_test_split\n' })).toEqual(['mlops'])
    expect(onEdit(['src/notes.ts'], { new_string: "const openai = 'a word in a string'\n" })).toEqual([])
  })

  test('a patch counts only the lines it adds: removing an import names nothing, adding one names its skill', () => {
    const patch = (body: string) => `*** Begin Patch\n*** Update File: src/server.ts\n@@\n${body}\n*** End Patch\n`
    const onPatch = (input: Record<string, unknown>) => domainsForCall(call('patch', ['src/server.ts'], input), T, { base: { root: '/work/app', cwd: '/work/app' }, loaded: [], state: FRESH, reads: [] }).map(h => h.id)
    expect(onPatch({ command: patch("-import express from 'express'\n const port = 3000") })).toEqual([])
    expect(onPatch({ command: patch(" import express from 'express'\n-const port = 3000\n+const port = 8080") })).toEqual([])
    expect(onPatch({ command: patch("+import express from 'express'") })).toEqual(['backend-engineering'])
    // The keys and shapes the hosts use for a patch or a new text (src/adapters/shared/write-content.ts).
    expect(onPatch({ patchText: patch("+import express from 'express'") })).toEqual(['backend-engineering'])
    expect(onPatch({ command: ['apply_patch', patch("+import express from 'express'")] })).toEqual(['backend-engineering'])
    expect(onPatch({ patchText: patch("-import express from 'express'") })).toEqual([])
    expect(onEdit(['src/server.ts'], { new_text: "import express from 'express'\n" })).toEqual(['backend-engineering'])
  })

  test('the skip globs apply before the imports: a test that imports a web framework is testing work only', () => {
    expect(onEdit(['src/server.test.ts'], { new_string: "import express from 'express'\n" })).toEqual(['testing-quality'])
    expect(onEdit(['src/server.ts'], { new_string: "import express from 'express'\n" })).toEqual(['backend-engineering'])
  })

  test('a test file is testing work only: the skip globs keep the other domains out', () => {
    expect(onEdit(['src/handlers/orders.test.ts'])).toEqual(['testing-quality'])
    expect(onEdit(['src/components/Modal.spec.tsx'])).toEqual(['testing-quality'])
  })

  test('a read names a skill only at the second file of its work in one turn', () => {
    const o = (reads: string[]) => ({ base: { root: '/work/app', cwd: '/work/app' }, loaded: [], state: FRESH, reads })
    const read = call('read', ['src/a.test.ts'])
    expect(domainsForCall(read, T, o(['/work/app/src/a.test.ts'])).map(h => h.id)).toEqual([])
    expect(domainsForCall(read, T, o(['/work/app/src/b.test.ts', '/work/app/src/a.test.ts'])).map(h => h.id)).toEqual(['testing-quality'])
  })

  test('a skill already named or loaded, and calls that touch no file, name nothing', () => {
    expect(onEdit(['src/a.test.ts'], {}, { named: ['testing-quality'] })).toEqual([])
    expect(domainsForCall(call('bash', []), T, { base: { cwd: '/work/app' }, loaded: [], state: FRESH, reads: [] })).toEqual([])
  })

  test('the tool-time note names the file and the load syntax of the harness', () => {
    expect(domainCallText([{ id: 'testing-quality', file: 'src/a.test.ts' }], 'codex')).toBe('Buracle Stack: `src/a.test.ts` is domain-skill work: load testing-quality (read ~/.agents/skills/testing-quality/SKILL.md) before you go on, and apply it to the change.')
    expect(domainCallText([], 'claude')).toBeUndefined()
  })
})

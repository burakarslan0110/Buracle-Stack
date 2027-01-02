import { describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultConfig } from '../../src/core/config'
import { loadConfig, loadConfigSync, refreshRuntimeConfigIfStale, runtimeConfigSnapshot, writeRuntimeConfig } from '../../src/engine/config'
import * as paths from '../../src/engine/paths'
import { removeRetiredConfig } from '../../src/engine/config-edit'
import { withEnv, withSandbox } from '../helpers/sandbox'

function writeUserConfig(buracleHome: string, text: string): void {
  mkdirSync(buracleHome, { recursive: true })
  writeFileSync(join(buracleHome, 'config.yaml'), text)
}

describe('loadConfig', () => {
  test('canonical defaults without a user config', () => withSandbox(async ({ buracleHome }) => {
    const r = await loadConfig()
    expect(r.errors).toEqual([])
    expect(r.config).toEqual(defaultConfig())
    expect(r.files).toEqual({ canonical: join(paths.repoRoot(), 'canonical', 'buracle.yaml'), user: join(buracleHome, 'config.yaml'), userExists: false })
  }))

  test('user overrides are deep-merged; lists are replaced', () => withSandbox(({ buracleHome }) => {
    writeUserConfig(buracleHome, '# mine\nstatusline:\n  style: full\ncheckers:\n  languages: [go]\nharnesses:\n  omp: { enabled: false }\nrepo: /src/buracle\n')
    const r = loadConfigSync()
    expect(r.errors).toEqual([])
    expect(r.files.userExists).toBe(true)
    expect(r.config.statusline.style).toBe('full')
    expect(r.config.checkers.languages).toEqual(['go'])
    expect(r.config.checkers.enabled).toBe(true)
    expect(r.config.harnesses.omp.enabled).toBe(false)
    expect(r.config.harnesses.claude.enabled).toBe(true)
    expect(r.config.repo).toBe('/src/buracle')
  }))

  test('invalid values are dropped one by one and reported', () => withSandbox(({ buracleHome }) => {
    writeUserConfig(buracleHome, 'plan:\n  modelSwitch: maximum\nstatusline:\n  style: compact\nunknownThing: 1\n')
    const r = loadConfigSync()
    expect(r.config.plan.modelSwitch).toBe('off')
    expect(r.config.statusline.style).toBe('compact')
    expect(r.errors.length).toBe(2)
    expect(r.errors.every(e => e.startsWith(join(buracleHome, 'config.yaml')))).toBe(true)
    expect(r.errors.some(e => e.includes('plan.modelSwitch'))).toBe(true)
    expect(r.errors.some(e => e.includes('unknownThing: unknown key'))).toBe(true)
  }))

  test('an unknown key says it is ignored and may have been renamed or removed', () => withSandbox(({ buracleHome }) => {
    writeUserConfig(buracleHome, 'statuslin:\n  style: compact\n')
    const r = loadConfigSync()
    expect(r.warnings).toEqual([])
    expect(r.errors).toEqual([`${join(buracleHome, 'config.yaml')}: statuslin: unknown key (ignored; misspelled, renamed or removed? \`buracle config get\` prints the valid keys)`])
    expect(r.config.statusline.style).toBe('buracle')
    expect(loadConfigSync().warnings).toEqual([])
  }))

  test('keys that became code constants still load from an old config.yaml: each is reported and ignored, the rest applies', () => withSandbox(({ buracleHome }) => {
    writeUserConfig(buracleHome, [
      'statusline:\n  style: full',
      'context:\n  warnPct: 70\n  criticalPct: 90',
      'plan:\n  runaway:\n    perPlan: 3\n  worktreeDir: ~/trees',
      'checkers:\n  timeoutMs: 5000\n  languages: [go]',
      'memory:\n  ui:\n    port: 41800',
      'workflow:\n  foldAfterSec: 60',
      'index:\n  minIntervalMin: 1\n  maxChildren: 2\n  exclude: [vendor]',
    ].join('\n') + '\n')
    const r = loadConfigSync()
    const file = join(buracleHome, 'config.yaml')
    const ignored = (key: string) => `${file}: ${key}: unknown key (ignored; misspelled, renamed or removed? \`buracle config get\` prints the valid keys)`
    expect([...r.errors].sort()).toEqual(['context', 'plan.runaway', 'plan.worktreeDir', 'checkers.timeoutMs', 'memory.ui.port', 'workflow.foldAfterSec', 'index.minIntervalMin', 'index.maxChildren'].map(ignored).sort())
    expect(r.config).toEqual({ ...defaultConfig(), statusline: { ...defaultConfig().statusline, style: 'full' }, checkers: { enabled: true, languages: ['go'] }, index: { exclude: ['vendor'] } })
  }))

  test('retired keys (`routing`, `plan.size`) load from an old config.yaml without an error or a warning, whatever they hold', () => withSandbox(({ buracleHome }) => {
    for (const old of ['routing:\n  strictness: nudge\n  reminders: false\nplan:\n  size: large\n', 'routing:\n  strictness: nonsense\n  skills: off\nplan:\n  size: 7\n', 'routing: off\n']) {
      writeUserConfig(buracleHome, `${old}checkers:\n  languages: [go]\n`)
      const r = loadConfigSync()
      expect({ old, errors: r.errors, warnings: r.warnings }).toEqual({ old, errors: [], warnings: [] })
      expect(r.config).toEqual({ ...defaultConfig(), checkers: { enabled: true, languages: ['go'] } })
    }
  }))

  test('removeRetiredConfig takes the retired keys out of config.yaml and keeps the rest with its comments', () => withSandbox(async ({ buracleHome }) => {
    writeUserConfig(buracleHome, '# mine\nrouting:\n  strictness: nudge\nplan:\n  size: large # big\n  planApproval: false\n# checks\ncheckers:\n  languages: [go]\n')
    expect(await removeRetiredConfig()).toEqual(['routing', 'plan.size'])
    const text = readFileSync(join(buracleHome, 'config.yaml'), 'utf8')
    expect(text).not.toMatch(/routing|size|strictness/)
    expect(text).toContain('# checks')
    expect(loadConfigSync().config.plan.planApproval).toBe(false)
    expect(await removeRetiredConfig()).toEqual([])
    expect(readFileSync(join(buracleHome, 'config.yaml'), 'utf8')).toBe(text)
  }))

  test('unparsable YAML is reported, never treated as empty overrides',() => withSandbox(({ buracleHome }) => {
    writeUserConfig(buracleHome, 'statusline: [unclosed\n')
    const r = loadConfigSync()
    expect(r.config).toEqual(defaultConfig())
    expect(r.errors.length).toBe(1)
    expect(r.errors[0]).toContain('invalid YAML')
  }))

  test('a missing canonical file falls back to built-in defaults with an error', () => withSandbox(({ root }) => {
    const r = loadConfigSync({ repoRoot: root, userConfigPath: join(root, 'none.yaml') })
    expect(r.config).toEqual(defaultConfig())
    expect(r.errors[0]).toContain('not found')
  }))
})

describe('runtime config snapshot', () => {
  test('writes resolved paths as stable JSON', () => withSandbox(async ({ home, buracleHome }) => {
    const cfg = defaultConfig()
    const file = await writeRuntimeConfig(cfg)
    expect(file).toBe(join(buracleHome, 'state', 'runtime-config.json'))
    const text = readFileSync(file, 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    const snap = JSON.parse(text) as ReturnType<typeof runtimeConfigSnapshot>
    expect(snap.v).toBe(1)
    expect(snap.config).toEqual(cfg)
    expect(snap.resolved).toEqual({
      buracleHome, brain: join(buracleHome, 'brain'), shim: join(buracleHome, 'bin', 'buracle'), repoRoot: paths.repoRoot(),
      claudeDir: join(home, '.claude'), codexHome: join(home, '.codex'), opencodeConfigDir: join(home, '.config', 'opencode'), ompAgentDir: join(home, '.omp', 'agent'),
      qwenHome: join(home, '.qwen'), piAgentDir: join(home, '.pi', 'agent'), agyDir: join(home, '.gemini', 'config'),
      bun: Bun.which('bun') ?? process.execPath,
    })
    expect(JSON.stringify(runtimeConfigSnapshot(cfg), null, 2) + '\n').toBe(text)
  }))

  test('a hand edit of config.yaml refreshes the snapshot: the installer\'s dirs stay, an older snapshot\'s vault goes', () => withSandbox(async ({ buracleHome, root }) => {
    const file = paths.runtimeConfigFile()
    mkdirSync(join(file, '..'), { recursive: true })
    const old = runtimeConfigSnapshot(defaultConfig())
    writeFileSync(file, JSON.stringify({ ...old, resolved: { ...old.resolved, claudeDir: join(root, 'cc'), vault: join(root, 'vault'), brain: '/stale/brain' } }))
    writeFileSync(join(buracleHome, 'config.yaml'), 'statusline:\n  style: full\n')
    utimesSync(file, new Date(), new Date(Date.now() - 10_000))
    expect(refreshRuntimeConfigIfStale()).toBe(true)
    const snap = JSON.parse(readFileSync(file, 'utf8')) as { config: { statusline: { style: string } }, resolved: Record<string, string> }
    expect(snap.config.statusline.style).toBe('full')
    expect(snap.resolved['claudeDir']).toBe(join(root, 'cc'))
    expect(snap.resolved['brain']).toBe(join(buracleHome, 'brain'))
    expect('vault' in snap.resolved).toBe(false)
    expect(refreshRuntimeConfigIfStale()).toBe(false)
  }))

  test('resolved harness dirs follow the environment of the writer; config repo wins over the checkout', () => withSandbox(async ({ root }) => {
    await withEnv({ CLAUDE_CONFIG_DIR: join(root, 'cc'), CODEX_HOME: join(root, 'cx'), XDG_CONFIG_HOME: join(root, 'xdg'), PI_CODING_AGENT_DIR: join(root, 'pi') }, () => {
      const r = runtimeConfigSnapshot({ ...defaultConfig(), repo: '/somewhere/buracle' }).resolved
      expect(r).toMatchObject({ claudeDir: join(root, 'cc'), codexHome: join(root, 'cx'), opencodeConfigDir: join(root, 'xdg', 'opencode'), ompAgentDir: join(root, 'pi'), repoRoot: '/somewhere/buracle' })
    })
  }))
})

describe('loadConfigSync reuses the runtime snapshot of its inputs', () => {
  const USER = 'statusline:\n  style: full\ncheckers:\n  languages: [go]\n'
  const snapshotFile = () => paths.runtimeConfigFile()
  const readSnapshot = () => JSON.parse(readFileSync(snapshotFile(), 'utf8')) as { stamp?: string, config: { statusline: { style: string } } }
  // A snapshot says "compact" while the files say otherwise only if the loader read the snapshot, not the files.
  function plant(style: string): void {
    const snap = readSnapshot()
    snap.config.statusline.style = style
    writeFileSync(snapshotFile(), JSON.stringify(snap))
  }

  test('a clean load carries a stamp, and the snapshot written from it gives the same result without parsing', () => withSandbox(async ({ buracleHome }) => {
    writeUserConfig(buracleHome, USER)
    const parsed = loadConfigSync()
    expect(parsed.stamp).toMatch(/^[0-9a-f]{64}$/)
    await writeRuntimeConfig(parsed)
    expect(readSnapshot().stamp).toBe(parsed.stamp)
    expect(loadConfigSync()).toEqual(parsed)
    plant('compact')
    expect(loadConfigSync().config.statusline.style).toBe('compact')
  }))

  test('an edited config.yaml, a removed one or another canonical file parse again instead of using the snapshot', () => withSandbox(async ({ buracleHome, root }) => {
    writeUserConfig(buracleHome, USER)
    await writeRuntimeConfig(loadConfigSync())
    plant('compact')
    writeUserConfig(buracleHome, USER + 'harnesses:\n  omp: { enabled: false }\n')
    const edited = loadConfigSync()
    expect(edited.config.statusline.style).toBe('full')
    expect(edited.config.harnesses.omp.enabled).toBe(false)
    rmSync(join(buracleHome, 'config.yaml'))
    expect(loadConfigSync().config.statusline.style).toBe('buracle')
    writeUserConfig(buracleHome, USER)
    expect(loadConfigSync().config.statusline.style).toBe('compact')
    const other = join(root, 'other-checkout')
    mkdirSync(join(other, 'canonical'), { recursive: true })
    writeFileSync(join(other, 'canonical', 'buracle.yaml'), 'statusline:\n  emoji: false\n')
    expect(loadConfigSync({ repoRoot: other }).config.statusline.emoji).toBe(false)
  }))

  test('problems are never hidden by a snapshot: a load with errors has no stamp and reports them every time', () => withSandbox(async ({ buracleHome }) => {
    writeUserConfig(buracleHome, 'statusline:\n  style: maximum\n')
    const first = loadConfigSync()
    expect(first.errors.length).toBe(1)
    expect(first.stamp).toBeUndefined()
    await writeRuntimeConfig(first)
    expect(readSnapshot().stamp).toBeUndefined()
    expect(loadConfigSync().errors).toEqual(first.errors)
  }))

  test('explicit options, an unreadable snapshot and one of another version or with a stale stamp are ignored', () => withSandbox(async ({ buracleHome, root }) => {
    writeUserConfig(buracleHome, USER)
    await writeRuntimeConfig(loadConfigSync())
    plant('compact')
    const elsewhere = join(root, 'elsewhere.yaml')
    writeFileSync(elsewhere, 'statusline:\n  style: buracle\n')
    expect(loadConfigSync({ userConfigPath: elsewhere }).config.statusline.style).toBe('buracle')
    const snap = JSON.parse(readFileSync(snapshotFile(), 'utf8')) as Record<string, unknown>
    for (const bad of [{ ...snap, v: 2 }, { ...snap, stamp: 'f'.repeat(64) }, { ...snap, config: { statusline: { style: 'maximum' } } }, 'not json', null]) {
      writeFileSync(snapshotFile(), typeof bad === 'string' ? bad : JSON.stringify(bad))
      expect(loadConfigSync().config.statusline.style).toBe('full')
    }
  }))

  test('a hand edit of config.yaml refreshes the snapshot with the new stamp', () => withSandbox(async ({ buracleHome }) => {
    writeUserConfig(buracleHome, USER)
    await writeRuntimeConfig(loadConfigSync())
    const before = readSnapshot().stamp
    writeUserConfig(buracleHome, 'statusline:\n  style: buracle\n')
    utimesSync(snapshotFile(), new Date(), new Date(Date.now() - 10_000))
    expect(refreshRuntimeConfigIfStale()).toBe(true)
    const after = readSnapshot()
    expect(after.config.statusline.style).toBe('buracle')
    expect(after.stamp).not.toBe(before)
    expect(after.stamp).toBe(loadConfigSync().stamp)
  }))
})

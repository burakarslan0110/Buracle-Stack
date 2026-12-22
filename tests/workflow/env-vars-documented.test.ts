import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dir, '..', '..')

// Variables the program sets for its own child processes, or that only the tests set. Everything else the code reads is
// for the user, and the Commands page of both guide editions has a row for it.
const INTERNAL: Readonly<Record<string, string>> = {
  BURACLE_BRAIN_LOCK_WAIT_MS: 'tests shorten the wait for the brain lock',
  BURACLE_DOCTOR_LIVE: 'set by `buracle doctor --live` for its own checks',
  BURACLE_FINALIZER: 'marks the detached memory finalizer',
  BURACLE_FINALIZER_WATCHDOG_MS: 'tests shorten the finalizer watchdog',
  BURACLE_GIT_TIMEOUT_MS: 'tests shorten the git timeout',
  BURACLE_INDEX_TEST: 'tests run the indexer without the toolchain',
  BURACLE_INSTALL_FORCE: 'the older name of BURACLE_FORCE',
  BURACLE_INSTALL_SOURCED: 'tests load the functions of the install script',
  BURACLE_LIB_ROOT: 'tests point the install script at another root',
  BURACLE_MCP_NO_CACHE: 'set by the doctor probe of an MCP server',
  BURACLE_MCP_PARENT_POLL_MS: 'tests shorten the parent watch',
  BURACLE_MEMORY_RUNNER: 'marks a memory model call, so its hooks stay quiet',
  BURACLE_NO_NOTIFY: 'set for the child processes of the memory; nothing reads it any more',
  BURACLE_OS_RELEASE: 'tests of the install script',
  BURACLE_PLATFORM: 'makes a test run as another host',
  BURACLE_REEXEC: 'marks the re-executed CLI',
  BURACLE_REVIEWER_AGENT: 'marks a second-opinion reviewer, so its shell is read-only',
  BURACLE_TOOLCHAIN_BACKGROUND: 'marks the background toolchain install',
  BURACLE_TXN_FAIL_AT: 'fault injection in the transaction tests',
  BURACLE_UI_STOP_AFTER_MS: 'the older name of BURACLE_UI_IDLE_MS',
}

function sources(dir: string): string[] {
  return readdirSync(dir).sort().flatMap(n => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(n) ? [p] : []
  })
}

/** `'BURACLE_X'` and `BURACLE_X:` (an env object) in TypeScript, `${BURACLE_X` in the install script. */
function variablesInCode(): Set<string> {
  const found = new Set<string>()
  for (const f of sources(join(REPO, 'src'))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/'(BURACLE_[A-Z_]*[A-Z])'|\b(BURACLE_[A-Z_]*[A-Z]): (?:'|undefined)/g)) found.add((m[1] ?? m[2]) as string)
  }
  for (const m of readFileSync(join(REPO, 'scripts', 'install.sh'), 'utf8').matchAll(/\$\{(BURACLE_[A-Z_]*[A-Z])/g)) found.add(m[1] as string)
  return found
}

function rowsOf(edition: string): string[] {
  const page = readFileSync(join(REPO, 'site', 'content', edition, 'commands.md'), 'utf8')
  return [...page.matchAll(/^\| `(BURACLE_[A-Z_]+)(?:=[^`]*)?` \|/gm)].map(m => m[1] as string).sort()
}

describe('environment variables', () => {
  test('every variable the code reads has a row in the guide or a reason to be internal', () => {
    const documented = new Set(rowsOf('en'))
    const missing = [...variablesInCode()].filter(v => !documented.has(v) && INTERNAL[v] === undefined).sort()
    expect(missing).toEqual([])
  })

  test('no row and no internal entry outlives its variable, and none is both', () => {
    const code = variablesInCode()
    expect(rowsOf('en').filter(v => !code.has(v))).toEqual([])
    expect(Object.keys(INTERNAL).filter(v => !code.has(v))).toEqual([])
    expect(rowsOf('en').filter(v => INTERNAL[v] !== undefined)).toEqual([])
  })

  test('both guide editions have the same rows', () => {
    expect(rowsOf('en').length).toBeGreaterThan(0)
    expect(rowsOf('tr')).toEqual(rowsOf('en'))
  })
})

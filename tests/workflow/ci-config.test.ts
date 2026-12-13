import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import type { Harness } from '../../src/core/events'

// .github/workflows/ci.yml cannot be run here; these tests pin what a push to a branch relies on: the install job
// installs the latest release of each harness, the jobs the release waits for exist, main only fast-forwards to
// a tested dev commit, and every push to dev deploys the website through .github/workflows/pages.yml. They also pin
// how a Dependabot update reaches dev with no review: a pull request against dev that CI merges once it passed.

const FILE = join(import.meta.dir, '..', '..', '.github', 'workflows', 'ci.yml')
const HAS_CI = existsSync(FILE)
const text = HAS_CI ? readFileSync(FILE, 'utf8') : ''
const PAGES_FILE = join(import.meta.dir, '..', '..', '.github', 'workflows', 'pages.yml')
const HAS_PAGES = existsSync(PAGES_FILE)
const DEPENDABOT_FILE = join(import.meta.dir, '..', '..', '.github', 'dependabot.yml')
const HAS_DEPENDABOT = existsSync(DEPENDABOT_FILE)

interface Step { name?: string, id?: string, uses?: string, run?: string, with?: Record<string, string> }
interface Job {
  name?: string, needs?: string | string[], if?: string, uses?: string, outputs?: Record<string, string>
  permissions?: Record<string, string>, environment?: { name?: string }, steps?: Step[]
  strategy?: { matrix?: { include?: Array<Record<string, string>> } }
}
interface Workflow { on?: Record<string, unknown>, env?: Record<string, string>, jobs: Record<string, Job> }
const workflow = HAS_CI ? parse(text) as Workflow : { jobs: {} as Record<string, Job> } as Workflow
const pages = HAS_PAGES ? parse(readFileSync(PAGES_FILE, 'utf8')) as Workflow : { jobs: {} as Record<string, Job> } as Workflow

// The hosts the CI job installs; Qwen Code, Pi and AGY CLI join it with their own tasks.
const PACKAGES: Record<Exclude<Harness, 'qwen' | 'pi' | 'agy'>, string> = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex',
  opencode: '@opencode/cli',
  omp: '@oh-my-pi/pi-coding-agent',
}

const escape = (s: string): string => s.replace(/[/@.$]/g, c => `\\${c}`)

describe.skipIf(!HAS_CI)('ci.yml', () => {
  test('no job pins a harness version anywhere in the file', () => {
    for (const pkg of Object.values(PACKAGES)) expect(text).not.toMatch(new RegExp(`${escape(pkg)}@`))
  })

  test('the POSIX install job installs the latest release of each harness and reads no version file', () => {
    const steps = workflow.jobs['posix-install']?.steps ?? []
    const script = steps.map(s => s.run ?? '').join('\n')
    for (const pkg of Object.values(PACKAGES)) expect(script).toMatch(new RegExp(`(^|[\\s"'])${escape(pkg)}(?=[\\s"']|$)`, 'm'))
    expect(script).not.toMatch(/_VERSION\b|src\/engine\/update\/|GITHUB_ENV.*VERSION/)
    expect(steps.map(s => s.name ?? '')).not.toContain('Harness versions from tested-with.ts')
  })

  test('the checks and the install job run on macOS and Linux only, and the release waits for both', () => {
    const include = workflow.jobs['checks']?.strategy?.matrix?.include ?? []
    expect(include.map(i => i['name'])).toEqual(['macOS arm64', 'Linux x64'])
    expect((workflow.jobs['posix-install']?.strategy?.matrix?.include ?? []).map(i => i['runner'])).toEqual(['macos-latest', 'ubuntu-latest'])
    expect(Object.keys(workflow.jobs).sort()).toEqual(['checks', 'dependabot-merge', 'pages', 'posix-install', 'release'])
    expect(text).not.toMatch(/windows-latest|pwsh|install\.ps1/)
    expect(workflow.jobs['release']?.needs).toEqual(['checks', 'posix-install'])
  })

  test('the release only fast-forwards main to the tested commit and never builds a tree of its own', () => {
    const script = (workflow.jobs['release']?.steps ?? []).map(s => s.run ?? '').join('\n')
    expect(script).toContain('git push origin "$GITHUB_SHA:refs/heads/main"')
    expect(script).toContain('merge-base --is-ancestor')
    expect(script).not.toMatch(/commit-tree|--force|push -f|read-tree|\bbuild\b/)
    expect(workflow.env?.['RELEASE_DROPS']).toBeUndefined()
  })

  test('every push to dev that passes the checks deploys the site through the Pages workflow', () => {
    const job = workflow.jobs['pages']
    expect([job?.needs].flat()).toEqual(['checks'])
    expect(job?.if?.replace(/\s+/g, ' ')).toBe("github.event_name != 'pull_request' && github.ref_name == 'dev'")
    expect(job?.uses).toBe('./.github/workflows/pages.yml')
    expect(job?.permissions).toEqual({ contents: 'read', pages: 'write', 'id-token': 'write' })
  })

  test('a Dependabot pull request against dev that passed the checks is merged by CI, which then starts CI on dev', () => {
    const job = workflow.jobs['dependabot-merge']
    expect([job?.needs].flat()).toEqual(['checks'])
    // Only Dependabot's own pull request, as Dependabot pushed it, and only into dev: main never gets a merge.
    const when = job?.if?.replace(/\s+/g, ' ') ?? ''
    for (const cond of ["github.event_name == 'pull_request'", "github.event.pull_request.user.login == 'dependabot[bot]'", "github.actor == 'dependabot[bot]'", "github.base_ref == 'dev'"]) expect(when).toContain(cond)
    expect(when).not.toContain('||')
    // The one job that may write; every other job keeps the workflow's read-only token.
    expect(job?.permissions).toEqual({ contents: 'write', 'pull-requests': 'write', actions: 'write' })
    expect((workflow as unknown as { permissions?: Record<string, string> }).permissions).toEqual({ contents: 'read' })
    const script = (job?.steps ?? []).map(s => s.run ?? '').join('\n')
    // The commit that is merged is the commit the checks ran on.
    expect(script).toMatch(/gh pr merge "\$PR_URL" [^\n]*--match-head-commit "\$HEAD_SHA"/)
    expect(script).not.toMatch(/--admin|--auto/)
    // A merge made with the run's own token starts no push run, so the job starts CI on dev itself.
    expect(script).toMatch(/gh workflow run ci\.yml [^\n]*--ref dev/)
    expect(Object.keys(workflow.on ?? {}).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch'])
    // That run is no push: the install job, the release and the site still follow it on dev.
    expect(workflow.jobs['posix-install']?.if?.replace(/\s+/g, ' ')).toBe("github.event_name != 'pull_request'")
    expect(workflow.jobs['release']?.if?.replace(/\s+/g, ' ')).toBe("github.event_name != 'pull_request' && github.ref_name == 'dev'")
  })
})

describe.skipIf(!HAS_DEPENDABOT)('dependabot.yml', () => {
  test('every update goes to dev, never to main, and waits a week after a release', () => {
    const config = parse(readFileSync(DEPENDABOT_FILE, 'utf8')) as { updates?: Array<{ 'package-ecosystem'?: string, 'target-branch'?: string, cooldown?: { 'default-days'?: number } }> }
    const updates = config.updates ?? []
    expect(updates.map(u => u['package-ecosystem']).sort()).toEqual(['bun', 'github-actions'])
    for (const u of updates) {
      expect(u['target-branch']).toBe('dev')
      expect(u.cooldown?.['default-days']).toBe(7)
    }
  })
})

describe.skipIf(!HAS_PAGES)('pages.yml', () => {
  test('it runs by hand and when CI calls it', () => {
    expect(Object.keys(pages.on ?? {}).sort()).toEqual(['workflow_call', 'workflow_dispatch'])
  })

  test('the build job sets up the Bun of .bun-version, builds site/dist and uploads it as the Pages artifact', () => {
    const steps = pages.jobs['build']?.steps ?? []
    const uses = steps.map(s => s.uses ?? '')
    expect(uses).toContain('actions/configure-pages@v6')
    expect(steps.find(s => s.uses?.startsWith('oven-sh/setup-bun@'))?.with?.['bun-version-file']).toBe('.bun-version')
    expect(steps.some(s => /(^|\s)bun site\/build\.ts(\s|$)/.test(s.run ?? ''))).toBe(true)
    expect(steps.find(s => s.uses === 'actions/upload-pages-artifact@v5')?.with?.['path']).toBe('site/dist')
  })

  test('the deploy job deploys to the github-pages environment with the Pages permissions only', () => {
    const deploy = pages.jobs['deploy']
    expect([deploy?.needs].flat()).toEqual(['build'])
    expect(deploy?.environment?.name).toBe('github-pages')
    expect(deploy?.permissions).toEqual({ pages: 'write', 'id-token': 'write' })
    expect((deploy?.steps ?? []).map(s => s.uses)).toContain('actions/deploy-pages@v5')
  })
})

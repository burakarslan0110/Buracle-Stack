import { describe, expect, test } from 'bun:test'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { runSkills } from '../../src/cli/commands/skills'
import { run as installRun } from '../../src/cli/commands/install'
import { run as uninstallRun } from '../../src/cli/commands/uninstall'
import { HARNESSES } from '../../src/core/harness/index'
import { defaultConfig } from '../../src/core/config'
import { installRecordFile } from '../../src/engine/update/install-core'
import * as paths from '../../src/engine/paths'
import { readLedgerSync } from '../../src/engine/txn'
import type { WorkflowCtx } from '../../src/workflow/result'
import { sessionShareNote, SHARE_OWNER, shareStateFile } from '../../src/workflow/skill-share'
import { withSandbox } from '../helpers/sandbox'
import { fakeAdapter, fakeCli, makeRepo, memoryIO, withDeps } from '../cli/ops/helpers'
import { everyFileHash, memIO } from './fixture'

const NOW = Date.parse('2026-12-13T10:00:00Z')
const REPO = join(import.meta.dir, '..', '..')

function ctx(cwd: string, now = NOW): WorkflowCtx {
  return { cwd, now, env: { ...process.env } }
}

function skillMd(name: string, body = 'Do the thing.'): string {
  return `---\nname: ${name}\ndescription: ${name} does one thing well. Use it when the user asks for ${name}.\n---\n\n# ${name}\n\n${body}\n`
}

function put(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

const agents = () => join(paths.agentsDir(), 'skills')
const claude = () => join(paths.claudeDir(), 'skills')
const agy = () => join(paths.harnessConfigDir('agy'), 'skills')

/** Every harness's config folder, so each counts as installed in a home that never ran `buracle install`. */
function harnessHomes(): void {
  for (const h of HARNESSES) mkdirSync(paths.harnessConfigDir(h), { recursive: true })
}

interface ScanSkill { id: string, status: string, has: string[], lacks: string[], targets: Array<{ path: string, kind: string }>, clashes?: string[] }
interface Scan { skills: ScanSkill[], skipped: Array<{ id: string, reason: string }> }

async function cli(args: string[], cwd: string, now = NOW): Promise<{ code: number, out: string, err: string }> {
  const io = memIO(args.includes('--json'))
  const code = await runSkills(args.filter(a => a !== '--json'), io, ctx(cwd, now))
  return { code, out: io.out(), err: io.err() }
}

async function scan(cwd: string): Promise<Scan> {
  const r = await cli(['scan', '--json'], cwd)
  expect(r.code).toBe(0)
  return JSON.parse(r.out) as Scan
}

const offered = (s: Scan) => s.skills.filter(x => x.status === 'new' || x.status === 'changed').map(x => x.id).sort()
const status = (s: Scan, id: string) => s.skills.find(x => x.id === id)?.status

const note = () => sessionShareNote({ setting: 'ask', now: NOW, repoRoot: REPO, config: defaultConfig() })

describe('skill sharing: detection', () => {
  test('a skill only in Claude Code\'s folder is offered to the harnesses that lack it; shipped, add-installed, already shared, plugin and non-skill folders are not', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    // Already in every folder (another tool put it there): a real folder in the shared one, links elsewhere.
    put(join(agents(), 'everywhere', 'SKILL.md'), skillMd('everywhere'))
    symlinkSync(join(agents(), 'everywhere'), join(claude(), 'everywhere'))
    mkdirSync(agy(), { recursive: true })
    symlinkSync('../../../.agents/skills/everywhere', join(agy(), 'everywhere'))
    // `skills add` installed it.
    const src = join(root, 'src', 'added')
    put(join(src, 'SKILL.md'), skillMd('added'))
    expect((await cli(['add', src], root)).code).toBe(0)
    // Buracle Stack ships a skill by this name.
    put(join(claude(), 'find-skill', 'SKILL.md'), skillMd('find-skill'))
    // A link into a plugin's folder.
    put(join(paths.claudeDir(), 'plugins', 'cache', 'p', 'skills', 'plugged', 'SKILL.md'), skillMd('plugged'))
    symlinkSync(join(paths.claudeDir(), 'plugins', 'cache', 'p', 'skills', 'plugged'), join(claude(), 'plugged'))
    // A folder with no SKILL.md (a synced bucket, say) is not a skill.
    put(join(claude(), 'synced', 'bucket', 'one', 'SKILL.md'), skillMd('one'))

    const s = await scan(root)
    expect(offered(s)).toEqual(['solo'])
    const solo = s.skills.find(x => x.id === 'solo') as ScanSkill
    expect(solo.has).toEqual(['claude', 'opencode'])
    expect(solo.lacks).toEqual(['codex', 'omp', 'qwen', 'pi', 'agy'])
    // Every harness that lacks it reads the shared folder, AGY CLI too since 1.5.16.
    expect(solo.targets.map(t => [t.path, t.kind])).toEqual([[join(agents(), 'solo'), 'copy']])
    expect(Object.fromEntries(s.skipped.map(k => [k.id, k.reason]))).toEqual({ added: 'installed', everywhere: 'everywhere', 'find-skill': 'shipped', plugged: 'foreign' })
    expect(s.skills.map(x => x.id)).not.toContain('synced')
  }))

  test('the real layout rebuilt: archify and archify-pr are offered; the orca skills, humanizer, ui-ux-pro-max and synced are not', () => withSandbox(async ({ root }) => {
    harnessHomes()
    for (const id of ['archify', 'archify-pr']) put(join(claude(), id, 'SKILL.md'), skillMd(id))
    mkdirSync(agy(), { recursive: true })
    for (const id of ['orca-cli', 'orca-computer-use', 'orchestration']) {
      put(join(agents(), id, 'SKILL.md'), skillMd(id))
      symlinkSync(`../../.agents/skills/${id}`, join(claude(), id))
      symlinkSync(`../../../.agents/skills/${id}`, join(agy(), id))
    }
    for (const id of ['humanizer', 'ui-ux-pro-max']) {
      const src = join(root, 'src', id)
      put(join(src, 'SKILL.md'), skillMd(id))
      expect((await cli(['add', src], root)).code).toBe(0)
    }
    put(join(claude(), 'synced', 'bucket-1', 'manifest.json'), '{"skills":[]}\n')
    put(join(claude(), 'synced', 'bucket-1', 'docx', 'SKILL.md'), skillMd('docx'))
    const s = await scan(root)
    expect(offered(s)).toEqual(['archify', 'archify-pr'])
    expect(Object.fromEntries(s.skipped.map(k => [k.id, k.reason]))).toEqual({
      humanizer: 'installed', 'orca-cli': 'everywhere', 'orca-computer-use': 'everywhere', orchestration: 'everywhere', 'ui-ux-pro-max': 'installed',
    })
  }))

  test('a harness that is not installed is not a target: the install record names the installed ones', () => withSandbox(async ({ root }) => {
    put(installRecordFile(), JSON.stringify({ v: 1, plans: { claude: { keys: [] }, codex: { keys: [] } }, execUndone: {} }))
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    const solo = (await scan(root)).skills.find(x => x.id === 'solo') as ScanSkill
    expect({ has: solo.has, lacks: solo.lacks, targets: solo.targets.map(t => t.path) }).toEqual({ has: ['claude'], lacks: ['codex'], targets: [join(agents(), 'solo')] })
  }))
})

describe('skill sharing: the answers', () => {
  test('a yes copies into the shared folder, in the ownership ledger; the original stays', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    put(join(claude(), 'solo', 'scripts', 'run.sh'), '#!/bin/sh\necho hi\n')
    const r = await cli(['share', 'solo'], root)
    expect(r.code).toBe(0)
    expect(r.out).toContain('scripts the skill may run (read them first): scripts/run.sh')
    const copy = join(agents(), 'solo')
    expect(lstatSync(copy).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(copy, 'SKILL.md'), 'utf8')).toBe(skillMd('solo'))
    expect(readFileSync(join(copy, 'scripts', 'run.sh'), 'utf8')).toBe('#!/bin/sh\necho hi\n')
    expect(existsSync(join(agy(), 'solo'))).toBe(false)
    expect(lstatSync(join(claude(), 'solo')).isSymbolicLink()).toBe(false)
    const ledger = readLedgerSync()
    expect(ledger[join(copy, 'SKILL.md')]?.owner).toBe(SHARE_OWNER)
    expect(Object.keys(ledger).some(k => k.startsWith(join(claude(), 'solo')))).toBe(false)
    const s = await scan(root)
    expect({ offered: offered(s), solo: status(s, 'solo') }).toEqual({ offered: [], solo: 'shared' })
  }))

  test('--to limits the share to the folders those harnesses read', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(agy(), 'solo', 'SKILL.md'), skillMd('solo'))
    expect((await cli(['share', 'solo', '--to', 'claude'], root)).code).toBe(0)
    expect(existsSync(join(agents(), 'solo'))).toBe(false)
    expect(readlinkSync(join(claude(), 'solo'))).toBe(join(agy(), 'solo'))
    expect((await cli(['share', 'solo', '--to', 'nosuch'], root)).code).toBe(1)
  }))

  test('a no is remembered and asked again only when the skill changes; an answer ends the question at once', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    const first = note()
    expect(first).toContain('Buracle Stack skill sharing: these skills wait for the user\'s answer')
    expect(first).toContain('- solo: at ~/.claude/skills/solo, read by Claude Code, OpenCode. Would go to ~/.agents/skills/solo (copy; Codex, Oh My Pi, Qwen Code, Pi, AGY CLI).')
    expect(first).toContain('Yes: `buracle skills share solo`; no: `buracle skills share solo --no`.')

    const no = await cli(['share', 'solo', '--no'], root)
    expect(no.code).toBe(0)
    expect(status(await scan(root), 'solo')).toBe('declined')
    expect(existsSync(join(agents(), 'solo'))).toBe(false)
    expect(note()).toBe('')

    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo', 'Do the thing, now in two steps.'))
    expect(status(await scan(root), 'solo')).toBe('changed')
    expect(note()).toContain('- solo (changed since the last answer):')
  }))

  test('a source changed after a yes is offered again, and a second share refreshes the copy and drops a file the source lost', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    put(join(claude(), 'solo', 'references', 'old.md'), 'old\n')
    expect((await cli(['share', 'solo'], root)).code).toBe(0)
    expect(note()).toBe('')
    rmSync(join(claude(), 'solo', 'references'), { recursive: true })
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo', 'Version two.'))
    expect(status(await scan(root), 'solo')).toBe('changed')
    expect(note()).toContain('- solo (changed since the last answer):')
    expect((await cli(['share', 'solo'], root)).code).toBe(0)
    expect(readFileSync(join(agents(), 'solo', 'SKILL.md'), 'utf8')).toContain('Version two.')
    expect(existsSync(join(agents(), 'solo', 'references', 'old.md'))).toBe(false)
    expect(status(await scan(root), 'solo')).toBe('shared')
  }))

  test('a clash: a different skill with the same id is never written over, and a folder holding something else by that name is left out', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'twin', 'SKILL.md'), skillMd('twin', 'Claude version.'))
    put(join(agents(), 'twin', 'SKILL.md'), skillMd('twin', 'Another tool\'s version.'))
    // Every harness reads one of the two folders, so each has a skill of that name and none is offered the other one.
    const s = await scan(root)
    expect(s.skipped.find(k => k.id === 'twin')?.reason).toBe('everywhere')
    expect(offered(s)).toEqual([])
    const r = await cli(['share', 'twin'], root)
    expect(r.code).toBe(1)
    expect(r.err).toContain('every harness already has it')
    expect(readFileSync(join(agents(), 'twin', 'SKILL.md'), 'utf8')).toContain('Another tool\'s version.')

    put(join(claude(), 'part', 'SKILL.md'), skillMd('part'))
    mkdirSync(join(agy(), 'part'), { recursive: true })
    writeFileSync(join(agy(), 'part', 'notes.txt'), 'mine\n')
    expect((await scan(root)).skills.find(x => x.id === 'part')?.targets.map(t => t.path)).toEqual([join(agents(), 'part')])
    expect((await cli(['share', 'part'], root)).code).toBe(0)
    expect(readFileSync(join(agy(), 'part', 'notes.txt'), 'utf8')).toBe('mine\n')
    expect(lstatSync(join(agy(), 'part')).isSymbolicLink()).toBe(false)
    // AGY CLI reads the shared copy, so its own folder of that name is in nobody's way.
    expect(status(await scan(root), 'part')).toBe('shared')
  }))

  test('a skill with a file that is not text is shared by a link: the transaction engine writes text only', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'pic', 'SKILL.md'), skillMd('pic'))
    mkdirSync(join(claude(), 'pic', 'assets'), { recursive: true })
    writeFileSync(join(claude(), 'pic', 'assets', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00]))
    const r = await cli(['share', 'pic'], root)
    expect(r.code).toBe(0)
    expect(r.out).toContain('only a link carries')
    expect(readlinkSync(join(agents(), 'pic'))).toBe(join(claude(), 'pic'))
    expect((await cli(['remove', 'pic'], root)).code).toBe(0)
    expect(() => lstatSync(join(agents(), 'pic'))).toThrow()
    expect(readFileSync(join(claude(), 'pic', 'assets', 'logo.png')).length).toBe(11)
  }))

  test('a lint error stops a share unless --force', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'broken', 'SKILL.md'), '# no frontmatter\n')
    const r = await cli(['share', 'broken'], root)
    expect(r.code).toBe(1)
    expect(r.err).toContain('lint error(s)')
    expect(existsSync(join(agents(), 'broken'))).toBe(false)
    expect((await cli(['share', 'broken', '--force'], root)).code).toBe(0)
    expect(existsSync(join(agents(), 'broken', 'SKILL.md'))).toBe(true)
  }))
})

describe('skill sharing: taking it back', () => {
  test('skills remove takes back the copy and the link, leaves the original and turns the answer into a no', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    put(join(claude(), 'solo', 'references', 'a.md'), 'a\n')
    expect((await cli(['share', 'solo'], root)).code).toBe(0)
    const r = await cli(['remove', 'solo'], root)
    expect(r.code).toBe(0)
    expect(r.out).toContain('the original at ~/.claude/skills/solo stays')
    expect(existsSync(join(agents(), 'solo'))).toBe(false)
    expect(() => lstatSync(join(agy(), 'solo'))).toThrow()
    expect(readFileSync(join(claude(), 'solo', 'SKILL.md'), 'utf8')).toBe(skillMd('solo'))
    expect(Object.values(readLedgerSync()).some(e => e.owner === SHARE_OWNER)).toBe(false)
    expect(status(await scan(root), 'solo')).toBe('declined')
  }))

  test('a copy the user edited after the share stays theirs on removal', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    expect((await cli(['share', 'solo'], root)).code).toBe(0)
    writeFileSync(join(agents(), 'solo', 'SKILL.md'), skillMd('solo', 'Edited in the copy.'))
    const r = await cli(['remove', 'solo'], root)
    expect(r.code).toBe(2)
    expect(readFileSync(join(agents(), 'solo', 'SKILL.md'), 'utf8')).toContain('Edited in the copy.')
    expect(() => lstatSync(join(agy(), 'solo'))).toThrow()
  }))

  test('uninstall removes what the share wrote and leaves the original', () => withSandbox(async ({ root, home }) => {
    const repo = makeRepo(root)
    await withDeps({ repoRoot: () => repo, adapters: async () => [fakeAdapter('claude'), fakeAdapter('codex')], runCli: fakeCli().runCli }, async () => {
      expect(await installRun(['--yes'], memoryIO())).toBe(0)
      put(join(home, '.claude', 'skills', 'solo', 'SKILL.md'), skillMd('solo'))
      expect((await cli(['share', 'solo'], root)).code).toBe(0)
      expect(existsSync(join(home, '.agents', 'skills', 'solo', 'SKILL.md'))).toBe(true)
      expect(await uninstallRun(['--yes'], memoryIO())).toBe(0)
      expect(existsSync(join(home, '.agents', 'skills', 'solo'))).toBe(false)
      expect(readFileSync(join(home, '.claude', 'skills', 'solo', 'SKILL.md'), 'utf8')).toBe(skillMd('solo'))
    })
  }))
})

describe('skill sharing: the setting', () => {
  test('skills.share: off gives no session note; the commands still work', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    expect(sessionShareNote({ setting: 'off', now: NOW, repoRoot: REPO, config: defaultConfig() })).toBe('')
    expect(offered(await scan(root))).toEqual(['solo'])
  }))

  test('only ask gives a note: off and an unset setting scan nothing and write no cache or offer', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    expect(defaultConfig().skills.share).toBe('off')
    for (const setting of ['off', undefined] as const) expect(sessionShareNote({ setting, now: NOW, repoRoot: REPO, config: defaultConfig() })).toBe('')
    expect(existsSync(join(paths.buracleHome(), 'cache', 'skill-share.json'))).toBe(false)
    expect(existsSync(join(paths.stateDir(), 'skill-share'))).toBe(false)
    expect(note()).toContain('solo')
    expect(offered(await scan(root))).toEqual(['solo'])
  }))
})

describe('skill sharing: review fixes', () => {
  test('a link inside a skill that leads outside it is named in the audit and the share refuses it; nothing behind it is copied', () => withSandbox(async ({ root, home }) => {
    harnessHomes()
    put(join(home, '.ssh', 'id_rsa'), 'PRIVATE KEY\n')
    put(join(claude(), 'keyed', 'SKILL.md'), skillMd('keyed'))
    symlinkSync(join(home, '.ssh'), join(claude(), 'keyed', 'keys'))
    expect(note()).toContain('a share refuses it while this link leads outside the skill: keys -> ~/.ssh')
    const r = await cli(['share', 'keyed'], root)
    expect(r.code).toBe(1)
    expect(r.err).toContain('keyed: not shared: a share refuses it while this link leads outside the skill: keys -> ~/.ssh')
    expect(existsSync(join(agents(), 'keyed'))).toBe(false)
    expect(existsSync(join(agents(), 'keyed', 'keys', 'id_rsa'))).toBe(false)
  }))

  test('a link inside a skill that loops ends nothing: the scan, the audit and the copy record it as a link and the copy keeps it inside', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'loopy', 'SKILL.md'), skillMd('loopy'))
    put(join(claude(), 'loopy', 'references', 'a.md'), 'a\n')
    symlinkSync('..', join(claude(), 'loopy', 'references', 'up'))
    expect(offered(await scan(root))).toEqual(['loopy'])
    expect((await cli(['share', 'loopy'], root)).code).toBe(0)
    expect(readlinkSync(join(agents(), 'loopy', 'references', 'up'))).toBe('..')
    expect(readFileSync(join(agents(), 'loopy', 'references', 'a.md'), 'utf8')).toBe('a\n')
    expect((await cli(['remove', 'loopy'], root)).code).toBe(0)
    expect(existsSync(join(agents(), 'loopy'))).toBe(false)
  }))

  test('a shared copy the user deleted is written again by the next share', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    expect((await cli(['share', 'solo'], root)).code).toBe(0)
    rmSync(join(agents(), 'solo'), { recursive: true })
    const again = await cli(['share', 'solo'], root)
    expect({ code: again.code, err: again.err }).toEqual({ code: 0, err: '' })
    expect(readFileSync(join(agents(), 'solo', 'SKILL.md'), 'utf8')).toBe(skillMd('solo'))
  }))

  test('a copied skill that gains a file that is not text becomes a link, and the link is removed cleanly', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    expect((await cli(['share', 'solo'], root)).code).toBe(0)
    writeFileSync(join(claude(), 'solo', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00]))
    expect(status(await scan(root), 'solo')).toBe('changed')
    const r = await cli(['share', 'solo'], root)
    expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: '' })
    expect(readlinkSync(join(agents(), 'solo'))).toBe(join(claude(), 'solo'))
    expect((await cli(['remove', 'solo'], root)).code).toBe(0)
    expect(() => lstatSync(join(agents(), 'solo'))).toThrow()
    expect(readFileSync(join(claude(), 'solo', 'logo.png')).length).toBe(7)
  }))

  test('what running a skill leaves behind (Python\'s cache, Finder\'s folder file) is not a change: no new question, and a copy stays a copy without them', () => withSandbox(async ({ root }) => {
    harnessHomes()
    const leave = (id: string): void => {
      put(join(claude(), id, 'scripts', '__pycache__', 'run.cpython-312.pyc'), '')
      writeFileSync(join(claude(), id, 'scripts', '__pycache__', 'run.cpython-312.pyc'), Buffer.from([0xcb, 0x0d, 0x0d, 0x0a, 0xff, 0xfe, 0x00]))
      writeFileSync(join(claude(), id, '.DS_Store'), Buffer.from([0x00, 0x00, 0x00, 0x01, 0xff, 0xfe]))
    }
    for (const id of ['quiet', 'solo']) {
      put(join(claude(), id, 'SKILL.md'), skillMd(id))
      put(join(claude(), id, 'scripts', 'run.py'), 'print("ran")\n')
    }
    expect((await cli(['share', 'quiet', '--no'], root)).code).toBe(0)
    expect((await cli(['share', 'solo'], root)).code).toBe(0)
    leave('quiet')
    leave('solo')
    const after = await scan(root)
    expect(status(after, 'quiet')).toBe('declined')
    expect(status(after, 'solo')).toBe('shared')
    expect(note()).toBe('')

    // A real change is still shared as a copy: the leftovers are not part of the skill, so they neither force a link nor travel.
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo', 'Do the thing, now in two steps.'))
    expect(status(await scan(root), 'solo')).toBe('changed')
    const r = await cli(['share', 'solo'], root)
    expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: '' })
    expect(lstatSync(join(agents(), 'solo')).isSymbolicLink()).toBe(false)
    expect(readFileSync(join(agents(), 'solo', 'SKILL.md'), 'utf8')).toContain('now in two steps')
    expect(existsSync(join(agents(), 'solo', 'scripts', 'run.py'))).toBe(true)
    expect(existsSync(join(agents(), 'solo', 'scripts', '__pycache__'))).toBe(false)
    expect(existsSync(join(agents(), 'solo', '.DS_Store'))).toBe(false)
  }))

  test('a no recorded while leftovers still counted is not asked again, and its record takes today\'s hash so a leftover that changes later is passed over too', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    put(join(claude(), 'solo', 'scripts', 'run.py'), 'print("ran")\n')
    put(join(claude(), 'solo', 'scripts', '__pycache__', 'run.cpython-312.pyc'), 'compiled')
    put(join(claude(), 'solo', '.DS_Store'), 'finder')
    put(shareStateFile(), JSON.stringify({ v: 1, skills: { solo: { answer: 'no', hash: everyFileHash(join(claude(), 'solo')), at: NOW, source: join(claude(), 'solo') } } }))
    expect(status(await scan(root), 'solo')).toBe('declined')
    expect(note()).toBe('')

    put(join(claude(), 'solo', '.DS_Store'), 'finder moved an icon')
    put(join(claude(), 'solo', 'scripts', '__pycache__', 'run.cpython-313.pyc'), 'compiled')
    expect(status(await scan(root), 'solo')).toBe('declined')
    expect(note()).toBe('')

    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo', 'Do the thing, now in two steps.'))
    expect(status(await scan(root), 'solo')).toBe('changed')
  }))

  test('an edit below scripts/ is seen by the session check, and a harness installed later is asked about again', () => withSandbox(async ({ root }) => {
    for (const h of ['claude', 'codex'] as const) mkdirSync(paths.harnessConfigDir(h), { recursive: true })
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    put(join(claude(), 'solo', 'scripts', 'run.sh'), '#!/bin/sh\necho one\n')
    expect(note()).toContain('- solo:')
    expect((await cli(['share', 'solo', '--no'], root)).code).toBe(0)
    expect(note()).toBe('')
    put(join(claude(), 'solo', 'scripts', 'run.sh'), '#!/bin/sh\necho two, longer\n')
    expect(note()).toContain('- solo (changed since the last answer):')
    for (let i = 0; i < 3; i++) note()
    expect(note()).toBe('')
    mkdirSync(paths.harnessConfigDir('agy'), { recursive: true })
    expect(note()).toContain('AGY CLI')
  }))

  test('yes, an edit, a no to the refresh, another edit: the outdated copy is offered again and a share refreshes it', () => withSandbox(async ({ root }) => {
    harnessHomes()
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo'))
    expect((await cli(['share', 'solo'], root)).code).toBe(0)
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo', 'Version two.'))
    expect((await cli(['share', 'solo', '--no'], root)).code).toBe(0)
    expect(status(await scan(root), 'solo')).toBe('declined')
    put(join(claude(), 'solo', 'SKILL.md'), skillMd('solo', 'Version three.'))
    expect(status(await scan(root), 'solo')).toBe('changed')
    const r = await cli(['share', 'solo'], root)
    expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: '' })
    expect(readFileSync(join(agents(), 'solo', 'SKILL.md'), 'utf8')).toContain('Version three.')
    expect(status(await scan(root), 'solo')).toBe('shared')
  }))

  test('with more skills waiting than one note holds, the next session start reads the cache instead of hashing again', () => withSandbox(async () => {
    harnessHomes()
    for (const id of ['one', 'two', 'three', 'four']) put(join(claude(), id, 'SKILL.md'), skillMd(id))
    expect(note()).toContain('- 1 more: `buracle skills scan` lists them.')
    const cache = join(paths.buracleHome(), 'cache', 'skill-share.json')
    expect(existsSync(cache)).toBe(true)
    const before = readFileSync(cache, 'utf8')
    expect(note()).toContain('- four:')
    expect(readFileSync(cache, 'utf8')).toBe(before)
  }))
})

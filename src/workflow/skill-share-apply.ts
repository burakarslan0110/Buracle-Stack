import { HARNESSES, harnessesWhere, HARNESS_LABEL, isHarness, type Harness } from '../core/harness/index'
import { lstatSync, readdirSync, readFileSync, rmdirSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { BuracleConfig } from '../core/config'
import { SHARE_ID_RE, type ShareCandidate, type ShareStatus, type SkippedSkill } from '../core/skill-share'
import { applyPlans, readLedgerSync, type Op } from '../engine/txn'
import { git } from './gitx'
import { formatFinding, summarize } from './lint'
import { agentSkills, assetLayout, claudeOnlySkills, claudeSkills, linkPlan } from './project-assets'
import { fail, ok, partial, type CmdResult, type WorkflowCtx } from './result'
import { auditSkillDir, tilde, type SkillAudit } from './skill-install'
import { readShareState, scanShares, SHARE_OWNER, writeShareState, type ScannedSkill, type ShareTargetRecord } from './skill-share'
import { lintSkillDir } from './skills'

// Skill sharing, the commands: `skills scan`, `skills share` and taking a share back. The shared folder
// (`~/.agents/skills`) gets a real copy, as `skills add` and the install put there: every harness that reads that folder
// takes a real folder, and the copy keeps the original the user's (an edit of it is offered again rather than reaching
// the other harnesses unasked). A folder that holds links (Claude Code's, AGY CLI's) gets a link, as `skills add` links
// Claude Code's and the install links AGY CLI's. Every write goes through the transaction engine under SHARE_OWNER, so
// `skills remove` and `uninstall` take back exactly what the share wrote.

const PLAN_ID = 'skill-share'
const SKIP_FILES = new Set(['.git', 'node_modules', '.DS_Store'])

interface SkillCheck { errors: number, warnings: number, findings: string[], audit: SkillAudit }

function checkSkill(c: Pick<ShareCandidate, 'id' | 'source'>): SkillCheck {
  const report = summarize(lintSkillDir(c.source, { displayRoot: c.source, mcp: new Set(), profile: 'project', folder: c.id }))
  return { errors: report.errors, warnings: report.warnings, findings: report.findings.filter(f => f.level === 'error').map(formatFinding), audit: auditSkillDir(c.source) }
}

function labels(hs: readonly Harness[]): string {
  return hs.length === 0 ? 'none' : hs.map(h => HARNESS_LABEL[h]).join(', ')
}

async function gitTop(cwd: string): Promise<string | undefined> {
  const r = await git(cwd, ['rev-parse', '--show-toplevel'], { readOnly: true })
  return r.ok && r.out !== '' ? resolve(cwd, r.out) : undefined
}

interface ProjectReport { root: string, agents: string[], pendingLinks: string[], claudeOnly: string[] }

function projectReport(top: string): ProjectReport | undefined {
  const layout = assetLayout(top)
  const agents = agentSkills(layout)
  const claude = claudeSkills(layout, false)
  const only = claudeOnlySkills(layout, agents, claude).map(s => s.id)
  if (agents.length === 0 && only.length === 0) return undefined
  return { root: top, agents: agents.map(a => a.id), pendingLinks: linkPlan(layout, agents, claude).create.map(c => c.id), claudeOnly: only }
}

const STATUS_TEXT: Readonly<Record<ShareStatus, string>> = {
  new: 'offered', changed: 'offered again (changed since the answer)', declined: 'declined', shared: 'shared', clash: 'not offered (a different skill or file has this name)',
}
const SKIP_TEXT: Readonly<Record<SkippedSkill['reason'], string>> = {
  shipped: 'a Buracle Stack skill', installed: 'installed by `buracle skills add`', foreign: 'comes from a plugin or from Buracle Stack itself', everywhere: 'every harness already has it',
}

function skillJson(s: ScannedSkill): Record<string, unknown> {
  const out: Record<string, unknown> = { id: s.id, status: s.status, source: s.source, has: s.has, lacks: s.lacks, targets: s.targets, hash: s.hash }
  if (s.clashes.length > 0) out['clashes'] = s.clashes
  if (s.answer !== undefined) out['answer'] = { answer: s.answer.answer, at: new Date(s.answer.at).toISOString(), same_content: s.answer.hash === s.hash }
  return out
}

export async function skillsScan(ctx: WorkflowCtx, config?: Pick<BuracleConfig, 'harnesses'>): Promise<CmdResult> {
  const scan = scanShares(config !== undefined ? { config } : {})
  const lines: string[] = [`harnesses: ${labels(scan.harnesses)}`]
  const offered = scan.skills.filter(s => s.status === 'new' || s.status === 'changed')
  for (const s of offered) {
    lines.push(`${s.id}  ${STATUS_TEXT[s.status]}: at ${tilde(s.source)}; has: ${labels(s.has)}; lacks: ${labels(s.lacks)}`)
    for (const t of s.targets) lines.push(`  would ${t.kind === 'copy' ? `copy to ${tilde(t.path)}` : `link ${tilde(t.path)} -> ${tilde(t.linkTo ?? s.source)}`} (${labels(t.readers)})`)
    lines.push(`  yes: buracle skills share ${s.id}   no: buracle skills share ${s.id} --no`)
  }
  for (const s of scan.skills.filter(x => x.status !== 'new' && x.status !== 'changed')) {
    lines.push(`${s.id}  ${STATUS_TEXT[s.status]}: at ${tilde(s.source)}${s.clashes.length > 0 ? `; clashes: ${s.clashes.map(tilde).join(', ')}` : ''}`)
  }
  for (const k of scan.skipped) lines.push(`${k.id}  not offered: ${SKIP_TEXT[k.reason]} (${tilde(k.path)})`)
  if (offered.length === 0) lines.push('No skill from outside Buracle Stack waits for an answer.')
  const top = await gitTop(ctx.cwd)
  const project = top !== undefined ? projectReport(top) : undefined
  if (project !== undefined) {
    const cover = harnessesWhere(p => p.skills.readsClaudeProjectDir)
    lines.push(`project ${tilde(project.root)}: its skills are \`buracle project sync\`'s, not shared from here: .agents/skills (${project.agents.length}) is linked into .claude/skills for ${labels(cover)}${project.pendingLinks.length > 0 ? ` (links to add: ${project.pendingLinks.join(', ')}; run \`buracle project sync\`)` : ''}${project.claudeOnly.length > 0 ? `; only in .claude/skills: ${project.claudeOnly.join(', ')} (\`buracle project sync --adopt\`)` : ''}`)
  }
  return ok({
    ok: true, harnesses: scan.harnesses, skills: scan.skills.map(skillJson),
    skipped: scan.skipped.map(k => ({ id: k.id, reason: k.reason, path: k.path })),
    ...(project !== undefined ? { project: { root: project.root, agents: project.agents, pending_links: project.pendingLinks, claude_only: project.claudeOnly, handled_by: 'buracle project sync' } } : {}),
  }, lines)
}

function sourceFiles(dir: string, rel = ''): Array<{ rel: string, abs: string }> {
  const out: Array<{ rel: string, abs: string }> = []
  let names: string[] = []
  try { names = readdirSync(join(dir, rel)).sort() } catch { return out }
  for (const n of names) {
    if (SKIP_FILES.has(n)) continue
    const r = rel === '' ? n : `${rel}/${n}`
    const abs = join(dir, r)
    let st
    try { st = statSync(abs) } catch { continue }
    if (st.isDirectory()) out.push(...sourceFiles(dir, r))
    else if (st.isFile()) out.push({ rel: r, abs })
  }
  return out
}

/** The file ops of a copy, or undefined when a file is not UTF-8 text: the transaction engine writes text only, so such a skill is shared by a link. */
function copyOps(src: string, dest: string): Array<Extract<Op, { kind: 'file' }>> | undefined {
  const ops: Array<Extract<Op, { kind: 'file' }>> = []
  for (const f of sourceFiles(src)) {
    const raw = readFileSync(f.abs)
    const content = raw.toString('utf8')
    if (!Buffer.from(content, 'utf8').equals(raw)) return undefined
    const exec = (statSync(f.abs).mode & 0o111) !== 0
    ops.push({ kind: 'file', path: join(dest, f.rel), content, ...(exec ? { mode: 0o755 } : {}), owner: SHARE_OWNER })
  }
  return ops
}

function ownedUnder(dir: string): string[] {
  const root = resolve(dir)
  const ledger = readLedgerSync()
  return Object.keys(ledger).filter(k => ledger[k]?.owner === SHARE_OWNER && (k === root || k.startsWith(root + sep))).sort()
}

function pruneEmptyDirs(dir: string): void {
  let st
  try { st = lstatSync(dir) } catch { return }
  if (!st.isDirectory()) return
  for (const n of readdirSync(dir)) pruneEmptyDirs(join(dir, n))
  try { if (readdirSync(dir).length === 0) rmdirSync(dir) } catch {  }
}

function exists(p: string): boolean {
  try { lstatSync(p); return true } catch { return false }
}

export interface ShareOptions { to?: string[], no?: boolean, dryRun?: boolean, force?: boolean }

export async function skillsShare(id: string | undefined, opts: ShareOptions, ctx: WorkflowCtx, config?: Pick<BuracleConfig, 'harnesses'>): Promise<CmdResult> {
  if (id === undefined || !SHARE_ID_RE.test(id)) return fail('usage', 'a skill id is required (see `buracle skills scan`)')
  const to: Harness[] = []
  for (const t of opts.to ?? []) {
    if (!isHarness(t)) return fail('usage', `--to: '${t}' is not a harness (${HARNESSES.join(', ')})`)
    to.push(t)
  }
  const scan = scanShares(config !== undefined ? { config } : {})
  const s = scan.skills.find(x => x.id === id)
  if (s === undefined) {
    const k = scan.skipped.find(x => x.id === id)
    return fail('not_found', k !== undefined ? `${id}: ${SKIP_TEXT[k.reason]}; nothing to share` : `${id}: no skill folder of that name in ${scan.folders.map(f => tilde(f.dir)).join(', ')}`)
  }
  const state = readShareState()
  const prev = state.skills[id]
  if (opts.no === true) {
    if (opts.dryRun !== true) {
      state.skills[id] = { ...(prev?.targets !== undefined && prev.targets.length > 0 ? { targets: prev.targets } : {}), ...(prev?.copy === true ? { copy: true } : {}), answer: 'no', hash: s.hash, at: ctx.now, source: s.source }
      writeShareState(state)
    }
    return ok({ ok: true, id, answer: 'no', source: s.source, dry_run: opts.dryRun === true }, [`${opts.dryRun === true ? 'would record' : 'recorded'}: ${id} is not shared; Buracle Stack does not ask again unless the skill at ${tilde(s.source)} changes`])
  }
  if (s.status === 'clash') return fail('clash', `${id}: not shared, so nothing is written over another skill: ${s.clashes.length > 0 ? s.clashes.map(tilde).join(', ') : 'every folder that lacks it holds something else by that name'}`, { clashes: s.clashes })
  let targets = s.targets
  if (to.length > 0) {
    targets = targets.filter(t => t.readers.some(h => to.includes(h)))
    // A link meant to point at a copy --to leaves out points at the original instead.
    const dropped = new Set(s.targets.filter(t => !targets.includes(t)).map(t => t.path))
    targets = targets.map(t => (t.linkTo !== undefined && dropped.has(t.linkTo) ? { ...t, linkTo: s.source } : t))
  }
  // A changed source after a yes: the copy the share wrote is refreshed, files the source no longer has are removed.
  const refresh = s.status === 'changed' && prev?.answer === 'yes' ? (prev.targets ?? []).filter(t => t.kind === 'copy') : []
  if (targets.length === 0 && refresh.length === 0) {
    return ok({ ok: true, id, written: [] }, [to.length > 0 ? `${id}: ${labels(to)} ${to.length === 1 ? 'has' : 'have'} it already or ${to.length === 1 ? 'reads' : 'read'} no folder that lacks it` : `${id}: every harness has it already`])
  }
  const check = checkSkill(s)
  if (check.errors > 0 && opts.force !== true) {
    return { code: 1, data: { ok: false, id, error: 'lint', lint_errors: check.errors }, lines: [], errors: [`${id}: ${check.errors} lint error(s); fix the skill or pass --force:`, ...check.findings] }
  }
  const ops: Op[] = []
  const written: ShareTargetRecord[] = []
  const notes: string[] = []
  for (const t of [...refresh.map(r => ({ path: r.path })), ...targets.filter(t => t.kind === 'copy')]) {
    const files = copyOps(s.real, t.path)
    if (files === undefined) {
      ops.push({ kind: 'symlink', path: t.path, target: s.source, owner: SHARE_OWNER })
      written.push({ path: t.path, kind: 'link' })
      notes.push(`${tilde(t.path)} is a link to ${tilde(s.source)}: the skill holds a file that is not text, which only a link carries`)
      continue
    }
    const keep = new Set(files.map(f => resolve(f.path)))
    for (const k of ownedUnder(t.path)) if (!keep.has(k)) ops.push({ kind: 'remove', path: k, owner: SHARE_OWNER })
    ops.push(...files)
    written.push({ path: t.path, kind: 'copy' })
  }
  for (const t of targets.filter(x => x.kind === 'link')) {
    ops.push({ kind: 'symlink', path: t.path, target: t.linkTo ?? s.source, owner: SHARE_OWNER })
    written.push({ path: t.path, kind: 'link' })
  }
  const describe = (w: ShareTargetRecord, dry: boolean): string => {
    const t = targets.find(x => x.path === w.path)
    const who = t !== undefined ? ` (${labels(t.readers)})` : ''
    return w.kind === 'copy' ? `${dry ? 'copy' : 'copied'} to ${tilde(w.path)}${who}` : `${dry ? 'link' : 'linked'} ${tilde(w.path)} -> ${tilde(t?.linkTo ?? s.source)}${who}`
  }
  const scripts = check.audit.scripts
  const shown = scripts.length > 12 ? `${scripts.slice(0, 12).join(', ')}, and ${scripts.length - 12} more (--json lists all)` : scripts.join(', ')
  const auditLines = [...(scripts.length > 0 ? [`  scripts the skill may run (read them first): ${shown}`] : []), ...check.audit.warnings.map(w => `  audit: ${w}`)]
  const audit = { scripts: check.audit.scripts, warnings: check.audit.warnings }
  if (opts.dryRun === true) {
    return ok({ ok: true, id, dry_run: true, source: s.source, targets: written, audit }, [`would share ${id} from ${tilde(s.source)}:`, ...written.map(w => `  ${describe(w, true)}`), ...notes.map(n => `  ${n}`), ...auditLines])
  }
  const res = await applyPlans([{ id: PLAN_ID, harness: 'core', ops }])
  const conflicts = res.conflicts.map(c => c.detail)
  const failed = res.conflicts.map(c => resolve((c.op as { path?: string }).path ?? ''))
  const done = written.filter(w => !failed.some(p => p === resolve(w.path) || p.startsWith(resolve(w.path) + sep)))
  const keptTargets = (prev?.targets ?? []).filter(t => !done.some(d => resolve(d.path) === resolve(t.path)))
  const all = [...keptTargets, ...done]
  state.skills[id] = { answer: 'yes', hash: s.hash, at: ctx.now, source: s.source, ...(all.some(t => t.kind === 'copy') ? { copy: true } : {}), targets: all }
  writeShareState(state)
  const lines = [`shared ${id} from ${tilde(s.source)} (the original stays where it is):`, ...done.map(w => `  ${describe(w, false)}`), ...notes.map(n => `  ${n}`), ...auditLines]
  lines.push(`The harnesses see it in their next session. Take it back with \`buracle skills remove ${id}\`.`)
  const data = { ok: conflicts.length === 0, id, source: s.source, written: done, conflicts, txn: res.txn, audit }
  return conflicts.length === 0 ? ok(data, lines) : partial(data, lines, conflicts.map(c => `${id}: ${c}`))
}

/** Takes back what a share wrote (the ledger's entries of SHARE_OWNER) and leaves the original; the answer becomes a no, so it is not asked again. */
export async function skillsUnshare(id: string, ctx: WorkflowCtx): Promise<CmdResult> {
  const state = readShareState()
  const rec = state.skills[id]
  if (rec === undefined || (rec.targets ?? []).length === 0) return fail('not_found', `${id} was not shared by \`buracle skills share\``)
  const keys = new Set<string>()
  for (const t of rec.targets ?? []) for (const k of ownedUnder(t.path)) keys.add(k)
  const ledger = readLedgerSync()
  // Links first, so a link into a copy never dangles in between.
  const ops: Op[] = [...keys].sort((a, b) => Number(ledger[b]?.kind === 'symlink') - Number(ledger[a]?.kind === 'symlink') || (a < b ? -1 : 1)).map(k => ({ kind: 'remove', path: k, owner: SHARE_OWNER }))
  const res = ops.length > 0 ? await applyPlans([{ id: PLAN_ID, harness: 'core', ops }]) : undefined
  for (const t of rec.targets ?? []) if (t.kind === 'copy') pruneEmptyDirs(t.path)
  const conflicts = res?.conflicts.map(c => c.detail) ?? []
  const left = (rec.targets ?? []).filter(t => exists(t.path))
  const removed = (rec.targets ?? []).filter(t => !left.includes(t))
  state.skills[id] = { answer: 'no', hash: rec.hash, at: ctx.now, ...(rec.source !== undefined ? { source: rec.source } : {}), ...(left.length > 0 ? { targets: left } : {}) }
  writeShareState(state)
  const lines = [`removed the share of ${id}: ${removed.map(t => tilde(t.path)).join(', ') || 'nothing was left to remove'}`]
  if (rec.source !== undefined) lines.push(`  the original at ${tilde(rec.source)} stays`)
  for (const t of left) lines.push(`  kept ${tilde(t.path)}: it changed after the share, so it is yours now`)
  const data = { ok: conflicts.length === 0, id, removed: removed.map(t => t.path), kept: left.map(t => t.path), source: rec.source ?? null }
  return conflicts.length === 0 ? ok(data, lines) : partial(data, lines, conflicts.map(c => `${id}: ${c}`))
}

/** For `doctor`: the skills that wait for an answer, and shares whose copy or link is gone. */
export function shareDoctorLine(config?: Pick<BuracleConfig, 'harnesses'>): { level: 'ok' | 'warn', detail: string } {
  const scan = scanShares(config !== undefined ? { config } : {})
  const waiting = scan.skills.filter(s => s.status === 'new' || s.status === 'changed').map(s => s.id)
  const state = readShareState()
  const gone = Object.entries(state.skills).filter(([, r]) => r.answer === 'yes').flatMap(([sid, r]) => (r.targets ?? []).filter(t => !exists(t.path)).map(t => `${sid} (${tilde(t.path)})`))
  if (gone.length > 0) return { level: 'warn', detail: `shared skill copies or links are gone: ${gone.join(', ')}; \`buracle skills share <id>\` writes them again` }
  return { level: 'ok', detail: waiting.length > 0 ? `${waiting.length} skill(s) from outside Buracle Stack can be shared with the harnesses that lack them: ${waiting.join(', ')} (\`buracle skills scan\`)` : 'no skill from outside Buracle Stack waits for an answer' }
}

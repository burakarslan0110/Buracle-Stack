import { regionSummaries, REGIONS, type MemItem } from '../core/memory/brain'
import { memAge, memReasonAdvice, type MemoryStatus } from '../core/memory/status'
import { statSync } from 'node:fs'
import { log } from '../engine/log'
import { cortexdbBinary } from '../engine/toolchain/cortexdb'
import { tilde } from '../engine/update/output'
import { currentProject, type MemoryCtx } from './api'
import { brainDbFile } from './layout'
import { memoryExcludeConfig, memoryExcludeProblemText, projectExclusion } from './project'
import { computeStatus, writeStatus } from './status'
import { brainExists, bucketCounts, listAll, personRef, projectRef } from './store'
import { projectCaptureInfo, type ProjectCaptureInfo } from './capture'
import { runnerHolds } from './runner'
import { dreamOn, readDreamState } from './dream'
import { memoryPolicy, RUNNER_KEEPS_TOOLS_WHY, runnersLeftOut } from './model'

/** The one brain file: where it is, how big, and how many memories each bucket holds (retired ones included). */
export interface BrainFileInfo { file: string, bytes: number, person: number, projects: Record<string, number> }

export async function brainFileInfo(): Promise<BrainFileInfo | undefined> {
  if (!brainExists()) return undefined
  let bytes = 0
  try { bytes = statSync(brainDbFile()).size } catch {  }
  let person = 0
  let projects: Record<string, number> = {}
  if (cortexdbBinary() !== undefined) {
    try {
      const counts = await bucketCounts()
      person = counts.person
      projects = Object.fromEntries([...counts.projects].sort((a, b) => a[0].localeCompare(b[0])))
    } catch (e) { log('debug', 'memory: the buckets of the brain file could not be counted', { error: e }) }
  }
  return { file: tilde(brainDbFile()), bytes, person, projects }
}

function sizeText(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export interface StatusReport {
  status: MemoryStatus
  brain?: BrainFileInfo
  project?: string
  excluded?: string
  excludeProblem?: string
  regions: { project: ReturnType<typeof regionSummaries>, person: ReturnType<typeof regionSummaries> }
  /** What the session records say about the project's capture (only inside a project). */
  capture?: ProjectCaptureInfo
  text: string
}

/** What `memory_status` and `buracle mem status` print: the store, the counts per brain region, the last write and the last capture. */
export async function memoryStatusReport(ctx: MemoryCtx, opts: { nowMs?: number } = {}): Promise<StatusReport> {
  const now = opts.nowMs ?? Date.now()
  const slug = await currentProject(ctx)
  const bin = cortexdbBinary()
  // A brain that cannot be read (CortexDB does not answer) is reported as unreadable, never as empty.
  let items: { project: MemItem[], person: MemItem[] } | undefined
  if (bin !== undefined) {
    try { items = { project: slug !== undefined ? await listAll(projectRef(slug)) : [], person: await listAll(personRef()) } } catch { items = undefined }
  }
  const project = items?.project ?? []
  const person = items?.person ?? []
  const status = await computeStatus({ ...(slug !== undefined ? { slug } : {}), nowMs: now, ...(items !== undefined ? { items } : {}) })
  try { writeStatus(status) } catch {  }
  const regions = { project: regionSummaries(project, now), person: regionSummaries(person, now) }
  const lines: string[] = []
  lines.push(`Memory (CortexDB ${bin?.version ?? 'not installed'}): ${status.health}${status.reasons.length > 0 ? ` (${status.reasons.join(', ')})` : ''}`)
  for (const code of status.reasons) {
    const a = memReasonAdvice(code, status)
    lines.push(`  ${code}: ${a.detail}${a.fix !== undefined ? `; fix: ${a.fix}` : ''}`)
  }
  const excludeProblem = memoryExcludeConfig().problem
  if (excludeProblem !== undefined) lines.push(`  config: ${memoryExcludeProblemText(excludeProblem)}; fix the file by hand`)
  const excluded = slug === undefined ? await projectExclusion(ctx.cwd).catch(() => undefined) : undefined
  lines.push(slug !== undefined ? `Project ${slug}: ${status.counts.project} live memories · person: ${status.counts.person}`
    : excluded !== undefined ? `Project memory off here (${excluded}) · person: ${status.counts.person} live memories`
    : `No project here · person: ${status.counts.person} live memories`)
  const brain = await brainFileInfo().catch(() => undefined)
  if (brain !== undefined) {
    const buckets = [`person ${brain.person}`, ...Object.entries(brain.projects).map(([k, n]) => `${k} ${n}`)]
    lines.push(`Brain file: ${brain.file} (${sizeText(brain.bytes)}), one CortexDB file with a bucket per project and one for the person: ${buckets.join(' · ')} memories kept (retired ones included)`)
  } else lines.push(`Brain file: none yet (${tilde(brainDbFile())} appears with the first memory)`)
  const regionLine = (list: ReturnType<typeof regionSummaries>) => list.filter(r => r.count > 0).map(r => `${REGIONS.find(x => x.id === r.region)?.label ?? r.region} ${r.count}`).join(' · ')
  if (slug !== undefined && regionLine(regions.project) !== '') lines.push(`  project regions: ${regionLine(regions.project)}`)
  if (regionLine(regions.person) !== '') lines.push(`  person regions: ${regionLine(regions.person)}`)
  if (status.last_write !== undefined) lines.push(`Last write: ${memAge(now - Date.parse(status.last_write.at))} ago by ${status.last_write.by}`)
  // The session records know every capture try of the project, also the ones the status file never saw.
  const capture = slug !== undefined ? projectCaptureInfo(slug, now) : undefined
  const fileAt = status.last_capture !== undefined ? Date.parse(status.last_capture.at) : undefined
  if (status.last_capture !== undefined) lines.push(`Last capture: ${memAge(now - (fileAt as number))} ago (${status.last_capture.saved} saved, by ${status.last_capture.by}); \`buracle mem capture\` runs one now`)
  else if (capture?.lastDone !== undefined) lines.push(`Last capture: ${memAge(now - capture.lastDone.atMs)} ago (by ${capture.lastDone.h}); \`buracle mem capture\` runs one now`)
  else lines.push('Last capture: none yet; a session end captures what it learned, `buracle mem capture` does it on demand')
  const miss = capture?.lastMiss
  if (miss !== undefined && (fileAt === undefined || miss.atMs > fileAt) && (capture?.lastDone === undefined || miss.atMs > capture.lastDone.atMs)) {
    lines.push(`Last capture try: ${memAge(now - miss.atMs)} ago (${miss.h}) ${miss.state === 'gave-up' ? 'was given up' : 'will be tried again'}${miss.detail !== undefined ? `: ${miss.detail}` : ''}`)
  }
  if (capture !== undefined && (capture.owed > 0 || capture.gaveUp > 0)) {
    lines.push(`Capture owed: ${capture.owed} session(s) of this project${capture.gaveUp > 0 ? `, ${capture.gaveUp} given up (their session memories stay)` : ''}; \`buracle mem capture --pending --limit 20\` takes them now`)
  }
  if (capture !== undefined && capture.expired > 0) {
    lines.push(`Capture expired: ${capture.expired} session(s) of this project ended over 14 days ago before a model call took them; their session memories stay, \`buracle mem capture --session SID --harness H\` takes one by hand`)
  }
  const { harness: chosen, broken } = memoryPolicy()
  const dreamt = readDreamState().last
  if (broken === undefined && !dreamOn()) lines.push('Dream: off (memory.dream); `buracle mem dream` links memories that say the same on demand')
  if (dreamt !== undefined) {
    const by = dreamt.ranBy !== undefined ? ` by ${dreamt.ranBy}${dreamt.model !== undefined ? ` ${dreamt.model}` : ''}` : ''
    const what = dreamt.skipped === undefined ? `${dreamt.links ?? 0} group(s) of memories that say the same linked${(dreamt.links ?? 0) > 0 ? `, run ${dreamt.run ?? ''}` : ''}` : `stopped, ${dreamt.skipped}${dreamt.detail !== undefined ? `: ${dreamt.detail}` : ''}`
    lines.push(`Last dream: ${memAge(now - dreamt.at)} ago in ${dreamt.brain}${by}: ${what}`)
  }
  if (broken !== undefined) lines.push(`Model runner: none until config.yaml is repaired: ${broken}`)
  else if (chosen !== 'auto') lines.push(`Model runner: only ${chosen} (memory.runners.harness)`)
  const toolRunners = runnersLeftOut()
  if (toolRunners.length > 0) lines.push(`Model runner off: ${toolRunners.join(', ')}: ${RUNNER_KEEPS_TOOLS_WHY}`)
  const holds = runnerHolds(now)
  if (holds.length > 0) lines.push(`Model runners held: ${holds.map(x => `${x.harness} for ${memAge(x.until - now)} (${x.why})`).join('; ')}`)
  if (status.captures > 0) lines.push(`Inbox: ${status.captures} capture${status.captures === 1 ? '' : 's'} wait to be filed (memory_update with move: {kind, layer})`)
  return { status, ...(brain !== undefined ? { brain } : {}), ...(slug !== undefined ? { project: slug } : {}), ...(excluded !== undefined ? { excluded } : {}), ...(excludeProblem !== undefined ? { excludeProblem } : {}), ...(capture !== undefined ? { capture } : {}), regions, text: lines.join('\n') }
}

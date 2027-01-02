import { createHash } from 'node:crypto'
import { accessSync, constants, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { atomicWriteSync, ensureDirSync, readJsonSafeSync, realPath } from '../engine/fsx'
import { log } from '../engine/log'
import { stateDir } from '../engine/paths'
import { git } from './gitx'
import { withFileLock } from './session-store'

/**
 * The proof of a plan's last full-check run (`buracle plan full-check`): when it ran, and the tree it ran on. It tells
 * whether code changed after the tests. The record (`state/plan-runs/<id>.json`) is keyed by the plan path, so it
 * survives a new session.
 */
export interface FullCheck { at: number, dir: string, fingerprint: string }

export type TreeState = { state: 'unchanged' | 'changed', at: number } | { state: 'unknown', reason: string }

const LOCK_WAIT_MS = 1_000
const HASH_BATCH = 200

export function planRunFile(planPath: string): string {
  const id = createHash('sha256').update(resolve(planPath)).digest('hex').slice(0, 16)
  return join(stateDir(), 'plan-runs', `${id}.json`)
}

/** The last recorded full-check run. A file from a version that also counted time and rounds keeps its proof. */
export function lastFullCheck(planPath: string): FullCheck | undefined {
  const r = readJsonSafeSync<unknown>(planRunFile(planPath))
  if (!r.ok) {
    if (r.code !== 'missing') log('warn', 'plan run record unreadable', { path: planPath, error: r.error })
    return undefined
  }
  const o = r.value as { v?: unknown, path?: unknown, lastFullCheck?: Partial<FullCheck> | null } | null
  if (o === null || typeof o !== 'object' || o.v !== 1 || o.path !== resolve(planPath)) return undefined
  const fc = o.lastFullCheck
  if (fc === null || typeof fc !== 'object' || typeof fc.at !== 'number' || typeof fc.dir !== 'string' || typeof fc.fingerprint !== 'string') return undefined
  return { at: fc.at, dir: fc.dir, fingerprint: fc.fingerprint }
}

/** Records that the full checks ran on the tree of `dir`; undefined when `dir` is no git checkout. */
export async function recordFullCheck(planPath: string, dir: string, now: number): Promise<FullCheck | undefined> {
  const tree = await treeFingerprint(dir, [planPath])
  if (tree === undefined) return undefined
  const check: FullCheck = { at: now, dir: tree.root, fingerprint: tree.fingerprint }
  const file = planRunFile(planPath)
  ensureDirSync(dirname(file))
  withFileLock(file, () => atomicWriteSync(file, JSON.stringify({ v: 1, path: resolve(planPath), lastFullCheck: check }, null, 2) + '\n'), LOCK_WAIT_MS)
  return check
}

/**
 * A digest of the tree the checks run on, at the cost of the changed files only. Every path git does not ignore
 * enters with a git blob id: the index's id (`git ls-files -s`, so a commit or a staged edit changes it) for a file
 * the working tree leaves as it is, and the id of the working-tree content (`git hash-object`) for a file
 * `git diff-files` reports and for every untracked file. A file git reports only for its timestamps hashes to the
 * index's id again, so it does not count as a change. The plan file is left out: it records the evidence.
 */
export async function treeFingerprint(dir: string, exclude: readonly string[]): Promise<{ root: string, fingerprint: string } | undefined> {
  const top = await git(dir, ['rev-parse', '--show-toplevel'], { readOnly: true })
  if (!top.ok || top.out === '') return undefined
  const root = top.out
  const real = (p: string): string => { try { return realPath(p) } catch { return p } }
  const skip = new Set(exclude.map(p => relative(real(root), real(p))))
  const [index, dirty, untracked] = await Promise.all([
    git(root, ['ls-files', '-s', '-z'], { readOnly: true }),
    // A permission change moves the ctime, not the content: only size, mtime and inode send a file to be hashed.
    git(root, ['-c', 'core.trustctime=false', 'diff-files', '--name-only', '-z'], { readOnly: true }),
    git(root, ['ls-files', '-z', '--others', '--exclude-standard'], { readOnly: true }),
  ])
  if (!index.ok || !dirty.ok || !untracked.ok) return undefined
  const paths = (out: string): string[] => out.split('\0').filter(p => p !== '' && !skip.has(p))
  const ids = new Map<string, string>()
  for (const entry of paths(index.stdout)) {
    const tab = entry.indexOf('\t')
    const [mode, oid, stage] = entry.slice(0, tab).split(' ')
    const path = entry.slice(tab + 1)
    if (!skip.has(path)) ids.set(path, `${ids.has(path) ? `${ids.get(path)}+` : ''}${mode}:${oid}:${stage}`)
  }
  const reread = [...new Set([...paths(dirty.stdout), ...paths(untracked.stdout)])]
  const files: string[] = []
  for (const p of reread) {
    const abs = join(root, p)
    try {
      if (!statSync(abs).isFile()) { ids.set(p, 'not-a-file'); continue }
      accessSync(abs, constants.R_OK)
      files.push(p)
    } catch (e) {
      ids.set(p, (e as { code?: string }).code === 'ENOENT' ? 'missing' : `unreadable:${statSync(abs, { throwIfNoEntry: false })?.mtimeMs ?? 0}`)
    }
  }
  for (let i = 0; i < files.length; i += HASH_BATCH) {
    const batch = files.slice(i, i + HASH_BATCH)
    const hashed = await git(root, ['hash-object', '--', ...batch], { readOnly: true })
    const out = hashed.stdout.split('\n').filter(l => l !== '')
    if (!hashed.ok || out.length !== batch.length) return undefined
    batch.forEach((p, k) => {
      const old = ids.get(p)
      ids.set(p, `${old !== undefined && /^\d/.test(old) ? old.split(':')[0] : 'new'}:${out[k]}:0`)
    })
  }
  const h = createHash('sha256')
  for (const p of [...ids.keys()].sort()) h.update(`${p}\0${ids.get(p)}\n`)
  return { root, fingerprint: h.digest('hex') }
}

/** Whether the tree still is the one the last full-check run proved. */
export async function treeState(planPath: string): Promise<TreeState> {
  const fc = lastFullCheck(planPath)
  if (fc === undefined) return { state: 'unknown', reason: 'no full-check run is recorded' }
  const now = await treeFingerprint(fc.dir, [planPath])
  if (now === undefined) return { state: 'unknown', reason: `the checked folder ${fc.dir} is gone or not a git checkout` }
  return { state: now.fingerprint === fc.fingerprint ? 'unchanged' : 'changed', at: fc.at }
}

export function treeLine(t: TreeState): string {
  if (t.state === 'unknown') return `Tree: not proven (${t.reason})`
  const at = new Date(t.at).toISOString().slice(0, 16).replace('T', ' ')
  return t.state === 'unchanged'
    ? `Tree: unchanged since the full-check run of ${at} UTC; that run stands`
    : `Tree: changed since the full-check run of ${at} UTC; run the full checks once more and record them with 'buracle plan full-check'`
}

export const TREE_CHANGED = "the tree changed after the last full-check run, so that run no longer proves it: run the full checks (and the deferred long checks) once more on the final tree and record them with 'buracle plan full-check'"

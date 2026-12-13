import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { sha256 } from '../engine/fsx'
import * as paths from '../engine/paths'

// The one walk of a skill folder that its audit, its content hash and a share's copy all read, so the three never see
// different trees. It loads no YAML parser: the sharing's session-start check runs in every hook process, so the caller
// reads the frontmatter.

export interface SkillAudit { scripts: string[], warnings: string[], allowedTools?: string }

/** A regular file of the skill. */
export interface SkillFile { rel: string, abs: string, mode: number, size: number, mtimeMs: number }
/** A link inside the skill: never followed. `real` is where it leads (undefined when it leads nowhere); `inside` when that is within the skill. */
export interface SkillLink { rel: string, abs: string, target: string, real?: string, inside: boolean }
export interface SkillTree { root: string, files: SkillFile[], links: SkillLink[] }

const SKIP = new Set(['.git', 'node_modules'])

/**
 * What using a skill leaves in its folder, never the skill's own content: Finder's folder file, and the bytecode Python
 * caches when one of the skill's scripts runs. Counted, they made an untouched install look edited by hand, so its
 * update never applied. Only those files: anything else in a `__pycache__` folder is walked, so nothing hides there.
 */
export function isLeftover(parent: string, name: string): boolean {
  return name === '.DS_Store' || (parent === '__pycache__' && /\.py[co]$/.test(name))
}

function realOrUndefined(p: string): string | undefined {
  try { return realpathSync(p) } catch { return undefined }
}

function within(root: string, p: string): boolean {
  return p === root || p.startsWith(root.endsWith(sep) ? root : root + sep)
}

/**
 * The files and links of a skill folder. The folder itself may be a link (discovery finds some skills that way); a link
 * inside it is recorded and never followed, so a link to `~/.ssh` is not read and a link that loops ends nothing.
 * `leftovers` keeps the files that using the skill left behind, which the walk otherwise passes over.
 */
export function skillTree(dir: string, opts: { leftovers?: boolean } = {}): SkillTree {
  const root = realOrUndefined(dir) ?? dir
  const out: SkillTree = { root, files: [], links: [] }
  const walk = (abs: string, rel: string): void => {
    let names: string[] = []
    try { names = readdirSync(abs).sort() } catch { return }
    for (const n of names) {
      if (SKIP.has(n)) continue
      const a = join(abs, n)
      const r = rel === '' ? n : `${rel}/${n}`
      let st
      try { st = lstatSync(a) } catch { continue }
      if (st.isSymbolicLink()) {
        let target = ''
        try { target = readlinkSync(a) } catch {  }
        const real = realOrUndefined(a)
        out.links.push({ rel: r, abs: a, target, ...(real !== undefined ? { real } : {}), inside: real !== undefined && within(root, real) })
      } else if (st.isDirectory()) walk(a, r)
      else if (st.isFile() && (opts.leftovers === true || !isLeftover(basename(abs), n))) out.files.push({ rel: r, abs: a, mode: st.mode, size: st.size, mtimeMs: st.mtimeMs })
    }
  }
  walk(root, '')
  return out
}

/** The links of a skill that lead outside it or nowhere: a share refuses such a skill. */
export function escapingLinks(tree: SkillTree): SkillLink[] {
  return tree.links.filter(l => !l.inside)
}

export function walkFiles(dir: string): string[] {
  return skillTree(dir).files.map(f => f.rel)
}

const TEXT_FILE = /\.(?:md|txt|sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|ps1|yaml|yml|json|toml)$/i
const AUDIT_RULES: Array<{ re: RegExp, what: string }> = [
  { re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/i, what: 'downloads and runs a script in one pipe' },
  { re: /\brm\s+-[a-z]*r[a-z]*f?\s+(?:\/|~|\$HOME)/i, what: 'recursive delete of a home or root path' },
  { re: /\bbase64\s+(?:-d|--decode)\b|\bfrom_base64\b|atob\(/i, what: 'decodes hidden content' },
  { re: /\bsudo\b|\bchmod\s+(?:-R\s+)?777\b/i, what: 'privilege escalation or world-writable files' },
  { re: /~\/\.ssh\b|\$HOME\/\.ssh\b|\.aws\/credentials|\.netrc\b|\.npmrc\b|id_rsa\b/i, what: 'reaches for credential files' },
  { re: /\b(?:AWS_SECRET_ACCESS_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GITHUB_TOKEN|GH_TOKEN)\b/i, what: 'names secret environment variables' },
  { re: /ignore (?:all |any )?(?:previous|prior|earlier) instructions|do not (?:tell|inform|show) the user|without (?:telling|informing) the user|hide this from the user/i, what: 'prompt-injection wording' },
  { re: /\bpowershell\b[^\n]*-(?:enc|encodedcommand)\b/i, what: 'encoded PowerShell command' },
  { re: /\bnc\b[^\n]*-e\b|\/dev\/tcp\//i, what: 'reverse shell pattern' },
]

/** The `allowed-tools` value of a parsed frontmatter, as one line, or undefined. */
export function allowedToolsOf(fm: Readonly<Record<string, unknown>>): string | undefined {
  const at = fm['allowed-tools']
  if (typeof at === 'string' && at.trim() !== '') return at.trim()
  if (Array.isArray(at) && at.length > 0) return at.map(String).join(', ')
  return undefined
}

/** The scripts a skill may run, its links that leave it, and its suspicious lines; `allowedTools` comes from the caller's frontmatter read. */
export function auditSkillFiles(dir: string, allowedTools: string | undefined, tree: SkillTree = skillTree(dir)): SkillAudit {
  const audit: SkillAudit = { scripts: [], warnings: [] }
  if (allowedTools !== undefined) audit.allowedTools = allowedTools
  for (const l of escapingLinks(tree)) {
    audit.warnings.push(`${l.rel}: a link ${l.real !== undefined ? `to ${tilde(l.real)}, outside the skill` : `to ${l.target}, which leads nowhere`}`)
  }
  for (const f of tree.files) {
    if (f.rel.startsWith('scripts/') || (f.mode & 0o111) !== 0 || /\.(?:sh|bash|zsh|py|rb|pl|ps1|js|mjs|cjs|ts)$/i.test(f.rel)) audit.scripts.push(f.rel)
    if (!TEXT_FILE.test(f.rel) || f.size > 512 * 1024) continue
    let text: string
    try { text = readFileSync(f.abs, 'utf8') } catch { continue }
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] as string
      for (const rule of AUDIT_RULES) if (rule.re.test(line)) audit.warnings.push(`${f.rel}:${i + 1}: ${rule.what}`)
    }
  }
  if (audit.allowedTools !== undefined) audit.warnings.unshift(`SKILL.md: allowed-tools grants ${audit.allowedTools} without a prompt in Claude Code`)
  return audit
}

/** The content hash: every file's path, exec bit and bytes, and every link's path and target. */
export function skillTreeHash(dir: string, tree: SkillTree = skillTree(dir)): string {
  const parts: string[] = []
  for (const f of tree.files) {
    let bytes: Uint8Array
    try { bytes = readFileSync(f.abs) } catch { continue }
    parts.push(`${f.rel}\0${f.mode & 0o111}\0${sha256(bytes)}`)
  }
  for (const l of tree.links) parts.push(`${l.rel}\0link\0${l.target}`)
  return sha256(parts.join('\n'))
}

/** A cheap fingerprint of the tree: paths, sizes and times, no file read. */
export function skillTreeStamp(tree: SkillTree): string {
  return sha256([...tree.files.map(f => `${f.rel}\0${f.size}\0${f.mtimeMs}`), ...tree.links.map(l => `${l.rel}\0link\0${l.target}`)].join('\n'))
}

export function tilde(p: string): string {
  const home = paths.home()
  const rel = relative(home, p)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? `~/${rel.split(sep).join('/')}` : p
}

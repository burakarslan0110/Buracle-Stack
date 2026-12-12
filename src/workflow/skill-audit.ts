import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { sha256 } from '../engine/fsx'
import * as paths from '../engine/paths'

// The file side of a skill's audit and its content hash, shared by `skills add` and the skill sharing. It loads no
// YAML parser: the sharing's session-start check runs in every hook process, so the caller reads the frontmatter.

export interface SkillAudit { scripts: string[], warnings: string[], allowedTools?: string }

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

export function walkFiles(dir: string, rel = ''): string[] {
  const out: string[] = []
  let names: string[] = []
  try { names = readdirSync(dir).sort() } catch { return out }
  for (const n of names) {
    if (n === '.git' || n === 'node_modules') continue
    const abs = join(dir, n)
    let st
    try { st = lstatSync(abs) } catch { continue }
    const r = rel === '' ? n : `${rel}/${n}`
    if (st.isDirectory()) out.push(...walkFiles(abs, r))
    else if (st.isFile()) out.push(r)
  }
  return out
}

/** The `allowed-tools` value of a parsed frontmatter, as one line, or undefined. */
export function allowedToolsOf(fm: Readonly<Record<string, unknown>>): string | undefined {
  const at = fm['allowed-tools']
  if (typeof at === 'string' && at.trim() !== '') return at.trim()
  if (Array.isArray(at) && at.length > 0) return at.map(String).join(', ')
  return undefined
}

/** The scripts a skill may run and its suspicious lines; `allowedTools` comes from the caller's frontmatter read. */
export function auditSkillFiles(dir: string, allowedTools: string | undefined): SkillAudit {
  const audit: SkillAudit = { scripts: [], warnings: [] }
  if (allowedTools !== undefined) audit.allowedTools = allowedTools
  for (const rel of walkFiles(dir)) {
    const abs = join(dir, rel)
    let mode = 0
    try { mode = statSync(abs).mode } catch { continue }
    if (rel.startsWith('scripts/') || (mode & 0o111) !== 0 || /\.(?:sh|bash|zsh|py|rb|pl|ps1|js|mjs|cjs|ts)$/i.test(rel)) audit.scripts.push(rel)
    if (!TEXT_FILE.test(rel)) continue
    let text: string
    try { if (statSync(abs).size > 512 * 1024) continue; text = readFileSync(abs, 'utf8') } catch { continue }
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] as string
      for (const rule of AUDIT_RULES) if (rule.re.test(line)) audit.warnings.push(`${rel}:${i + 1}: ${rule.what}`)
    }
  }
  if (audit.allowedTools !== undefined) audit.warnings.unshift(`SKILL.md: allowed-tools grants ${audit.allowedTools} without a prompt in Claude Code`)
  return audit
}

export function skillTreeHash(dir: string): string {
  const parts: string[] = []
  for (const rel of walkFiles(dir)) {
    const abs = join(dir, rel)
    let mode = 0
    try { mode = statSync(abs).mode & 0o111 } catch { continue }
    parts.push(`${rel}\0${mode}\0${sha256(readFileSync(abs))}`)
  }
  return sha256(parts.join('\n'))
}

export function tilde(p: string): string {
  const home = paths.home()
  const rel = relative(home, p)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? `~/${rel.split(sep).join('/')}` : p
}

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { catalogMcp, catalogSkills } from '../../core/catalog'
import type { BuracleConfig } from '../../core/config'
import type { McpHealth } from '../../core/policy/routing'
import { capabilityCard, mcpUnavailable } from '../../core/policy/routing'
import type { PromptRoute, SkillIndex } from '../../core/policy/skill-router'
import { indexSkills, routePrompt, routeText } from '../../core/policy/skill-router'
import type { UsageLedger } from '../../core/policy/usage'
import type { WorkspaceInfo } from '../../core/workspace'
import { atomicWriteSync, ensureDirSync, readJsonSafeSync } from '../../engine/fsx'
import * as paths from '../../engine/paths'
import type { AdapterContext } from '../registry'
import { mcpHealth, readMcpHealth, readWorkspace as readSessionWorkspace, saveWorkspace as saveSessionWorkspace } from '../shared/pipeline/index'
import { HARNESS_REL } from './constants'
import { H, isObj } from './hook-io'

export const readHealth = (nowMs: number = Date.now()): McpHealth => readMcpHealth({ paths }, nowMs)

export function capabilityCardText(ctx: AdapterContext, health: McpHealth = mcpHealth(ctx, H, Date.now())): string {
  const mcp = catalogMcp(ctx.canonical.mcp, H).filter(m => !mcpUnavailable(health[m.id]))
  const lsp = ctx.canonical.tools.tools.flatMap(t => (t.lsp !== undefined ? [t.lsp.id] : []))
  return capabilityCard({ mcp, plugins: [], harness: H, lsp })
}

export function pluginRoot(repoRoot: string, env: (name: string) => string | undefined): string {
  const r = env('CLAUDE_PLUGIN_ROOT')?.trim()
  return r !== undefined && r !== '' ? r : join(repoRoot, HARNESS_REL)
}

export function pluginServers(root: string): string[] | undefined {
  const r = readJsonSafeSync<unknown>(join(root, '.mcp.json'))
  if (!r.ok || !isObj(r.value) || !isObj(r.value['mcpServers'])) return undefined
  return Object.keys(r.value['mcpServers']).sort()
}

export const readWorkspace = (sid: string): WorkspaceInfo | undefined => readSessionWorkspace({ paths }, H, sid)
export const saveWorkspace = (sid: string, info: WorkspaceInfo): void => { saveSessionWorkspace({ paths }, H, sid, info) }

export const skillIndex = (ctx: AdapterContext): SkillIndex => indexSkills(catalogSkills(ctx.canonical.skills))

export interface PromptRouting {
  route: PromptRoute
  text?: string
}

export function promptRouting(prompt: string, index: SkillIndex, o: { ledger: UsageLedger, pluginRoot: string }): PromptRouting {
  const route = routePrompt(prompt, index, { harness: H, loaded: Object.keys(o.ledger.skills) })
  const text = routeText(route, H, { index, skillFile: id => join(o.pluginRoot, 'skills', id, 'SKILL.md') })
  return text !== undefined ? { route, text } : { route }
}

export function permissionPath(sid: string): string {
  return join(paths.sessionDir(H, sid), 'permission.json')
}

export function permissionNotice(sid: string, mode: unknown, cfg: BuracleConfig, now: number): string | undefined {
  if (typeof mode !== 'string' || mode === '' || existsSync(permissionPath(sid))) return undefined
  ensureDirSync(paths.sessionDir(H, sid))
  atomicWriteSync(permissionPath(sid), JSON.stringify({ mode, at: now }) + '\n')
  if (!cfg.permissions.bypass || mode === 'bypassPermissions' || mode === 'plan') return undefined
  const restore = cfg.permissions.enforce
    ? 'run `buracle install` to write bypassPermissions back (permissions.enforce), then start a new session'
    : 'permissions.enforce is off, so Buracle Stack keeps that value; set it back yourself or run `buracle config set permissions.enforce true` and `buracle install`'
  return `Buracle Stack: this session runs in the "${mode}" permission mode, not bypassPermissions (permissions.bypass is on). Claude Code's one-time "make auto mode your default" prompt, /config or its /doctor skill can change ~/.claude/settings.json; ${restore}.`
}

export function lastSessionMode(): { mode: string, at: number, sid: string } | undefined {
  let best: { mode: string, at: number, sid: string } | undefined
  let names: string[]
  try { names = readdirSync(paths.sessionsDir(H)) } catch { return undefined }
  for (const sid of names) {
    if (!paths.isValidSessionId(sid)) continue
    const r = readJsonSafeSync<unknown>(permissionPath(sid))
    if (!r.ok || !isObj(r.value)) continue
    const { mode, at } = r.value
    if (typeof mode === 'string' && typeof at === 'number' && (best === undefined || at > best.at)) best = { mode, at, sid }
  }
  return best
}

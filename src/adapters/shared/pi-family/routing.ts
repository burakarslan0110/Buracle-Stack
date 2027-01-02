import type { CatalogSkill } from '../../../core/catalog'
import type { McpHealth } from '../../../core/policy/routing'
import type { PromptRoute, SkillIndex } from '../../../core/policy/skill-router'
import { indexSkills, ROUTE_CAPS, routePrompt, routeText } from '../../../core/policy/skill-router'
import type { UsageLedger } from '../../../core/policy/usage'
import { sessionMcpHealth } from '../../../core/policy/usage'
import type { Harness } from '../../../core/events'

export function mergeRoutes(routes: readonly PromptRoute[], index: SkillIndex): PromptRoute {
  const [first] = routes
  if (first !== undefined && routes.length === 1) return first
  const explicit = (id: string): boolean => index.skills.some(s => s.id === id && s.explicit)
  const union = (ids: readonly string[]): string[] => [...new Set(ids)]
  const invoked = union(routes.flatMap(r => r.invoked))
  const asks = union(routes.flatMap(r => r.load)).filter(id => !invoked.includes(id))
  const load = asks.slice(0, ROUTE_CAPS.load)
  const candidates = [...invoked, ...load].some(explicit) ? [] : union([...asks.slice(ROUTE_CAPS.load), ...routes.flatMap(r => r.candidates)])
    .filter(id => !explicit(id) && !invoked.includes(id) && !load.includes(id)).slice(0, ROUTE_CAPS.candidates)
  return { invoked, load, candidates }
}

export interface LedgerAccess { load(sid: string): UsageLedger; update(sid: string, fn: (l: UsageLedger) => UsageLedger): UsageLedger }

export function sessionHealth(health: McpHealth, ledger: LedgerAccess, lsid: string | undefined): McpHealth {
  return lsid === undefined ? health : sessionMcpHealth(health, ledger.load(lsid))
}

export const skillIndex = (skills: readonly CatalogSkill[]): SkillIndex => indexSkills(skills)

export interface PromptRouting {
  route: PromptRoute
  text?: string
}

export function promptRouting(prompt: string, index: SkillIndex, o: { harness: Harness, loaded: readonly string[] }): PromptRouting {
  const route = routePrompt(prompt, index, { harness: o.harness, loaded: o.loaded })
  const text = routeText(route, o.harness, { index })
  return text !== undefined ? { route, text } : { route }
}

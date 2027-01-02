import { join } from 'node:path'
import { catalogMcp, catalogSkills } from '../../core/catalog'
import type { Harness } from '../../core/events'
import { capabilityCard, mcpUnavailable, type McpHealth } from '../../core/policy/routing'
import { indexSkills, routePrompt, routeText, type PromptRoute } from '../../core/policy/skill-router'
import type { UsageLedger } from '../../core/policy/usage'
import type { AdapterContext } from '../registry'
import { mcpHealth } from './pipeline/index'

// What a command-hook adapter needs for the capability card (H15) and the note on the skills a prompt names (H22): the same
// text on every harness, with the harness's own skill and MCP names.

export function capabilityCardText(ctx: AdapterContext, h: Harness, health: McpHealth = mcpHealth(ctx, h, Date.now())): string {
  const mcp = catalogMcp(ctx.canonical.mcp, h).filter(m => !mcpUnavailable(health[m.id]))
  const lsp = ctx.canonical.tools.tools.flatMap(t => (t.lsp !== undefined ? [t.lsp.id] : []))
  return capabilityCard({ mcp, plugins: [], harness: h, lsp })
}

export interface PromptRouting { route: PromptRoute, text?: string }

/** The skills a prompt names, and the note that tells the model; `skillsDir` is where the harness reads the skills from. */
export function promptRouting(ctx: AdapterContext, h: Harness, prompt: string, o: { ledger: UsageLedger, skillsDir: string }): PromptRouting {
  const index = indexSkills(catalogSkills(ctx.canonical.skills))
  const route = routePrompt(prompt, index, { harness: h, loaded: Object.keys(o.ledger.skills) })
  const text = routeText(route, h, { index, skillFile: id => join(o.skillsDir, id, 'SKILL.md') })
  return text !== undefined ? { route, text } : { route }
}

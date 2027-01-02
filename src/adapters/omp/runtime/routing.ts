import { promptRouting as familyPromptRouting, type PromptRouting } from '../../shared/pi-family/routing'

export { mergeRoutes, sessionHealth, skillIndex } from '../../shared/pi-family/routing'
export type { LedgerAccess, PromptRouting } from '../../shared/pi-family/routing'

export function isDeviceWrite(toolName: string, input: Record<string, unknown>): boolean {
  const p = input['path']
  return toolName === 'write' && typeof p === 'string' && /^xd:\/\//i.test(p.trim())
}

export function promptRouting(prompt: string, index: Parameters<typeof familyPromptRouting>[1], o: Omit<Parameters<typeof familyPromptRouting>[2], 'harness'>): PromptRouting {
  return familyPromptRouting(prompt, index, { harness: 'omp', ...o })
}

export function patchEdits(patch: string): Array<{ path: string, removed: string, added: string }> {
  const out: Array<{ path: string, removed: string[], added: string[] }> = []
  if (typeof patch !== 'string' || patch === '') return []
  let cur: { path: string, removed: string[], added: string[] } | undefined
  const open = (path: string): void => {
    const p = path.trim().replace(/^["']|["']$/g, '')
    cur = out.find(e => e.path === p)
    if (cur === undefined) { cur = { path: p, removed: [], added: [] }; out.push(cur) }
  }
  const star = /\*\*\* (?:Begin Patch|Update File:|Add File:)/.test(patch)
  for (const line of patch.split(/\r?\n/)) {
    if (star) {
      const h = /^\*\*\* (Add|Update|Delete) File:\s*(.+)$/.exec(line.trim())
      if (h) { if (h[1] === 'Delete') cur = undefined; else open(h[2] ?? ''); continue }
      const mv = /^\*\*\* Move to:\s*(.+)$/.exec(line.trim())
      if (mv && cur !== undefined) { cur.path = (mv[1] ?? '').trim(); continue }
      if (line.startsWith('***')) continue
    } else {
      if (line.startsWith('+++ ')) { const p = line.slice(4).split('\t')[0]?.trim() ?? ''; if (p === '/dev/null') cur = undefined; else open(p.replace(/^b\//, '')); continue }
      if (line.startsWith('--- ')) continue
    }
    if (cur === undefined) continue
    if (line.startsWith('+')) cur.added.push(line.slice(1))
    else if (line.startsWith('-')) cur.removed.push(line.slice(1))
  }
  return out.map(e => ({ path: e.path, removed: e.removed.join('\n'), added: e.added.join('\n') }))
}

export function patchDeletes(patch: string): string[] {
  const out: string[] = []
  if (typeof patch !== 'string' || patch === '') return out
  const add = (path: string): void => {
    const p = path.trim().replace(/^["']|["']$/g, '')
    if (p !== '' && !out.includes(p)) out.push(p)
  }
  const star = /\*\*\* (?:Begin Patch|Update File:|Add File:|Delete File:)/.test(patch)
  let from: string | undefined
  for (const line of patch.split(/\r?\n/)) {
    if (star) {
      const h = /^\*\*\* Delete File:\s*(.+)$/.exec(line.trim())
      if (h) add(h[1] ?? '')
      continue
    }
    const file = line.slice(4).split('\t')[0]?.trim() ?? ''
    if (line.startsWith('+++ ') && file === '/dev/null' && from !== undefined && from !== '/dev/null') add(from.replace(/^a\//, ''))
    from = line.startsWith('--- ') ? file : undefined
  }
  return out
}

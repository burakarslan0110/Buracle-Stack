import { describe, expect, test } from 'bun:test'
import { patchDeletes, patchEdits } from '../../../src/core/policy/code-facts'

describe('patchEdits', () => {
  test('Codex patches and unified diffs per file', () => {
    const patch = ['*** Begin Patch', '*** Update File: src/a.ts', '@@', '-export function f(a) {', '+export function f(a, b) {', ' body', '*** Add File: src/b.ts', "+import { z } from 'zod'", '*** Delete File: src/c.ts', '*** End Patch'].join('\n')
    expect(patchEdits(patch)).toEqual([
      { path: 'src/a.ts', removed: 'export function f(a) {', added: 'export function f(a, b) {' },
      { path: 'src/b.ts', removed: '', added: "import { z } from 'zod'" },
    ])
    const diff = ['--- a/x.py', '+++ b/x.py', '@@ -1 +1 @@', '-def g(a):', '+def g(a, b):'].join('\n')
    expect(patchEdits(diff)).toEqual([{ path: 'x.py', removed: 'def g(a):', added: 'def g(a, b):' }])
    expect(patchEdits('')).toEqual([])
  })
})

describe('patchDeletes', () => {
  test('the files a Codex patch or a unified diff deletes, and nothing else', () => {
    const patch = ['*** Begin Patch', '*** Update File: src/a.ts', '@@', '-x', '+y', '*** Delete File: src/c.ts', "*** Delete File: 'cmd/old.go'", '*** Add File: src/b.ts', '+z', '*** End Patch'].join('\n')
    expect(patchDeletes(patch)).toEqual(['src/c.ts', 'cmd/old.go'])
    const diff = ['--- a/x.py', '+++ /dev/null', '@@ -1 +0,0 @@', '-def g(a):', '--- a/y.py', '+++ b/y.py', '@@ -1 +1 @@', '-a', '+b', '--- /dev/null', '+++ b/z.py', '@@ -0,0 +1 @@', '+c'].join('\n')
    expect(patchDeletes(diff)).toEqual(['x.py'])
    expect(patchDeletes(['*** Begin Patch', '*** Add File: n.go', '+package n', '*** End Patch'].join('\n'))).toEqual([])
    expect(patchDeletes('')).toEqual([])
  })
})

import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { EMBED_MODEL, embedModelDir, installEmbedModel, readEmbedModel } from '../../src/engine/toolchain/embed-model'
import { loadEmbedder } from '../../src/memory/embed'
import { tinyModel } from '../helpers/embed-model'
import { withSandbox } from '../helpers/sandbox'

const { files, pins } = tinyModel({ '[UNK]': [0, 0], red: [1, 0], crimson: [0.9, 0.1], car: [0, 1] })

function server(served: Record<string, Uint8Array | number>): { fetch: (url: string) => Promise<Response>, urls: string[] } {
  const urls: string[] = []
  return { urls, fetch: async url => {
    urls.push(url)
    const f = served[url.split('/').pop() ?? '']
    return typeof f === 'object' ? new Response(new Uint8Array(f)) : new Response('', { status: f ?? 404 })
  } }
}

describe('the similarity model', () => {
  test('both files come from the pinned commit, are checked and load; a second install fetches nothing', async () => {
    await withSandbox(async () => {
      expect(readEmbedModel(pins).status).toBe('missing')
      expect(loadEmbedder(pins)).toBeUndefined()
      const old = join(dirname(embedModelDir()), 'another-commit')
      mkdirSync(old, { recursive: true })
      const s = server(files)
      expect(await installEmbedModel({ fetch: s.fetch, pins })).toEqual({ ok: true, changed: true })
      expect(s.urls).toEqual(pins.map(p => `https://huggingface.co/${EMBED_MODEL.repo}/resolve/${EMBED_MODEL.commit}/${p.name}`))
      expect(existsSync(old)).toBe(false)
      expect(readdirSync(embedModelDir()).sort()).toEqual(['model.safetensors', 'tokenizer.json'])
      expect(await installEmbedModel({ fetch: s.fetch, pins })).toEqual({ ok: true, changed: false })
      expect(s.urls).toHaveLength(2)
      expect([...loadEmbedder(pins)?.('Red') ?? []]).toEqual([1, 0])
    })
  })

  test('a wrong, oversized or missing download writes nothing; a damaged file is not loaded and is fetched again', async () => {
    await withSandbox(async () => {
      const other = new Uint8Array(files['model.safetensors'] as Uint8Array)
      other[other.length - 1] = 7
      expect(await installEmbedModel({ fetch: server({ ...files, 'model.safetensors': other }).fetch, pins })).toMatchObject({ ok: false, error: expect.stringContaining('does not match the pinned') })
      expect(await installEmbedModel({ fetch: async () => new Response('', { headers: { 'content-length': '99999999' } }), pins })).toMatchObject({ ok: false, error: expect.stringContaining('the pinned file has') })
      expect(await installEmbedModel({ fetch: server({ 'tokenizer.json': 503 }).fetch, pins })).toMatchObject({ ok: false, error: expect.stringContaining('HTTP 503') })
      expect(await installEmbedModel({ fetch: async () => { throw new Error('offline') }, pins })).toMatchObject({ ok: false, error: expect.stringContaining('offline') })
      expect(existsSync(embedModelDir())).toBe(false)

      await installEmbedModel({ fetch: server(files).fetch, pins })
      writeFileSync(join(embedModelDir(), 'model.safetensors'), other)
      expect(readEmbedModel(pins).status).toBe('damaged')
      expect(loadEmbedder(pins)).toBeUndefined()
      expect(await installEmbedModel({ fetch: server(files).fetch, pins })).toEqual({ ok: true, changed: true })
      expect(readEmbedModel(pins).status).toBe('ok')
    })
  })

  test('the shipped pins name a full commit and sha256', () => {
    expect(EMBED_MODEL.commit).toMatch(/^[0-9a-f]{40}$/)
    for (const f of EMBED_MODEL.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
  })
})

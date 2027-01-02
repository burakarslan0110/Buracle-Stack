import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha256 } from '../fsx'
import * as paths from '../paths'

// The small model a dream finds similar memories with. It is optional: without it a dream goes by the words alone. Both
// files are pinned to one commit and to their sha256, and nothing else is ever downloaded for it.
export interface EmbedFile { name: string, sha256: string, bytes: number }

export const EMBED_MODEL = {
  name: 'potion-base-8M',
  repo: 'minishlab/potion-base-8M',
  commit: 'bf8b056651a2c21b8d2565580b8569da283cab23',
  license: 'MIT',
  files: [
    { name: 'tokenizer.json', sha256: 'e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50', bytes: 683_666 },
    { name: 'model.safetensors', sha256: 'f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2', bytes: 30_236_760 },
  ] as readonly EmbedFile[],
} as const

const DOWNLOAD_TIMEOUT_MS = 180_000

function modelsDir(): string { return join(paths.toolchainDir(), 'memory-model') }
export function embedModelDir(): string { return join(modelsDir(), EMBED_MODEL.commit.slice(0, 12)) }

export type EmbedModelFiles = { status: 'ok', files: Record<string, Uint8Array> } | { status: 'missing' | 'damaged', detail: string }

/** The files of the installed model, checked against their pins. */
export function readEmbedModel(pins: readonly EmbedFile[] = EMBED_MODEL.files): EmbedModelFiles {
  const files: Record<string, Uint8Array> = {}
  for (const f of pins) {
    let bytes: Uint8Array
    try { bytes = new Uint8Array(readFileSync(join(embedModelDir(), f.name))) } catch { return { status: 'missing', detail: `${EMBED_MODEL.name} is not in the toolchain (buracle install)` } }
    if (sha256(bytes) !== f.sha256) return { status: 'damaged', detail: `${join(embedModelDir(), f.name)} does not match its pinned sha256 (buracle install fetches it again)` }
    files[f.name] = bytes
  }
  return { status: 'ok', files }
}

export type EmbedModelInstall = { ok: true, changed: boolean } | { ok: false, error: string }

export async function installEmbedModel(opts: { fetch?: (url: string, init?: RequestInit) => Promise<Response>, pins?: readonly EmbedFile[] } = {}): Promise<EmbedModelInstall> {
  const pins = opts.pins ?? EMBED_MODEL.files
  if (readEmbedModel(pins).status === 'ok') return { ok: true, changed: false }
  const got: Array<[string, Uint8Array]> = []
  for (const f of pins) {
    const url = `https://huggingface.co/${EMBED_MODEL.repo}/resolve/${EMBED_MODEL.commit}/${f.name}`
    try {
      const res = await (opts.fetch ?? fetch)(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), headers: { 'user-agent': 'buracle-toolchain' }, redirect: 'follow' })
      if (!res.ok) return { ok: false, error: `download of ${url} failed: HTTP ${res.status}` }
      const len = Number(res.headers.get('content-length') ?? '0')
      if (len > f.bytes) return { ok: false, error: `${url} is ${len} bytes, the pinned file has ${f.bytes}` }
      const bytes = new Uint8Array(await res.arrayBuffer())
      const hash = sha256(bytes)
      if (hash !== f.sha256) return { ok: false, error: `${f.name}: sha256 ${hash} does not match the pinned ${f.sha256}` }
      got.push([f.name, bytes])
    } catch (e) {
      return { ok: false, error: `download of ${url} failed: ${(e as Error).message}` }
    }
  }
  const dir = embedModelDir()
  const staging = `${dir}.staging-${process.pid}`
  try {
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging, { recursive: true })
    for (const [name, bytes] of got) writeFileSync(join(staging, name), bytes, { mode: 0o644 })
    rmSync(dir, { recursive: true, force: true })
    renameSync(staging, dir)
    // Another pin's model, and what a stopped install left.
    for (const n of readdirSync(modelsDir())) if (join(modelsDir(), n) !== dir) rmSync(join(modelsDir(), n), { recursive: true, force: true })
  } catch (e) {
    try { rmSync(staging, { recursive: true, force: true }) } catch {  }
    return { ok: false, error: `cannot write ${dir}: ${(e as Error).message}` }
  }
  return { ok: true, changed: true }
}

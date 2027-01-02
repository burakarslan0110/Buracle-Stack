import { sha256 } from '../../src/engine/fsx'
import type { EmbedFile } from '../../src/engine/toolchain/embed-model'

/** A tokenizer.json with these word pieces, each one's id its place in the list. */
export function tokenizerJson(pieces: readonly string[], normalizer: Record<string, unknown> = {}): string {
  return JSON.stringify({ normalizer: { type: 'BertNormalizer', lowercase: true, ...normalizer }, model: { type: 'WordPiece', unk_token: '[UNK]', continuing_subword_prefix: '##', max_input_chars_per_word: 100, vocab: Object.fromEntries(pieces.map((p, n) => [p, n])) } })
}

export function safetensors(rows: readonly (readonly number[])[], over: Record<string, unknown> = {}): Uint8Array {
  const data = new Uint8Array(new Float32Array(rows.flat()).buffer)
  // Padded to an odd length, so that the numbers start off any boundary.
  let header = JSON.stringify({ embeddings: { dtype: 'F32', shape: [rows.length, rows[0]?.length ?? 0], data_offsets: [0, data.byteLength], ...over } })
  if (header.length % 2 === 0) header += ' '
  const head = new TextEncoder().encode(header)
  const out = new Uint8Array(8 + head.length + data.length)
  new DataView(out.buffer).setBigUint64(0, BigInt(head.length), true)
  out.set(head, 8)
  out.set(data, 8 + head.length)
  return out
}

/** A tiny model as its two files with their pins. */
export function tinyModel(pieces: Readonly<Record<string, readonly number[]>>): { files: Record<string, Uint8Array>, pins: EmbedFile[] } {
  const files = { 'tokenizer.json': new TextEncoder().encode(tokenizerJson(Object.keys(pieces))), 'model.safetensors': safetensors(Object.values(pieces)) }
  return { files, pins: Object.entries(files).map(([name, b]) => ({ name, sha256: sha256(b), bytes: b.byteLength })) }
}

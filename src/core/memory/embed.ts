/**
 * A static embedding model: one vector for each word piece, and a text is the mean of its pieces. There is no network to
 * run, so a text costs microseconds. The reader takes the files as they are published: `tokenizer.json` with a BERT
 * WordPiece vocabulary, and a safetensors file with one float32 matrix named `embeddings`.
 */
export interface EmbedModel { vocab: WordPieceVocab, rows: number, dim: number, data: Float32Array }

export interface WordPieceVocab {
  ids: ReadonlyMap<string, number>
  unkId: number
  prefix: string
  maxChars: number
  lowercase: boolean
  stripAccents: boolean
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function parseWordPieceTokenizer(json: unknown): WordPieceVocab {
  if (!isRecord(json) || !isRecord(json['model'])) throw new Error('tokenizer.json: no model')
  const model = json['model']
  if (model['type'] !== 'WordPiece') throw new Error(`tokenizer.json: the model is ${String(model['type'])}, not WordPiece`)
  const vocab = model['vocab']
  if (!isRecord(vocab)) throw new Error('tokenizer.json: no vocab')
  const ids = new Map<string, number>()
  for (const [piece, id] of Object.entries(vocab)) if (typeof id === 'number' && Number.isInteger(id) && id >= 0) ids.set(piece, id)
  if (ids.size === 0) throw new Error('tokenizer.json: the vocab is empty')
  const unk = typeof model['unk_token'] === 'string' ? model['unk_token'] : '[UNK]'
  const unkId = ids.get(unk)
  if (unkId === undefined) throw new Error(`tokenizer.json: the unknown piece ${unk} is not in the vocab`)
  const normalizer = isRecord(json['normalizer']) ? json['normalizer'] : {}
  if (normalizer['type'] !== undefined && normalizer['type'] !== 'BertNormalizer') throw new Error(`tokenizer.json: the normalizer is ${String(normalizer['type'])}, not BertNormalizer`)
  const lowercase = normalizer['lowercase'] !== false
  const stripAccents = typeof normalizer['strip_accents'] === 'boolean' ? normalizer['strip_accents'] : lowercase
  return {
    ids, unkId,
    prefix: typeof model['continuing_subword_prefix'] === 'string' ? model['continuing_subword_prefix'] : '##',
    maxChars: typeof model['max_input_chars_per_word'] === 'number' ? model['max_input_chars_per_word'] : 100,
    lowercase, stripAccents,
  }
}

function isCjk(cp: number): boolean {
  return (cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0x3400 && cp <= 0x4DBF) || (cp >= 0x20000 && cp <= 0x2A6DF) || (cp >= 0x2A700 && cp <= 0x2B73F)
    || (cp >= 0x2B740 && cp <= 0x2B81F) || (cp >= 0x2B820 && cp <= 0x2CEAF) || (cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0x2F800 && cp <= 0x2FA1F)
}

const CONTROL_RE = /^[\p{Cc}\p{Cf}]$/u
const WHITESPACE_RE = /^[\s\p{Zs}]$/u
const MARK_RE = /\p{Mn}/gu

function isPunct(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0
  if ((cp >= 33 && cp <= 47) || (cp >= 58 && cp <= 64) || (cp >= 91 && cp <= 96) || (cp >= 123 && cp <= 126)) return true
  return cp > 127 && /^\p{P}$/u.test(ch)
}

export function bertNormalize(text: string, rules: { lowercase: boolean, stripAccents: boolean }): string {
  let out = ''
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp === 0 || cp === 0xFFFD) continue
    if (ch === '\t' || ch === '\n' || ch === '\r' || WHITESPACE_RE.test(ch)) { out += ' '; continue }
    if (CONTROL_RE.test(ch)) continue
    out += isCjk(cp) ? ` ${ch} ` : ch
  }
  if (rules.stripAccents) out = out.normalize('NFD').replace(MARK_RE, '')
  if (rules.lowercase) out = out.toLowerCase()
  return out
}

export function bertPreTokenize(text: string): string[] {
  const words: string[] = []
  let cur = ''
  const flush = (): void => { if (cur !== '') { words.push(cur); cur = '' } }
  for (const ch of text) {
    if (ch === ' ' || WHITESPACE_RE.test(ch)) { flush(); continue }
    if (isPunct(ch)) { flush(); words.push(ch); continue }
    cur += ch
  }
  flush()
  return words
}

export function wordPieceIds(words: readonly string[], v: WordPieceVocab): number[] {
  const out: number[] = []
  for (const word of words) {
    const chars = Array.from(word)
    if (chars.length > v.maxChars) { out.push(v.unkId); continue }
    const pieces: number[] = []
    let start = 0
    let bad = false
    while (start < chars.length) {
      let end = chars.length
      let found: number | undefined
      while (start < end) {
        const piece = (start > 0 ? v.prefix : '') + chars.slice(start, end).join('')
        const id = v.ids.get(piece)
        if (id !== undefined) { found = id; break }
        end--
      }
      if (found === undefined) { bad = true; break }
      pieces.push(found)
      start = end
    }
    if (bad) out.push(v.unkId)
    else out.push(...pieces)
  }
  return out
}

export function tokenIds(text: string, v: WordPieceVocab): number[] {
  return wordPieceIds(bertPreTokenize(bertNormalize(text, v)), v)
}

/** The matrix of a safetensors file: 8 bytes with the length of the JSON header, the header, the numbers. */
export function parseEmbeddings(bytes: Uint8Array): { rows: number, dim: number, data: Float32Array } {
  if (bytes.byteLength < 8) throw new Error('model.safetensors: too short')
  const headerBytes = Number(new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true))
  if (headerBytes > bytes.byteLength - 8) throw new Error('model.safetensors: the header is cut off')
  const header: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerBytes)))
  const t = isRecord(header) ? header['embeddings'] : undefined
  if (!isRecord(t) || t['dtype'] !== 'F32' || !Array.isArray(t['shape']) || !Array.isArray(t['data_offsets'])) throw new Error('model.safetensors: no float32 matrix named embeddings')
  const [rows, dim] = t['shape'] as number[]
  const [from, to] = t['data_offsets'] as number[]
  if (!Number.isInteger(rows) || !Number.isInteger(dim) || !Number.isInteger(from) || !Number.isInteger(to)
    || (to as number) - (from as number) !== (rows as number) * (dim as number) * 4 || 8 + headerBytes + (to as number) > bytes.byteLength) throw new Error('model.safetensors: the matrix does not fit its shape')
  // A copy, because a Float32Array has to start on a multiple of four bytes.
  return { rows: rows as number, dim: dim as number, data: new Float32Array(bytes.slice(8 + headerBytes + (from as number), 8 + headerBytes + (to as number)).buffer) }
}

/** The unit vector of a text; all zeros when it has no piece. */
export function embedText(m: EmbedModel, text: string): Float32Array {
  const out = new Float32Array(m.dim)
  for (const id of tokenIds(text, m.vocab)) {
    if (id >= m.rows) continue
    for (let j = 0, at = id * m.dim; j < m.dim; j++, at++) out[j] = (out[j] as number) + (m.data[at] as number)
  }
  const norm = Math.sqrt(dot(out, out))
  if (norm > 0) for (let j = 0; j < m.dim; j++) out[j] = (out[j] as number) / norm
  return out
}

/** The cosine of two unit vectors. */
export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0
  for (let j = 0; j < a.length; j++) s += (a[j] as number) * (b[j] as number)
  return s
}

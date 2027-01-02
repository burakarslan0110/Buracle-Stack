import { embedText, parseEmbeddings, parseWordPieceTokenizer, type EmbedModel } from '../core/memory/embed'
import { log } from '../engine/log'
import { readEmbedModel, type EmbedFile } from '../engine/toolchain/embed-model'

/**
 * The small model that finds memories alike in meaning, or undefined when it is not installed or does not load: a dream
 * goes by the words alone then. It is read by the one process that dreams, for that dream; no vector is stored.
 */
export function loadEmbedder(pins?: readonly EmbedFile[]): ((text: string) => Float32Array) | undefined {
  const got = readEmbedModel(pins)
  if (got.status === 'missing') return undefined
  try {
    if (got.status !== 'ok') throw new Error(got.detail)
    const vocab = parseWordPieceTokenizer(JSON.parse(new TextDecoder().decode(got.files['tokenizer.json'])))
    const model: EmbedModel = { vocab, ...parseEmbeddings(got.files['model.safetensors'] as Uint8Array) }
    return text => embedText(model, text)
  } catch (e) {
    log('warn', 'memory: the similarity model was not loaded', { error: e })
    return undefined
  }
}

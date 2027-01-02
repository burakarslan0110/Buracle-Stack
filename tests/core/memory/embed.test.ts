import { describe, expect, test } from 'bun:test'
import { bertNormalize, bertPreTokenize, dot, embedText, parseEmbeddings, parseWordPieceTokenizer, tokenIds, wordPieceIds } from '../../../src/core/memory/embed'
import { safetensors, tokenizerJson } from '../../helpers/embed-model'

const PIECES = ['[PAD]', '[UNK]', 'hello', 'world', '##s', 'merhaba', 'dunya', ',', '!', 'ab', '##cd', 'i', '##stanbul', '你', '好'] as const
const vocab = parseWordPieceTokenizer(JSON.parse(tokenizerJson(PIECES)))
const id = (p: typeof PIECES[number]): number => PIECES.indexOf(p)

describe('the tokenizer', () => {
  test('a BERT WordPiece vocabulary is read; any other shape is refused', () => {
    expect(vocab).toMatchObject({ unkId: 1, prefix: '##', maxChars: 100, lowercase: true, stripAccents: true })
    expect(() => parseWordPieceTokenizer({ model: { type: 'Unigram', vocab: [] } })).toThrow('not WordPiece')
    expect(() => parseWordPieceTokenizer({ model: { type: 'WordPiece', vocab: { a: 0 } } })).toThrow('[UNK]')
    expect(() => parseWordPieceTokenizer(JSON.parse(tokenizerJson(PIECES, { type: 'Sequence' })))).toThrow('not BertNormalizer')
    expect(() => parseWordPieceTokenizer('x')).toThrow('no model')
  })

  test('text is normalized and cut into words as the model expects it', () => {
    const rules = { lowercase: true, stripAccents: true }
    expect(bertNormalize('Héllo  WORLD\tİstanbul\u0000', rules)).toBe('hello  world istanbul')
    expect(bertNormalize('你好', rules)).toBe(' 你  好 ')
    expect(bertNormalize('Héllo', { lowercase: false, stripAccents: false })).toBe('Héllo')
    expect(bertPreTokenize('hello, world!  foo-bar (x)')).toEqual(['hello', ',', 'world', '!', 'foo', '-', 'bar', '(', 'x', ')'])
  })

  test('a word is its longest known pieces; an unknown or an overlong word is one unknown piece', () => {
    expect(wordPieceIds(['worlds', 'abcd', 'zzz', 'a'.repeat(101)], vocab)).toEqual([id('world'), id('##s'), id('ab'), id('##cd'), 1, 1])
    expect(tokenIds('Hello, Worlds! Merhaba DÜNYA İstanbul 你好', vocab)).toEqual([id('hello'), id(','), id('world'), id('##s'), id('!'), id('merhaba'), id('dunya'), id('i'), id('##stanbul'), id('你'), id('好')])
  })
})

describe('the vectors', () => {
  test('the matrix of a safetensors file is read wherever it starts; a file that lies about it is refused', () => {
    expect(parseEmbeddings(safetensors([[1, 2], [3, 4], [5, 6]]))).toEqual({ rows: 3, dim: 2, data: new Float32Array([1, 2, 3, 4, 5, 6]) })
    expect(() => parseEmbeddings(safetensors([[1, 2]], { dtype: 'F16' }))).toThrow('no float32 matrix')
    expect(() => parseEmbeddings(safetensors([[1, 2]], { shape: [9, 2] }))).toThrow('does not fit')
    expect(() => parseEmbeddings(safetensors([[1, 2]]).slice(0, -4))).toThrow('does not fit')
    expect(() => parseEmbeddings(safetensors([[1, 2]]).slice(0, 12))).toThrow('cut off')
    expect(() => parseEmbeddings(new Uint8Array(3))).toThrow('too short')
  })

  test('a text is the unit mean of its pieces, whatever their order; no piece gives no direction', () => {
    const m = { vocab, ...parseEmbeddings(safetensors(PIECES.map((_, n) => (n === id('hello') ? [3, 0] : n === id('world') ? [0, 4] : [0, 0])))) }
    expect([...embedText(m, 'hello world')].map(x => Math.round(x * 10) / 10)).toEqual([0.6, 0.8])
    expect(dot(embedText(m, 'hello world'), embedText(m, 'World HELLO'))).toBeCloseTo(1, 5)
    expect(dot(embedText(m, 'hello'), embedText(m, 'world'))).toBe(0)
    expect([...embedText(m, '')]).toEqual([0, 0])
  })
})

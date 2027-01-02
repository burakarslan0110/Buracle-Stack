import { memTitleSimilarity, memTitleWords, memWordLeftovers } from './query'
import { memStem } from './stem'

/**
 * Tells what makes two memories different claims although their wording is close: a number, a name, a negation, a limit
 * or an opposite. Word similarity cannot see it ("after 30 seconds" and "after 10 seconds" share almost every word), so
 * nothing may fold, drop or merge a memory on similarity alone. The check only ever separates: an undefined answer means
 * "no difference found here", not "the same".
 */
export interface Claim { title: string, summary?: string }

export interface ClaimOptions {
  /** The second text may add a detail to the first: a number that only one of them has is no difference. */
  adds?: boolean
  /** Someone reads both texts and decides, so a plain word that one has in place of the other's is left to them. */
  attended?: boolean
  /** A model reads both texts and is asked about each pair: it judges plain words, a name on one side only still separates. */
  judged?: boolean
}

const NEGATIONS = new Set([
  'not', 'no', 'never', 'without', 'cannot', 'nothing', 'none', 'neither', 'nor', 'forbidden', 'prohibited', 'avoid', 'forbid', 'forbids',
  'değil', 'asla', 'hiç', 'yok', 'yasak', 'olmadan',
])
const NEGATED_VERB = /(?:n['’]t|m[ae]z|m[ıiuü]yor|m[ae]mal[ıi]|m[ae]d[ıi]|m[ae]yacak|m[ae]yecek)$/u

const COMPARISONS = new Set(['over', 'than', 'instead'])

const LIMITS = new Set(['only', 'unless', 'except', 'solely', 'exclusively', 'yalnızca', 'sadece', 'hariç'])

/** Words that say "from then on" one like the other (stems, as the word lists have them). */
const FROM_THEN_ON = new Set(['after', 'once', 'when', 'pass'])

/** Words that exclude each other: one text has a word of one side, the other text a word of another side. */
const OPPOSITES: ReadonlyArray<readonly string[]> = [
  ['before', 'after'], ['enable enables enabled', 'disable disables disabled'], ['include includes included', 'exclude excludes excluded'],
  ['allow allows allowed', 'deny denies denied block blocks blocked'], ['true', 'false'], ['on', 'off'], ['public', 'private'], ['dark', 'light'],
  ['always', 'never'], ['sync synchronous', 'async asynchronous'], ['min minimum least', 'max maximum most'], ['first', 'last'],
  ['read reads', 'write writes'], ['local locally', 'remote remotely'], ['client', 'server'], ['production', 'staging', 'development'],
  ['more greater above over', 'less fewer below under'], ['old older', 'new newer'], ['accept accepts accepted', 'reject rejects rejected'], ['add adds', 'remove removes'],
  ['önce', 'sonra'], ['açık', 'kapalı'],
  ['second seconds', 'minute minutes', 'hour hours hourly', 'day days daily', 'night nightly', 'week weeks weekly', 'month months monthly', 'year years yearly'],
  ['ms millisecond milliseconds', 'second seconds', 'minute minutes', 'hour hours'], ['saniye', 'dakika', 'saat', 'gün', 'hafta', 'ay', 'yıl'],
]

const words = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}'’_]+/u).filter(w => w !== '')

/** The numbers of a text in reading order, with their sign; a range or a date is one. The ones inside a name (`argon2`, `v1/users`) belong to the name. */
function numbers(text: string): string[] {
  return [...text.matchAll(/(?<![\p{L}\p{N}_./-])[-−]?\d+(?:[.,:]\d+)*(?:[-–]\d+(?:[.,:]\d+)*)*(?![\p{L}\p{N}_/])/gu)].map(m => m[0].replace(/,/g, '.').replace(/[−–]/g, '-'))
}

/** What both texts count ("seconds", "times") with no amount in common. */
function otherAmount(a: string, b: string): string | undefined {
  const amounts = (text: string): Map<string, Set<string>> => {
    const out = new Map<string, Set<string>>()
    for (const m of text.matchAll(/(?<![\p{L}\p{N}_./-])([-−]?\d+(?:[.,]\d+)*)\s+(\p{L}{3,})/gu)) {
      if (memTitleWords(m[2] as string).size === 0) continue
      const of = memStem((m[2] as string).toLowerCase())
      out.set(of, (out.get(of) ?? new Set()).add((m[1] as string).replace(/,/g, '.').replace('−', '-')))
    }
    return out
  }
  const other = amounts(b)
  for (const [of, mine] of amounts(a)) {
    const theirs = other.get(of)
    if (theirs !== undefined && ![...mine].some(n => theirs.has(n))) return `${[...mine][0]} / ${[...theirs][0]}`
  }
  return undefined
}

const OPERATOR_NAMES: Readonly<Record<string, string>> = { '≤': '<=', '≥': '>=', '≠': '!=' }

/** The comparisons of a text in reading order. Arrows and `<placeholders>` are none. */
function operators(text: string): string[] {
  return [...text.replace(/<\/?\p{L}[^<>]*>/gu, ' ').matchAll(/(?<![-=<>])(?:[<>!=]=|[<>≤≥≠])(?![<>=])/gu)].map(m => OPERATOR_NAMES[m[0]] ?? m[0])
}

interface Name { text: string, first: boolean, shaped: boolean, code: boolean }

/** Names and identifiers: code in backticks, paths, settings, versions, camelCase, acronyms and capitalized words. */
function names(text: string): Name[] {
  const out: Name[] = []
  const tokens = text.match(/`[^`]+`|[^\s`]+/g) ?? []
  let first = true
  for (const raw of tokens) {
    const code = raw.startsWith('`')
    const t = raw.replace(/^[`"'“”‘’([{<]+|[`"'“”‘’)\]}>.,;:!?]+$/g, '').replace(/['’]\p{L}{1,5}$/u, '')
    if (t === '') continue
    const shaped = code || /[\p{L}\p{N}][_/.=@:][\p{L}\p{N}]/u.test(t) || /\p{Ll}\p{Lu}/u.test(t) || /^\p{Lu}[\p{Lu}\p{N}]+$/u.test(t) || /\p{L}-?\p{N}|\p{N}\p{L}/u.test(t)
    if (shaped) out.push({ text: t, first: false, shaped: true, code })
    else if (/^\p{Lu}\p{Ll}/u.test(t)) out.push({ text: t, first, shaped: false, code: false })
    first = /[.!?:]$/.test(raw)
  }
  return out
}

/** The names the other text does not say, as a whole word and in any letter case. */
function missing(own: readonly Name[], other: string): string[] {
  const low = other.toLowerCase()
  const inWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}_]/u.test(c)
  const says = (name: string): boolean => {
    for (let at = low.indexOf(name); at >= 0; at = low.indexOf(name, at + 1)) if (!inWord(low[at - 1]) && !inWord(low[at + name.length])) return true
    return false
  }
  return own.map(n => n.text).filter(n => !says(n.toLowerCase()))
}

/** Two identifiers that only the letter case tells apart (`Foo`, `foo`). Outside code the first letter may just start a sentence. */
function otherCase(a: readonly Name[], b: readonly Name[]): [string, string] | undefined {
  for (const x of a) {
    if (!x.shaped) continue
    const alike = b.filter(y => y.shaped && y.text.toLowerCase() === x.text.toLowerCase())
    if (alike.length === 0 || alike.some(y => y.text === x.text || (!(x.code && y.code) && y.text.slice(1) === x.text.slice(1)))) continue
    return [x.text, (alike[0] as Name).text]
  }
  return undefined
}

function negated(text: string): boolean {
  return words(text).some(w => NEGATIONS.has(w) || NEGATED_VERB.test(w))
}

/** What a text turns down: the first word with a meaning after each negation or comparison ("not npm", "over node"). */
function refusedWords(text: string): string[] {
  const list = words(text)
  return list.flatMap((w, i) => {
    if (!NEGATIONS.has(w) && !NEGATED_VERB.test(w) && !COMPARISONS.has(w)) return []
    const next = list.slice(i + 1).map(x => [...memTitleWords(x)][0]).find(x => x !== undefined)
    return next !== undefined ? [next] : []
  })
}

function limited(text: string): boolean {
  return words(text).some(w => LIMITS.has(w))
}

function opposite(a: string, b: string): string | undefined {
  const wa = new Set(words(a))
  const wb = new Set(words(b))
  const has = (set: ReadonlySet<string>, side: string): boolean => side.split(' ').some(w => set.has(w))
  for (const group of OPPOSITES) {
    const sa = group.filter(s => has(wa, s))
    const sb = group.filter(s => has(wb, s))
    if (sa.length > 0 && sb.length > 0 && !sa.some(s => sb.includes(s))) return `${sa[0]?.split(' ')[0]} / ${sb[0]?.split(' ')[0]}`
  }
  return undefined
}

const FEW_WORDS = 4
const VALUE_WORDS = 2

/** From this similarity on (of the titles, or of the summaries), two texts are built alike: what differs was replaced, not rephrased. */
const SAME_SENTENCE = 0.5

function textDifference(a: string, b: string, close: boolean, o: ClaimOptions): string | undefined {
  const na = numbers(a)
  const nb = numbers(b)
  // A number that one text has beyond those of the other is a detail; one in place of another, or in another order, is not.
  const holdsMore = (more: readonly string[], than: readonly string[]): boolean => {
    let at = 0
    for (const n of more) if (n === than[at]) at++
    return more.length > than.length && at === than.length
  }
  const detail = o.adds === true && (holdsMore(na, nb) || holdsMore(nb, na))
  if (!detail && na.join(' ') !== nb.join(' ')) return `number: ${na.join(' ') || 'none'} / ${nb.join(' ') || 'none'}`
  const unit = otherAmount(a, b)
  if (unit !== undefined) return `number: ${unit}`
  const oa = operators(a)
  const ob = operators(b)
  if (((oa.length > 0 && ob.length > 0) || o.adds !== true) && oa.join(' ') !== ob.join(' ')) return `operator: ${oa.join(' ') || 'none'} / ${ob.join(' ') || 'none'}`
  const cased = otherCase(names(a), names(b))
  if (cased !== undefined) return `name: ${cased[0]} / ${cased[1]}`
  // At the start of a sentence every word has a capital, so it counts as a name only where the sentences are built alike.
  const named = (t: string): Name[] => names(t).filter(n => !n.first || (close && memTitleWords(n.text).size > 0))
  const ma = missing(named(a), b)
  const mb = missing(named(b), a)
  if (ma.length > 0 && mb.length > 0) return `name: ${ma[0]} / ${mb[0]}`
  if (negated(a) !== negated(b)) return 'negation'
  const ga = refusedWords(a)
  const gb = refusedWords(b)
  if (close && ga.length > 0 && gb.length > 0 && !ga.some(w => gb.includes(w))) return `refused: ${ga[0]} / ${gb[0]}`
  if (limited(a) !== limited(b)) return 'condition'
  const opp = opposite(a, b)
  if (opp !== undefined) return `opposite: ${opp}`
  // Two sentences built alike that swap one word are more often two facts than one. Kept apart, nothing is lost.
  if (close && o.attended !== true) {
    const extra = o.adds === true ? undefined : [...missing(named(a).filter(n => n.shaped), b), ...missing(named(b).filter(n => n.shaped), a)][0]
    if (extra !== undefined) return `name: ${extra} on one side only`
    if (o.judged === true) return undefined
    const left = memWordLeftovers(a, b)
    if (left.a.length > 0 && left.b.length > 0 && ![...left.a, ...left.b].every(w => FROM_THEN_ON.has(w))) return `wording: ${left.a[0]} / ${left.b[0]}`
  }
  return undefined
}

/** What makes `b` another claim than `a`, or undefined when no difference shows. */
export function claimDifference(a: Claim, b: Claim, o: ClaimOptions = {}): string | undefined {
  const summaries = a.summary !== undefined && b.summary !== undefined ? memTitleSimilarity(a.summary, b.summary) : 0
  const close = Math.max(memTitleSimilarity(a.title, b.title), summaries) >= SAME_SENTENCE
  const t = textDifference(a.title, b.title, close, o)
  if (t !== undefined) return t
  if ((a.summary ?? '') === '' || (b.summary ?? '') === '') return undefined
  // Equal titles may stand over opposite summaries. One summary may have a detail more; what it says instead of the other counts.
  const detail = { adds: true, attended: true }
  // In a summary of a few words the name is the claim, also at its start, and one of a word or two is a value.
  const size = Math.max(memTitleWords(a.summary as string).size, memTitleWords(b.summary as string).size)
  const few = size <= FEW_WORDS
  const s = few || summaries >= SAME_SENTENCE ? textDifference(a.summary as string, b.summary as string, true, detail) : undefined
  if (s !== undefined) return s
  // A value of one letter ("C", "R") has no word to compare.
  const plain = (t: string): string => words(t).join(' ')
  if (size === 0 && plain(a.summary as string) !== plain(b.summary as string)) return `wording: ${a.summary} / ${b.summary}`
  if (size <= VALUE_WORDS) {
    const left = memWordLeftovers(a.summary as string, b.summary as string)
    if (left.a.length > 0 && left.b.length > 0) return `wording: ${left.a[0]} / ${left.b[0]}`
  }
  const all = textDifference(`${a.title}.\n${a.summary}`, `${b.title}.\n${b.summary}`, false, detail)
  // New evidence for a memory has names and a "not" of its own; a number in place of another is another claim.
  return o.adds === true && !few && all !== undefined && !/^(?:number|operator):/.test(all) ? undefined : all
}

export const MEMORY_INJECT = { maxLines: 150, maxBytes: 12288 } as const

export interface Headroom {
  max5hPct: number
  max7dPct: number
}

export const HEADROOM: Headroom = { max5hPct: 75, max7dPct: 85 }

export interface DistillBudget {
  /** A candidate the model is at least this sure of (0..1) is filed as a memory of its kind; a less sure one waits as a capture. */
  promoteAt: number
  maxCandidates: number
  maxInputTokens: number
  maxOutputTokens: number
}

export const DISTILL_BUDGET: DistillBudget = { promoteAt: 0.6, maxCandidates: 3, maxInputTokens: 8000, maxOutputTokens: 1000 }

export interface CaptureBudget {
  /** How many other stale spools one session end takes care of besides its own. */
  pendingPerRun: number
  /** A spool this old, with no live session behind it, is pending. */
  pendingAfterMs: number
  /** After this many failed model calls the spool is kept for a human (`buracle mem capture`), not retried by session ends. */
  maxTries: number
}

export const CAPTURE_BUDGET: CaptureBudget = { pendingPerRun: 3, pendingAfterMs: 3 * 3600_000, maxTries: 3 }

export interface BackupBudget {
  keep: number
}

export const BACKUP_BUDGET: BackupBudget = { keep: 10 }

export interface DreamBudget {
  /** The longest question to the model, in characters. */
  inputChars: number
  maxOutputTokens: number
  /** Observations one run writes at most. */
  observations: number
  /** Memories in one set the model is asked about. */
  setMax: number
  bodyChars: number
  /** The shortest quote that counts. */
  quoteMin: number
  /** How many of its closest memories each one is paired with. */
  neighbours: number
  /** The least word overlap (0..1) worth asking about. */
  minScore: number
  /** A word in more memories than this finds no candidates. */
  commonWord: number
  /** A word match at least this close keeps its place before one in meaning. */
  closeWords: number
  /** The newest memories of a brain that the similarity model compares. */
  embedItems: number
  /** A run ends after this, the model call and its writes included. */
  totalMs: number
  /** The part of it that is kept for the writes, after the model answered. */
  writeMs: number
  /** By themselves: one run in this time on the machine, and one in the other for each brain. */
  machineEveryMs: number
  brainEveryMs: number
}

export const DREAM_BUDGET: DreamBudget = {
  inputChars: 12_000, maxOutputTokens: 1500, observations: 5, setMax: 6, bodyChars: 400, quoteMin: 8, neighbours: 5, minScore: 0.1, commonWord: 400, closeWords: 0.3, embedItems: 3000, totalMs: 120_000, writeMs: 15_000,
  machineEveryMs: 3600_000, brainEveryMs: 86_400_000,
}

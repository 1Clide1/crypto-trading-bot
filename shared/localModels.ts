import type { TrialScore } from './types.ts'

export interface FoundModel {
  repo: string
  file: string
  bytes: number
  downloads: number
  page: string
  license: string | null
}
export interface ModelDownload {
  name: string
  state: 'running' | 'done' | 'failed' | 'cancelled'
  receivedBytes: number
  totalBytes: number
  error: string | null
}

/** testing: too little is known. useful and refused rest on enough answers. */
export type LocalVerdict = 'testing' | 'useful' | 'refused'
export interface LocalModel {
  id: string
  bytes: number
  /** Larger ones share the memory of the computer and are too slow for the desk. */
  fitsCard: boolean
  /** How many agents it can be at once. With one, that one does everything. */
  seats: number
  verdict: LocalVerdict
  why: string
}
export interface LocalState {
  /** Why local models cannot be used now, or null. */
  problem: string | null
  models: LocalModel[]
  loaded: string | null
  loading: string | null
  download: ModelDownload | null
}
export const NO_LOCAL: LocalState = {
  ...{ problem: null, models: [], loaded: null, loading: null, download: null },
}

/** How many answers a judgement about a model needs. */
export const LOCAL_ASKED = 20
export const LOCAL_GRADED = 50
const MOST_FAILED = 0.2
/** As long as the second opinion may take. */
const SLOWEST_MS = 11_000
/** Always saying 50% scores this. */
const GUESSING = 0.25
/** How much worse than the best cloud model it may be, on the same questions. */
const MARGIN = 0.02

/**
 * Whether a model on this computer is good enough for the desk. A refused one cannot be chosen any
 * more. It is only refused on enough answers, and never for being cheap or small.
 */
export function judgeLocal(score: TrialScore | undefined): Pick<LocalModel, 'verdict' | 'why'> {
  const { asked, failed, slowMs, graded, error, rivalError } = score ?? NOTHING
  if (asked < LOCAL_ASKED)
    return { verdict: 'testing', why: `${asked} of ${LOCAL_ASKED} questions asked` }
  const failedPct = Math.round((failed / asked) * 100)
  if (failed / asked > MOST_FAILED)
    return { verdict: 'refused', why: `${failedPct}% of its answers failed` }
  if (slowMs !== null && slowMs > SLOWEST_MS)
    return { verdict: 'refused', why: `too slow: ${(slowMs / 1000).toFixed(0)} seconds` }
  if (graded < LOCAL_GRADED || error === null)
    return { verdict: 'testing', why: `${graded} of ${LOCAL_GRADED} answers graded` }
  const isGuessing = error >= GUESSING
  const isWorse = rivalError !== null && error > rivalError + MARGIN
  if (isGuessing && isWorse)
    return { verdict: 'refused', why: 'no better than guessing, and worse than the cloud model' }
  return {
    verdict: 'useful',
    why: isGuessing
      ? 'as good as the cloud model so far, but neither beats guessing'
      : `reliable, error ${error.toFixed(3)}`,
  }
}
const NOTHING: TrialScore = {
  ...{ model: '', asked: 0, failed: 0, usualMs: null, slowMs: null, costUsd: null },
  ...{ graded: 0, error: null, rivalError: null },
}

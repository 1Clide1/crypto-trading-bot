import { JOBS } from './exams.ts'
import type { ExamMark } from './exams.ts'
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
  canRun: boolean
  /** What it reached in the jobs of an agent. Missing: it was not examined yet. */
  exam?: ExamMark
  /** How many agents it can be at once. With one, that one does everything. */
  seats: number
  verdict: LocalVerdict
  why: string
  /** The drive it is on, such as D:. */
  drive: string
  /** In the folder of this app. Otherwise other programs may use it as well. */
  isOwn: boolean
}
/** What running the loaded model takes from this computer. null: not known yet. */
export interface LocalCost {
  /** The most one question may have, in tokens, and what the last and the longest one had. */
  contextTokens: number
  lastTokens: number | null
  mostTokens: number | null
  /** How much of the last question was still known from the one before, and not read again. */
  knownPct: number | null
  tokensPerSecond: number | null
  questions: number
  /** Questions that were too long and had to be shortened. */
  compressed: number
  /** How often the model wrote down what matters and began with an empty context. */
  resets: number
  cardBytes: number | null
  cardTotalBytes: number
  ramBytes: number | null
  ramFreeBytes: number
  ramTotalBytes: number
  cpuPct: number | null
}
export interface LocalState {
  /** Why local models cannot be used now, or null. */
  problem: string | null
  models: LocalModel[]
  loaded: string | null
  loading: string | null
  cost: LocalCost | null
  /** The best model for this computer so far, and why. */
  best: { id: string; why: string } | null
  download: ModelDownload | null
}
export const NO_LOCAL: LocalState = {
  ...{ problem: null, models: [], loaded: null, loading: null, download: null },
  ...{ cost: null, best: null },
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
  const { asked, failed, slowMs, graded, error, shared, sharedError, rivalError } = score ?? NOTHING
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
  // Only questions both answered say who is better. Others may simply have been harder.
  const isWorse = sharedError !== null && rivalError !== null && sharedError > rivalError + MARGIN
  if (isGuessing && shared < LOCAL_GRADED)
    return {
      verdict: 'testing',
      why: `no better than guessing so far, compared with the cloud on ${shared} of ${LOCAL_GRADED} questions`,
    }
  if (isGuessing && isWorse)
    return { verdict: 'refused', why: 'no better than guessing, and worse than the cloud model' }
  return {
    verdict: 'useful',
    why: isGuessing
      ? 'as good as the cloud model so far, but neither beats guessing'
      : `reliable, error ${error.toFixed(3)}`,
  }
}
/**
 * Which model to choose: the one with the fewest mistakes, and the quicker of two that are about
 * equal. Until enough is known, the one that can be the most agents on this computer.
 */
export function bestLocal(
  models: LocalModel[],
  scores: TrialScore[],
): { id: string; why: string } | null {
  const usable = models.filter(({ canRun, verdict }) => canRun && verdict !== 'refused')
  const scored = usable.flatMap(({ id }) => {
    const score = scores.find(({ model }) => model === id)
    return score?.error != null && score.graded >= LOCAL_ASKED ? [{ id, ...score }] : []
  })
  // Two models had partly different questions, so each is measured against the cloud on what both
  // answered. Without the cloud, only the plain error is left.
  const compared = scored.flatMap((score) =>
    score.shared >= LOCAL_ASKED && score.sharedError !== null && score.rivalError !== null
      ? [{ ...score, mistakes: score.sharedError - score.rivalError }]
      : [],
  )
  const known = compared.length
    ? compared
    : scored.map((score) => ({ ...score, mistakes: score.error ?? Infinity }))
  const fewest = Math.min(...known.map(({ mistakes }) => mistakes))
  const [best] = known
    .filter(({ mistakes }) => mistakes <= fewest + MARGIN)
    .toSorted((left, right) => (left.slowMs ?? Infinity) - (right.slowMs ?? Infinity))
  if (best)
    return {
      id: best.id,
      why: `fewest mistakes on ${best.graded} graded answers${best.slowMs === null ? '' : `, and quick: ${(best.slowMs / 1000).toFixed(1)} s`}`,
    }
  // Until real coins have shown who is right, the exam does: every job passed, then most answers right.
  const [able] = usable
    .flatMap(({ id, exam }) => (exam?.taken === JOBS.length ? [{ id, ...exam }] : []))
    .toSorted(
      (left, right) =>
        left.failed.length - right.failed.length ||
        (Math.abs(left.rightPct - right.rightPct) > EXAM_MARGIN_PCT
          ? right.rightPct - left.rightPct
          : left.usualMs - right.usualMs),
    )
  if (able)
    return {
      id: able.id,
      why: `it passed ${JOBS.length - able.failed.length} of the ${JOBS.length} jobs of an agent, with ${Math.round(able.rightPct)}% of its answers right`,
    }
  // The larger one of two that can be as many agents usually knows more.
  const [start] = usable.toSorted(
    (left, right) => right.seats - left.seats || right.bytes - left.bytes,
  )
  return start
    ? { id: start.id, why: `the best start for this computer: up to ${start.seats} agents at once` }
    : null
}
/** Closer than this, two models are as good, and the quicker one is better. */
const EXAM_MARGIN_PCT = 5
const NOTHING: TrialScore = {
  ...{ model: '', asked: 0, failed: 0, usualMs: null, slowMs: null, costUsd: null },
  ...{ graded: 0, error: null, shared: 0, sharedError: null, rivalError: null },
}

/**
 * The model that works while the user leaves the choice to the app. It changes when the one in use
 * cannot go on, or when another one did better on enough graded answers. Never on a hunch, because
 * every change means loading another model.
 */
export function autoChoice(
  models: LocalModel[],
  scores: TrialScore[],
  chosen: string | null,
): string | null {
  const best = bestLocal(models, scores)?.id ?? null
  const now = models.find(({ id }) => id === chosen)
  if (!now?.canRun || now.verdict === 'refused') return best
  const graded = scores.find(({ model }) => model === best)?.graded ?? 0
  if (graded >= LOCAL_GRADED) return best
  // It cannot do every job, and another one can.
  const isBetter = models.find(({ id }) => id === best)?.exam?.failed.length === 0
  return now.exam?.failed.length && isBetter ? best : chosen
}

/** How strongly a file was made smaller, which is no part of a model's name. */
const SMALLER = /[-_.](?:UD-)?(?:I?Q\d\w*|B?F16|GGUF)$/i
const NOT_IN_NAME = new Set(['instruct', 'it', 'chat', 'gguf'])
/** What the agent is called: "Qwen3.5-4B-Q4_K_M" is "Qwen3.5 4B". */
export function modelName(id: string | null): string {
  if (!id) return 'Local AI'
  const words = id
    .replace(SMALLER, '')
    .replace(/(\d)_(\d)/g, '$1.$2')
    .split(/[-_ ]+/)
    .filter((word) => word && !NOT_IN_NAME.has(word.toLowerCase()))
    .map((word) => word.replace(/^(\d+(?:\.\d+)?)b$/i, '$1B'))
  const name = words.join(' ')
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : 'Local AI'
}

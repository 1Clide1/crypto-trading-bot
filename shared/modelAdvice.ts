/** Two models on exactly the same questions about real coins, whose answer is known by now. */
export interface ModelPair {
  cheaper: string
  dearer: string
  shared: number
  cheaperError: number
  dearerError: number
  /** How long each usually takes, and how often it failed, in percent. Missing: not measured. */
  cheaperMs?: number
  dearerMs?: number
  cheaperFailedPct?: number
  dearerFailedPct?: number
  /** How much the difference between the two varies from one question to the next. */
  spread: number
}
export interface ModelPrice {
  model: string
  /** At list price for one answer. 0: it runs on this computer. */
  costUsd: number
}
export type ModelVerdict = 'worth it' | 'not worth it' | 'too early'
export interface ModelAdvice extends ModelPair {
  verdict: ModelVerdict
  /** How many times the price of the cheaper one. null: the cheaper one costs nothing. */
  timesThePrice: number | null
}

/** With fewer questions in common, the better one may only have been lucky. */
export const ENOUGH_SHARED = 50
/** The difference has to be this many of its own errors, which makes it 95% sure. */
const CLEARLY = 1.64

const luckOf = ({ spread, shared }: ModelPair) => (CLEARLY * spread) / Math.sqrt(shared)
/** A cheaper model may be wrong by this much more and still counts as equal. Guessing scores 0.25. */
const AS_GOOD = 0.01
const isClearlyBetter = (pair: ModelPair) => {
  const better = pair.cheaperError - pair.dearerError
  return better > 0 && better > luckOf(pair)
}

/**
 * Whether each dearer model earns its price. It has to be clearly better on the same questions: as
 * good is not enough, because the cheaper one then does the same for less.
 */
export function adviseModels(pairs: ModelPair[], prices: ModelPrice[]): ModelAdvice[] {
  const priceOf = (model: string) => prices.find((own) => own.model === model)?.costUsd
  return pairs.map((pair) => {
    const [low, high] = [priceOf(pair.cheaper), priceOf(pair.dearer)]
    return {
      ...pair,
      verdict:
        pair.shared < ENOUGH_SHARED
          ? 'too early'
          : isClearlyBetter(pair)
            ? 'worth it'
            : 'not worth it',
      timesThePrice: low && high ? high / low : null,
    }
  })
}

/** The cheapest model that no dearer one clearly beats. null: too early to say for any. */
export function bestValue(advice: ModelAdvice[], prices: ModelPrice[]): string | null {
  if (!advice.some(({ verdict }) => verdict !== 'too early')) return null
  const cheapestFirst = prices.toSorted((left, right) => left.costUsd - right.costUsd)
  return (
    cheapestFirst.find(
      ({ model }) =>
        advice.some(
          (own) => own.verdict !== 'too early' && [own.cheaper, own.dearer].includes(model),
        ) && !advice.some(({ cheaper, verdict }) => cheaper === model && verdict === 'worth it'),
    )?.model ?? null
  )
}

/** From the cheapest to the dearest. */
export const CLAUDE_SIZES = ['haiku', 'sonnet', 'opus'] as const
export type ClaudeSize = (typeof CLAUDE_SIZES)[number]
const isSize = (model: string): model is ClaudeSize => CLAUDE_SIZES.some((size) => size === model)

/** This many of its own errors. The question is asked again with every result, so luck gets many chances. */
const SURELY = 2.6
/** Stricter than the advice on the page, and with room before the border for going down. */
const isWorthMoving = (pair: ModelPair) => {
  const better = pair.cheaperError - pair.dearerError
  return better > AS_GOOD && better > (SURELY * pair.spread) / Math.sqrt(pair.shared)
}
/** That nothing was found is no proof of being equal: even with bad luck, little may be lost. */
const isAsGood = (pair: ModelPair) => pair.cheaperError - pair.dearerError + luckOf(pair) <= AS_GOOD

/** Judging must not get slower or fail more often. Small differences are noise. */
const SLOWER = 1.2
const FAILS_MORE_PCT = 5
/** Too late counts as failed, and an answer that never came is not among the graded ones. */
const failsMore = (own = 0, other = 0) => own > other + FAILS_MORE_PCT
/** What was not measured is not proven either. */
const isAsFast = ({ cheaperMs, dearerMs, cheaperFailedPct, dearerFailedPct }: ModelPair) =>
  cheaperMs !== undefined &&
  dearerMs !== undefined &&
  cheaperMs <= dearerMs * SLOWER &&
  !failsMore(cheaperFailedPct, dearerFailedPct)

/** The two sizes on the same questions. Results of a version that was replaced no longer count. */
const newestPair = (pairs: ModelPair[], cheaper: ClaudeSize, dearer: ClaudeSize) =>
  pairs
    .filter(
      (pair) =>
        pair.cheaper.startsWith(`claude-${cheaper}-`) &&
        pair.dearer.startsWith(`claude-${dearer}-`),
    )
    .toSorted((one, two) =>
      `${two.dearer} ${two.cheaper}`.localeCompare(`${one.dearer} ${one.cheaper}`, 'en', {
        numeric: true,
      }),
    )[0]

/**
 * Which Claude judges from now on: one step up when the dearer one is clearly better and answers as
 * reliably, one step down
 * when the cheaper one is proven to be as good and as fast. In between it stays, so luck rarely moves it.
 */
export function nextJudge(now: string, pairs: ModelPair[]): string {
  if (!isSize(now)) return now
  const index = CLAUDE_SIZES.indexOf(now)
  const [cheaper, dearer] = [CLAUDE_SIZES[index - 1], CLAUDE_SIZES[index + 1]]
  const up = dearer && newestPair(pairs, now, dearer)
  if (
    up &&
    up.shared >= ENOUGH_SHARED &&
    isWorthMoving(up) &&
    !failsMore(up.dearerFailedPct, up.cheaperFailedPct)
  )
    return dearer
  const down = cheaper && newestPair(pairs, cheaper, now)
  return down && down.shared >= ENOUGH_SHARED && isAsGood(down) && isAsFast(down) ? cheaper : now
}

export const sizeName = (size: string) => size.charAt(0).toUpperCase() + size.slice(1)
export function describeMove(from: string, to: string): string {
  const placeOf = (model: string) => CLAUDE_SIZES.findIndex((size) => size === model)
  const why =
    placeOf(to) > placeOf(from)
      ? `it was clearly right more often than ${sizeName(from)} on the same coins`
      : `on the same coins it was as good and as fast as ${sizeName(from)}, for less`
  return `${sizeName(to)} judges coins from now on: ${why}.`
}

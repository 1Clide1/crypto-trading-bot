/** Two models on exactly the same questions about real coins, whose answer is known by now. */
export interface ModelPair {
  cheaper: string
  dearer: string
  shared: number
  cheaperError: number
  dearerError: number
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

/**
 * Whether each dearer model earns its price. It has to be clearly better on the same questions: as
 * good is not enough, because the cheaper one then does the same for less.
 */
export function adviseModels(pairs: ModelPair[], prices: ModelPrice[]): ModelAdvice[] {
  const priceOf = (model: string) => prices.find((own) => own.model === model)?.costUsd
  return pairs.map((pair) => {
    const [low, high] = [priceOf(pair.cheaper), priceOf(pair.dearer)]
    const better = pair.cheaperError - pair.dearerError
    const isClear = better > (CLEARLY * pair.spread) / Math.sqrt(pair.shared)
    return {
      ...pair,
      verdict:
        pair.shared < ENOUGH_SHARED
          ? 'too early'
          : better > 0 && isClear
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

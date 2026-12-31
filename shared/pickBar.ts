import type { PickInfo } from './types.ts'

/** Picks on each side of a bar before it can be judged. */
export const ENOUGH_PICKS = 20
/**
 * Seven bars are tried, and each could pass by luck. At 1.64, the usual limit for one, that happened
 * in 15% of made-up tables without any difference. At this limit all seven together stay under 5%.
 */
const CLEARLY = 2.45
const STEPS = [10, 20, 30, 40, 50, 60, 70]

export interface PickedResult {
  priority: PickInfo['priority']
  resultPct: number
}
const mean = (values: number[]) => values.reduce((total, value) => total + value, 0) / values.length

/**
 * The lowest priority a coin needs to be picked. It starts at nothing and goes up only when coins
 * above it won clearly more often than those under it, and made more. It is worked out again from all
 * results every time, so it also comes down when that turns out not to hold.
 */
export function pickBar(results: PickedResult[]): number {
  return (
    STEPS.findLast((bar) => {
      const above = results.filter(({ priority }) => priority >= bar)
      const under = results.filter(({ priority }) => priority < bar)
      if (above.length < ENOUGH_PICKS || under.length < ENOUGH_PICKS) return false
      const shareOf = (own: PickedResult[]) =>
        mean(own.map(({ resultPct }) => Number(resultPct > 0)))
      const madeBy = (own: PickedResult[]) => mean(own.map(({ resultPct }) => resultPct))
      const all = shareOf(results)
      const luck = Math.sqrt(all * (1 - all) * (1 / above.length + 1 / under.length))
      return shareOf(above) - shareOf(under) > CLEARLY * luck && madeBy(above) > madeBy(under)
    }) ?? 0
  )
}

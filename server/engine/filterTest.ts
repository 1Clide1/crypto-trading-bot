import type { Edge, FilterReport, FilterTest } from '../../shared/backtests.ts'
import type { CandleBar } from './candles.ts'
import { edgeOf } from './edge.ts'
import { replay } from './lab.ts'
import type { LabStrategy, LabTrade, Series } from './lab.ts'

/** A coin from the moment the app decided about it, with the prices the app saw itself. */
export interface DecidedCoin extends Series {
  isKept: boolean
  reason: string | null
}
const AT_ONCE: LabStrategy = {
  name: 'At once',
  exit: { stopPct: 10, takeProfits: [], trail: null, maxHoldMinutes: 240 },
  wants: () => true,
}
const MINUTE = 60_000
/** So long without a price means that the app had stopped following the coin. */
const UNSEEN_MS = 30 * MINUTE

/** No coin does this within minutes. A source did, and was back at the old price soon after. */
const IMPOSSIBLE = 20
const FORGOTTEN_MS = 60 * MINUTE
const BAR_MS = 5 * MINUTE
/** Five-minute candles out of single prices, without the false ones. */
export function barsOf(seen: { at: number; priceUsd: number }[]): CandleBar[] {
  const last = { at: -Infinity, priceUsd: 0 }
  const good = seen.filter(({ at, priceUsd }) => {
    if (!(priceUsd > 0)) return false
    const change = priceUsd / last.priceUsd
    const isNew = at - last.at > FORGOTTEN_MS
    if (!isNew && (change > IMPOSSIBLE || change < 1 / IMPOSSIBLE)) return false
    Object.assign(last, { at, priceUsd })
    return true
  })
  return [...Map.groupBy(good, ({ at }) => Math.floor(at / BAR_MS) * BAR_MS)].map(([at, own]) => {
    const prices = own.map(({ priceUsd }) => priceUsd)
    return {
      ...{ t: at, o: prices[0]!, h: Math.max(...prices), l: Math.min(...prices) },
      ...{ c: prices.at(-1)!, v: null },
    }
  })
}

/** Both are uncertain, so the difference is less sure than either of them. */
export function compareSides(kept: Edge, out: Edge): FilterTest {
  const sides = { kept, out }
  const [better, worse] = [kept.expectedPct, out.expectedPct]
  if (better === null || worse === null)
    return { ...sides, differencePct: null, lowPct: null, highPct: null, verdict: 'early' }
  const differencePct = better - worse
  if (kept.lowPct === null || kept.highPct === null || out.lowPct === null || out.highPct === null)
    return { ...sides, differencePct, lowPct: null, highPct: null, verdict: 'early' }
  const lowPct = differencePct - Math.hypot(better - kept.lowPct, out.highPct - worse)
  const highPct = differencePct + Math.hypot(kept.highPct - better, worse - out.lowPct)
  const isEarly = kept.verdict === 'early' || out.verdict === 'early'
  const verdict = isEarly ? 'early' : lowPct > 0 ? 'helps' : highPct < 0 ? 'hurts' : 'same'
  return { ...sides, differencePct, lowPct, highPct, verdict }
}

/** Kept against filtered out, over trades of both that were made elsewhere. */
export const compareTrades = (kept: LabTrade[], out: LabTrade[]): FilterTest =>
  compareSides(edgeOf(kept, 2), edgeOf(out, 2))

export function testFilter(
  coins: DecidedCoin[],
  strategies: LabStrategy[],
  costPct: number,
  costOf?: (mint: string) => number,
): FilterReport {
  const counts = { unknown: 0 }
  const lastOf = new Map(coins.map(({ mint, bars }) => [mint, bars.at(-1)!.t]))
  const run = (strategy: LabStrategy, isOnce: boolean) =>
    replay(strategy, coins, { costPct, isOnce, ...(costOf ? { costOf } : {}) }).filter((trade) => {
      // Sold at the last price seen: nobody knows how it went on.
      const isSeen =
        trade.closedAt < lastOf.get(trade.mint)! ||
        trade.closedAt + UNSEEN_MS >= trade.openedAt + strategy.exit.maxHoldMinutes * MINUTE
      if (!isSeen) counts.unknown++
      return isSeen
    })
  const keptOnes = new Set(coins.flatMap(({ mint, isKept }) => (isKept ? mint : [])))
  const split = (trades: LabTrade[]) =>
    compareSides(
      edgeOf(
        trades.filter(({ mint }) => keptOnes.has(mint)),
        2,
      ),
      edgeOf(
        trades.filter(({ mint }) => !keptOnes.has(mint)),
        2,
      ),
    )
  const first = run(AT_ONCE, true)
  const reasonOf = new Map(
    coins.flatMap(({ mint, isKept, reason }) => (isKept ? [] : [[mint, reason ?? 'unknown']])),
  )
  const byReason = Map.groupBy(
    first.filter(({ mint }) => reasonOf.has(mint)),
    ({ mint }) => reasonOf.get(mint)!,
  )
  return {
    atOnce: split(first),
    strategies: split(strategies.flatMap((strategy) => run(strategy, false))),
    reasons: [...byReason]
      .map(([reason, own]) => ({
        ...{ reason, coins: own.length },
        averagePct: own.reduce((sum, { resultPct }) => sum + resultPct, 0) / own.length,
        wonPct: (own.filter(({ resultPct }) => resultPct > 0).length / own.length) * 100,
      }))
      .toSorted((left, right) => right.coins - left.coins),
    unknown: counts.unknown,
  }
}

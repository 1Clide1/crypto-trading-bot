import type { ExitDecision, ExitReason, Position, Settings } from '../../shared/types.ts'
import type { ChartRange } from '../../shared/chartRanges.ts'
import { replayGap } from './candles.ts'
import { AGREE, JUMP, apart } from './priceGuard.ts'
import type { CandleBar } from './candles.ts'
import { cappedStopPct, strategyById } from './strategies.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** Without a price for longer than this, a stop or a target may have been passed unseen. */
export const GAP_MS = 5 * MINUTE

/** The finest candles that still reach back far enough. */
export function rangeFor(gapMs: number): ChartRange {
  if (gapMs < 115 * MINUTE) return 'hours'
  if (gapMs < 23 * HOUR) return 'day'
  return gapMs < 6.5 * 24 * HOUR ? 'week' : 'month'
}

export interface PastSale {
  exit: ExitDecision
  price: number
  at: number
}
export interface CaughtUp {
  sales: PastSale[]
  peakPrice: number
  /** The last price in the candles, and when. null: no candle began after the last known price. */
  last: { price: number; at: number } | null
  /** When a price was found that nothing confirms, so what it would have sold is not known. */
  doubtedAt: number | null
}
const REASON: Record<'stop' | 'trail' | 'target' | 'time', ExitReason> = {
  ...{ stop: 'stop', trail: 'trail', target: 'take-profit', time: 'time' },
}

/**
 * A rise to a multiple of the last price only counts when the next candle ended there as well.
 * Otherwise it may be one wrong reading, as the price guard assumes while the app runs. Falls count
 * at once: a wrong loss is less harmful than a missed crash.
 */
export function believable(
  bars: CandleBar[],
  lastPrice: number,
): (CandleBar & { isDoubted?: true })[] {
  const known = { price: lastPrice }
  return bars.map((bar, index) => {
    const next = bars[index + 1]
    const top = Math.max(bar.o, bar.h, bar.c)
    const isBelieved = top < known.price * JUMP || (!!next && apart(next.c, top) <= AGREE)
    if (isBelieved) {
      known.price = bar.c
      return bar
    }
    const held = (value: number) => Math.min(value, known.price)
    known.price = held(bar.c)
    return {
      ...{ ...bar, isDoubted: true as const },
      ...{ o: held(bar.o), h: held(bar.h), l: held(bar.l), c: held(bar.c) },
    }
  })
}

/**
 * What would have been sold while nobody watched, from the candles of that time. When a stop and a
 * target were both passed within one candle, the stop counts, because nobody knows which came first.
 */
export function catchUp(
  position: Position,
  settings: Settings,
  bars: CandleBar[],
  now: number,
): CaughtUp {
  const plan = strategyById(position.strategy).exit
  const { entryPrice, peakPrice, openedAt, tokens, tokensRemaining } = position
  // The candle of the last known price also holds prices from before it, which were seen already.
  const unseen = believable(
    bars
      .filter(({ t: at }) => at >= position.lastPriceAt && at < now)
      .toSorted((left, right) => left.t - right.t),
    position.lastPrice,
  )
  const newest = unseen.at(-1)
  const { hits, peakPrice: peak } = replayGap(
    {
      ...{ entryPrice, peakPrice, openedAt, trail: plan.trail },
      stopPrice: entryPrice * (1 - cappedStopPct(position.strategy, settings) / 100),
      targets: plan.takeProfits.slice(position.takeProfitsHit).map(({ atPct, sellFraction }) => ({
        price: entryPrice * (1 + atPct / 100),
        fraction: sellFraction >= 1 ? 1 : Math.min(1, (sellFraction * tokens) / tokensRemaining),
      })),
      timeLimitMs: plan.maxHoldMinutes * MINUTE,
    },
    unseen,
  )
  const left = { share: 1 }
  const sales = hits.map(({ kind, price, at, fraction }) => {
    const sellFraction = Math.min(1, fraction / left.share)
    left.share -= fraction
    const detail = 'It happened while the app had no prices, and was found in the candles.'
    return { exit: { sellFraction, reason: REASON[kind], detail }, price, at }
  })
  return {
    ...{ sales, peakPrice: peak },
    doubtedAt: unseen.find(({ isDoubted }) => isDoubted)?.t ?? null,
    last: newest ? { price: newest.c, at: newest.t } : null,
  }
}

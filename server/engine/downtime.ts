import type { ExitDecision, ExitReason, Position, Settings } from '../../shared/types.ts'
import type { ChartRange } from '../../shared/chartRanges.ts'
import { replayGap } from './candles.ts'
import { AGREE, JUMP, apart } from './priceGuard.ts'
import type { CandleBar } from './candles.ts'
import { stakeFraction } from './paper.ts'
import { planOf } from './strategies.ts'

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
  /** Whether a stop or target was passed just after the last price is not known. */
  isFirstUnsure: boolean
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
 * The candle in which the prices stopped holds what was seen and what was not. Its low is new when
 * it is under everything that was seen since buying: then the stop was passed after that. A high is
 * only called unknown, because another source being a little higher must not become a profit.
 */
function splitCandle(position: Position, bars: CandleBar[], stopPrice: number, target: number) {
  const { openedAt, lastPriceAt, lowPrice, peakPrice } = position
  const split = bars
    .filter(({ t: at }) => at < lastPriceAt)
    .reduce<CandleBar | null>((last, bar) => (last && last.t > bar.t ? last : bar), null)
  const starts = bars.map(({ t: at }) => at).toSorted((left, right) => left - right)
  const lengthMs = Math.min(...starts.slice(1).map((at, index) => at - starts[index]!))
  // One that was over already was watched to its end, and is judged by what was seen.
  if (!split || !(split.t + lengthMs > lastPriceAt)) return { isStopped: false, isUnsure: false }
  const isLow = split.l <= stopPrice
  // Prices from before the buy say nothing about this trade.
  const isKnown = split.t >= openedAt && lowPrice !== undefined && lowPrice > stopPrice
  return {
    isStopped: isLow && isKnown,
    isUnsure: (isLow && !isKnown) || (split.h >= target && peakPrice < target),
  }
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
  const plan = planOf(position)
  const { entryPrice, peakPrice, openedAt, tokens, tokensRemaining } = position
  const unseen = believable(
    bars
      .filter(({ t: at }) => at >= position.lastPriceAt && at < now)
      .toSorted((left, right) => left.t - right.t),
    position.lastPrice,
  )
  const newest = unseen.at(-1)
  const stopPrice = entryPrice * (1 - Math.min(plan.stopPct, settings.hardStopPct) / 100)
  const targets = plan.takeProfits
    .slice(position.takeProfitsHit)
    .map(({ atPct, sellFraction }) => ({
      price: entryPrice * (1 + atPct / 100),
      fraction: sellFraction >= 1 ? 1 : Math.min(1, (sellFraction * tokens) / tokensRemaining),
    }))
  const stake = plan.stakeOutPct
  const profit = plan.stakeProfitPct
  const pending = stake !== undefined && position.takeProfitsHit === 0
  if (pending) targets.push({ price: entryPrice * (1 + stake / 100), fraction: 1 })
  const trail =
    plan.trail && position.takeProfitsHit > 0 && plan.afterStakeTrailPct !== undefined
      ? { ...plan.trail, trailPct: plan.afterStakeTrailPct }
      : plan.trail
  const split = splitCandle(position, bars, stopPrice, targets[0]?.price ?? Infinity)
  const last = newest ? { price: newest.c, at: newest.t } : null
  if (split.isStopped && last) {
    const detail = 'It happened right after the app lost its prices, and was found in the candles.'
    return {
      sales: [
        {
          exit: { sellFraction: 1, reason: 'stop', detail },
          price: stopPrice,
          at: position.lastPriceAt,
        },
      ],
      ...{ peakPrice, doubtedAt: null, isFirstUnsure: false, last },
    }
  }
  const { hits, peakPrice: peak } = replayGap(
    {
      ...{ entryPrice, peakPrice, openedAt, trail },
      afterStakeTrailPct: plan.afterStakeTrailPct,
      stakeFraction:
        pending && profit !== undefined
          ? (price) => stakeFraction(position, settings, price, profit)
          : undefined,
      ...{ stopPrice, targets },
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
    isFirstUnsure: split.isUnsure,
    last,
  }
}

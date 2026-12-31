import type { CandleBar } from './engine/candles.ts'
import type { LabStrategy } from './engine/lab.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

interface Stretch {
  high: number
  low: number
  /** The average price, weighted by how much was traded at it. null: nothing was traded. */
  average: number | null
  volume: number
  candles: number
}
/**
 * The candles that began in a stretch of time before the one at `index`, without that one. null:
 * the coin is not that old yet.
 */
export function stretchOf(
  bars: readonly CandleBar[],
  index: number,
  fromMs: number,
  toMs = 0,
): Stretch | null {
  const now = bars[index]!.t
  if (bars[0]!.t > now - fromMs) return null
  const add = (place: number, sum: Stretch & { traded: number }): Stretch & { traded: number } => {
    const state = { place, sum }
    while (state.place >= 0 && bars[state.place]!.t >= now - fromMs) {
      const { t: at, h: high, l: low, c: close, v: volume } = bars[state.place]!
      if (at < now - toMs) {
        const { sum: known } = state
        known.high = Math.max(known.high, high)
        known.low = Math.min(known.low, low)
        known.volume += volume ?? 0
        known.traded += ((high + low + close) / 3) * (volume ?? 0)
        known.candles++
      }
      state.place--
    }
    return state.sum
  }
  const empty = { high: -Infinity, low: Infinity, average: null, volume: 0, candles: 0, traded: 0 }
  const { traded, ...found } = add(index - 1, empty)
  return found.candles
    ? { ...found, average: found.volume > 0 ? traded / found.volume : null }
    : null
}
const isRising = ({ o: open, c: close }: CandleBar) => close > open

const RANGE_MS = 6 * HOUR
const JUST_NOW_MS = 30 * MINUTE

/**
 * Ideas from outside that are tried in the lab. None of them trades: they have to pass the same
 * backtests, blind test and future test as any other strategy first. The claims that came with them
 * count for nothing. Where they come from is in docs/LEARNING_LOOP.md.
 */
export const IDEA_STRATEGIES: LabStrategy[] = [
  {
    name: 'Reclaim: a breakdown that failed',
    exit: {
      stopPct: 6,
      takeProfits: [
        { atPct: 8, sellFraction: 0.5 },
        { atPct: 15, sellFraction: 1 },
      ],
      trail: { armPct: 6, trailPct: 3 },
      maxHoldMinutes: 180,
    },
    // It fell out of the range of the last hours, and this candle closed back inside it.
    wants: (bars, index) => {
      const [bar, before] = [bars[index]!, bars[index - 1]]
      if (!before || !isRising(bar) || before.c >= bar.c) return false
      const range = stretchOf(bars, index, RANGE_MS, JUST_NOW_MS)
      const lately = stretchOf(bars, index, JUST_NOW_MS)
      if (!range || !lately || range.high < range.low * 1.08) return false
      const fellOut = Math.min(lately.low, bar.l) < range.low * 0.99
      return fellOut && before.c <= range.low && bar.c > range.low
    },
  },
  {
    name: 'Average: a dip to the middle of an uptrend',
    exit: {
      stopPct: 6,
      takeProfits: [
        { atPct: 10, sellFraction: 0.5 },
        { atPct: 20, sellFraction: 1 },
      ],
      trail: { armPct: 8, trailPct: 4 },
      maxHoldMinutes: 240,
    },
    // It rises, comes back to its average price near the middle of the range, and turns up there.
    wants: (bars, index) => {
      const bar = bars[index]!
      if (!isRising(bar)) return false
      const range = stretchOf(bars, index, RANGE_MS)
      const earlier = stretchOf(bars, index, RANGE_MS, HOUR)
      if (!range?.average || !earlier?.average) return false
      // A flat average means that the coin only goes back and forth.
      if (range.high < range.low * 1.1 || range.average < earlier.average * 1.01) return false
      const middle = (range.high + range.low) / 2
      const touched = bar.l <= range.average * 1.005 && bar.c > range.average
      return touched && Math.abs(range.average / middle - 1) < 0.03
    },
  },
  {
    name: 'Breakout: a new high with much more volume',
    exit: {
      stopPct: 10,
      // Half at double the price takes the stake out. The rest follows the price.
      takeProfits: [{ atPct: 100, sellFraction: 0.5 }],
      trail: { armPct: 25, trailPct: 15 },
      maxHoldMinutes: 24 * 60,
    },
    wants: (bars, index) => {
      const bar = bars[index]!
      if (!isRising(bar) || !bar.v) return false
      const day = stretchOf(bars, index, 24 * HOUR)
      return (
        day !== null && bar.c > day.high && day.volume > 0 && bar.v > (3 * day.volume) / day.candles
      )
    },
  },
]

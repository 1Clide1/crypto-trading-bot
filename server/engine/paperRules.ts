import { PAPER_IDS } from '../../shared/types.ts'
import type { PaperId, StrategyInfo } from '../../shared/types.ts'
import type { CandleBar } from './candles.ts'
import type { LabStrategy } from './lab.ts'
import { IDEA_STRATEGIES, stretchOf } from '../labIdeas.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
export const ESTABLISHED_MCAP_USD = 10_000_000
export const ESTABLISHED_DAYS = 60
/** The first candle that starts at or after a moment, looking back from `index`. */
export function startOf(bars: readonly CandleBar[], index: number, from: number): number {
  const back = (place: number): number =>
    place > 0 && bars[place - 1]!.t >= from ? back(place - 1) : place
  return back(index)
}
/** The change over some time up to the end of an hourly candle. null: its history is too short. */
function changePct(bars: readonly CandleBar[], index: number, ms: number): number | null {
  const now = bars[index]!
  const from = now.t + HOUR - ms
  if (bars[0]!.t > from) return null
  return (now.c / bars[startOf(bars, index, from)]!.o - 1) * 100
}

/** The average closing price of the last days. null: there are not that many days yet. */
function averageClose(bars: readonly CandleBar[], index: number, days: number): number | null {
  const from = bars[index]!.t - days * DAY
  if (bars[0]!.t > from) return null
  const own = bars.slice(startOf(bars, index, from), index + 1)
  return own.reduce((total, bar) => total + bar.c, 0) / own.length
}
const isBetween = (value: number | null, low: number, high: number) =>
  value !== null && value >= low && value <= high

/**
 * On hourly candles, sold within a day. Found among 2,544 patterns in the prices of 99 coins, older
 * and newer ones alike. Those coins are all still alive, which flatters a rule that buys crashes, so
 * only the test on prices from after it was written can tell.
 */
export const CRASH_STRATEGIES: LabStrategy[] = [
  {
    name: 'Crash: a fall of 60% in a week, at its low',
    exit: { stopPct: 15, takeProfits: [], trail: null, maxHoldMinutes: 24 * 60 },
    wants: (bars, index) => {
      const week = stretchOf(bars, index, 7 * DAY)
      const { c: close } = bars[index]!
      return week !== null && close <= week.high * 0.4 && close <= week.low * 1.2
    },
  },
]
/** On hourly candles, one to thirty days. */
export const SWING_STRATEGIES: LabStrategy[] = [
  {
    name: 'Swing: a dip inside a rising week',
    exit: {
      stopPct: 15,
      takeProfits: [
        { atPct: 20, sellFraction: 1 / 3 },
        { atPct: 35, sellFraction: 1 / 3 },
        { atPct: 50, sellFraction: 1 },
      ],
      trail: { armPct: 15, trailPct: 10 },
      maxHoldMinutes: 30 * 24 * 60,
    },
    wants: (bars, index) =>
      isBetween(changePct(bars, index, DAY), -15, -4) &&
      isBetween(changePct(bars, index, 7 * DAY), 10, Infinity),
  },
  {
    name: 'Trend: the highest price in 20 days',
    exit: {
      stopPct: 15,
      takeProfits: [],
      trail: { armPct: 15, trailPct: 15 },
      maxHoldMinutes: 30 * 24 * 60,
    },
    wants: (bars, index) => {
      const from = bars[index]!.t - 20 * DAY
      if (bars[0]!.t > from || index === 0) return false
      const before = bars.slice(startOf(bars, index - 1, from), index)
      return before.length > 0 && bars[index]!.c > Math.max(...before.map(({ h: high }) => high))
    },
  },
  {
    name: 'Range: a breakout after quiet days',
    exit: {
      stopPct: 12,
      takeProfits: [],
      trail: { armPct: 15, trailPct: 12 },
      maxHoldMinutes: 30 * 24 * 60,
    },
    // For five days it stayed within a quarter, and now it closes above that with twice the trading.
    wants: (bars, index) => {
      const bar = bars[index]!
      const quiet = stretchOf(bars, index, 5 * DAY)
      return (
        quiet !== null &&
        quiet.volume > 0 &&
        quiet.high <= quiet.low * 1.25 &&
        bar.c > quiet.high &&
        (bar.v ?? 0) > (2 * quiet.volume) / quiet.candles
      )
    },
  },
  {
    name: 'Snapback: far below its average, and turning',
    exit: { stopPct: 10, takeProfits: [], trail: null, maxHoldMinutes: 7 * 24 * 60 },
    // Only while the month did not collapse: a coin that is dying does not come back.
    wants: (bars, index) => {
      const bar = bars[index]!
      const [away, month] = [swingsAway(bars, index, 5), changePct(bars, index, 30 * DAY)]
      return away !== null && away <= -2 && bar.c > bar.o && isBetween(month, -30, Infinity)
    },
    leaves: (bars, index) => (swingsAway(bars, index, 5) ?? -1) >= 0,
  },
]

/** How far a price is from its own average of some days, in usual swings. null: not enough history. */
function swingsAway(bars: readonly CandleBar[], index: number, days: number): number | null {
  const average = averageClose(bars, index, days)
  if (average === null) return null
  const own = bars.slice(startOf(bars, index, bars[index]!.t - days * DAY), index + 1)
  const spread = Math.sqrt(
    own.reduce((total, bar) => total + (bar.c - average) ** 2, 0) / own.length,
  )
  return spread > 0 ? (bars[index]!.c - average) / spread : null
}

/** On daily candles, for as long as the trend is up. */
export const HOLD_STRATEGIES: LabStrategy[] = [
  {
    name: 'Fifty: above a rising average of 50 days',
    exit: { stopPct: 30, takeProfits: [], trail: null, maxHoldMinutes: 365 * 24 * 60 },
    wants: (bars, index) => {
      const average = averageClose(bars, index, 50)
      const before = index >= 5 ? averageClose(bars, index - 5, 50) : null
      return average !== null && before !== null && average > before && bars[index]!.c > average
    },
    leaves: (bars, index) => {
      const average = averageClose(bars, index, 50)
      return average !== null && bars[index]!.c < average
    },
  },
  {
    name: 'Hold: above the average of 20 days',
    exit: { stopPct: 30, takeProfits: [], trail: null, maxHoldMinutes: 365 * 24 * 60 },
    wants: (bars, index) => {
      const average = averageClose(bars, index, 20)
      return average !== null && bars[index]!.c > average
    },
    leaves: (bars, index) => {
      const average = averageClose(bars, index, 20)
      return average !== null && bars[index]!.c < average
    },
  },
]

const rules = [...IDEA_STRATEGIES, ...CRASH_STRATEGIES, ...SWING_STRATEGIES, ...HOLD_STRATEGIES]
export function paperRule(id: PaperId) {
  const rule = rules.find((own) => own.name.split(':')[0]?.toLowerCase() === id)
  if (!rule) throw new Error('Missing paper strategy')
  const size = IDEA_STRATEGIES.includes(rule) ? '5m' : HOLD_STRATEGIES.includes(rule) ? '1d' : '1h'
  return {
    rule,
    size,
    established: SWING_STRATEGIES.includes(rule) || HOLD_STRATEGIES.includes(rule),
  } as const
}
export const PAPER_STRATEGIES: StrategyInfo[] = PAPER_IDS.map((id) => {
  const { rule } = paperRule(id)
  const [name, summary] = rule.name.split(': ')
  return {
    id,
    name: name!,
    summary: summary!,
    style: 'day',
    exit: { ...rule.exit, maxHoldMinutes: Math.min(1440, rule.exit.maxHoldMinutes) },
  }
})

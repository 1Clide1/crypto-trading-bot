import type { Candidate, Window } from '../shared/types.ts'
import { MIN_MCAP_USD } from '../shared/coinRules.ts'
import { databaseConfig, openDatabase } from './db/connect.ts'
import { readSeries } from './db/candles.ts'
import { APP_DATABASE } from './db/setup.ts'
import type { CandleBar } from './engine/candles.ts'
import { judge, stagesOf } from './engine/lab.ts'
import type { Entry, LabStrategy, Series } from './engine/lab.ts'
import { STRATEGIES, signalsFor } from './engine/strategies.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** What a usual $10 trade costs. */
const COST_PCT = 1.6
/** Longer trades are only for coins that proved they last. */
const ESTABLISHED_MCAP_USD = 10_000_000
const ESTABLISHED_DAYS = 60
const BENCHMARKS = ['BTC', 'SOL']

/** The first candle that starts at or after a moment, looking back from `index`. */
function startOf(bars: readonly CandleBar[], index: number, from: number): number {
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

/** What happened in the last minutes. Who bought and who sold is not in candles. */
function windowOf(bars: readonly CandleBar[], index: number, minutes: number): Window {
  const now = bars[index]!
  const from = now.t - (minutes - 5) * MINUTE
  const start = startOf(bars, index, from)
  const own = bars.slice(start, index + 1)
  const volume = own.reduce((total, bar) => total + (bar.v ?? 0), 0)
  const upShare = now.c >= own[0]!.o ? 0.6 : 0.4
  return {
    // Without older candles the first price of that time is not known.
    priceChangePct: bars[0]!.t <= from ? (now.c / own[0]!.o - 1) * 100 : null,
    buyVolumeUsd: volume * upShare,
    sellVolumeUsd: volume * (1 - upShare),
    ...{ buys: 0, sells: 0, traders: 0, holderChangePct: null },
  }
}

/** The day strategies as they are, on five-minute candles. */
export const DAY_STRATEGIES: LabStrategy[] = STRATEGIES.map(({ id, name, exit }) => ({
  name,
  exit,
  wants: (bars, index) => {
    const windows = {
      m5: windowOf(bars, index, 5),
      h1: windowOf(bars, index, 60),
      h6: windowOf(bars, index, 360),
    }
    return signalsFor(windows as Candidate).some(({ strategy, enter }) => strategy === id && enter)
  },
}))

/** The average closing price of the last days. null: there are not that many days yet. */
function averageClose(bars: readonly CandleBar[], index: number, days: number): number | null {
  const from = bars[index]!.t - days * DAY
  if (bars[0]!.t > from) return null
  const own = bars.slice(startOf(bars, index, from), index + 1)
  return own.reduce((total, bar) => total + bar.c, 0) / own.length
}
const isBetween = (value: number | null, low: number, high: number) =>
  value !== null && value >= low && value <= high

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
]

/** On daily candles, for as long as the trend is up. */
export const HOLD_STRATEGIES: LabStrategy[] = [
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

/**
 * Buys only while the coin was worth enough and old enough at that moment. How much money its market
 * held is not known for the past.
 */
const whileAllowed = (
  /** By the first candle of a coin, which also a shortened history begins with. */
  supplyOf: Map<CandleBar, number>,
  lowestUsd: number,
  days: number,
): Entry => {
  return (bars, index) => {
    const [first, now] = [bars[0]!, bars[index]!]
    const supply = supplyOf.get(first)
    return supply !== undefined && now.t - first.t >= days * DAY && now.c * supply >= lowestUsd
  }
}

const inPercent = (value: number | null) => (value === null ? 'unknown' : `${value.toFixed(2)}%`)

if (import.meta.main) {
  const config = databaseConfig()
  if (!config) throw new Error('database.local.json is missing.')
  // The agents' login, because the database itself then refuses the prices of the blind test.
  const database = openDatabase(config, 'agents', APP_DATABASE)
  const now = Date.now()
  const { first, second } = stagesOf(now - 183 * DAY, now)
  for (const { title, strategies, minutes, lowestUsd, days, isOnce, needed } of [
    {
      ...{ title: 'Day trades', strategies: DAY_STRATEGIES, minutes: 5, days: 0, isOnce: true },
      ...{ lowestUsd: MIN_MCAP_USD, needed: [100, 50] },
    },
    {
      ...{ title: 'Swing trades', strategies: SWING_STRATEGIES, minutes: 60, isOnce: false },
      ...{ lowestUsd: ESTABLISHED_MCAP_USD, days: ESTABLISHED_DAYS, needed: [50, 25] },
    },
    {
      ...{ title: 'Holding', strategies: HOLD_STRATEGIES, minutes: 1_440, isOnce: false },
      ...{ lowestUsd: ESTABLISHED_MCAP_USD, days: ESTABLISHED_DAYS, needed: [50, 25] },
    },
  ]) {
    const all = await readSeries(database, minutes)
    const others: Series[] = all.filter(({ mint }) => BENCHMARKS.includes(mint))
    const coins = all.filter(({ mint }) => !BENCHMARKS.includes(mint))
    const supplyOf = new Map(
      coins.flatMap(({ bars, supply }) =>
        supply === null || !bars[0] ? [] : [[bars[0], supply] as const],
      ),
    )
    const candles = coins.reduce((total, { bars }) => total + bars.length, 0)
    console.info(`\n${title}: ${coins.length} coins, ${candles} candles.`)
    for (const [stage, period, tradesNeeded, costPct] of [
      ['oldest 60%', first, needed[0]!, COST_PCT],
      ['next 20%, 1.5 times the costs', second, needed[1]!, 1.5 * COST_PCT],
    ] as const)
      for (const strategy of strategies) {
        const options = { costPct, isOnce, period }
        const allowed = { ...strategy, may: whileAllowed(supplyOf, lowestUsd, days) }
        const found = judge(allowed, coins, options, tradesNeeded, others)
        const instead = Object.entries(found.insteadPct)
          .map(([name, value]) => `${name} ${inPercent(value)}`)
          .join(', ')
        console.info(
          `${strategy.name}, ${stage}: ${found.hasPassed ? 'NOT REJECTED' : found.trades < tradesNeeded ? 'not known yet' : 'rejected'}. ${found.why}
  ${found.trades} trades in ${found.coins} coins, average ${inPercent(found.averagePct)}, won ${inPercent(found.wonPct)}, surely above ${inPercent(found.surelyAbovePct)}. At random ${inPercent(found.chancePct)}. Instead: ${instead}`,
        )
      }
  }
  console.info(
    '\nNothing here is proof. These are coins the app knows because they did well enough to be met, so results look better than they were. That can reject a strategy, never prove one. Random buying has the same advantage; BTC and SOL do not.\nCandles do not say who bought and who sold, so day strategies use a guess: 60% on the side the price went.',
  )
  await database.destroy()
}

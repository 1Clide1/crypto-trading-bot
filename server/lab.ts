import type { Candidate, Window } from '../shared/types.ts'
import { databaseConfig, openDatabase } from './db/connect.ts'
import { readSeries } from './db/candles.ts'
import { APP_DATABASE } from './db/setup.ts'
import type { CandleBar } from './engine/candles.ts'
import { judge, stagesOf } from './engine/lab.ts'
import type { LabStrategy } from './engine/lab.ts'
import { STRATEGIES, signalsFor } from './engine/strategies.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const MINUTES = 5
/** What a usual $10 trade costs. */
const COST_PCT = 1.6
const TRADES_NEEDED = { first: 100, second: 50 }

/** What happened in the last minutes before a moment. Who bought and who sold is not in candles. */
function windowOf(bars: readonly CandleBar[], index: number, minutes: number): Window {
  const now = bars[index]!
  const from = now.t - (minutes - MINUTES) * MINUTE
  const start = bars.findLastIndex(({ t: at }, place) => place <= index && at < from) + 1
  const [first, own] = [bars[start]!, bars.slice(start, index + 1)]
  const volume = own.reduce((total, bar) => total + (bar.v ?? 0), 0)
  // Without trades in that time the oldest price is not known either.
  const isWhole = start > 0 || first.t <= from
  const upShare = now.c >= first.o ? 0.6 : 0.4
  return {
    priceChangePct: isWhole ? (now.c / first.o - 1) * 100 : null,
    buyVolumeUsd: volume * upShare,
    sellVolumeUsd: volume * (1 - upShare),
    ...{ buys: 0, sells: 0, traders: 0, holderChangePct: null },
  }
}

/** The day strategies as they are, on candles. */
export const candleStrategies: LabStrategy[] = STRATEGIES.map(({ id, name, exit }) => ({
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

if (import.meta.main) {
  const config = databaseConfig()
  if (!config) throw new Error('database.local.json is missing.')
  const database = openDatabase(config, 'app', APP_DATABASE)
  const series = await readSeries(database, MINUTES)
  await database.destroy()
  const candles = series.reduce((total, { bars }) => total + bars.length, 0)
  console.info(`${series.length} coins, ${candles} candles.`)
  const now = Date.now()
  const { first, second } = stagesOf(now - 183 * DAY, now)
  for (const [stage, period, needed, costPct] of [
    ['Backtest 1, oldest 60%', first, TRADES_NEEDED.first, COST_PCT],
    ['Backtest 2, next 20%, at 1.5 times the costs', second, TRADES_NEEDED.second, 1.5 * COST_PCT],
  ] as const) {
    console.info(stage)
    for (const strategy of candleStrategies) {
      const found = judge(strategy, series, { costPct, isOnce: true, period }, needed)
      const { averagePct, wonPct, surelyAbovePct, chancePct } = found
      const inPercent = (value: number | null) =>
        value === null ? 'unknown' : `${value.toFixed(2)}%`
      console.info(
        `${strategy.name}: ${found.hasPassed ? 'PASSED' : 'not passed'}. ${found.why}
  ${found.trades} trades, average ${inPercent(averagePct)}, won ${inPercent(wonPct)}, surely above ${inPercent(surelyAbovePct)}, random buying ${inPercent(chancePct)}`,
      )
    }
  }
}

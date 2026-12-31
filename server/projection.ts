import { isByTheRules } from '../shared/types.ts'
import type { Pool, Projection, Trade } from '../shared/types.ts'

const DAY = 86_400_000
const MIN_TRADES = 20
const HORIZONS = [7, 30, 90]
/** 90% of outcomes fall within this many standard deviations. */
const SPREAD = 1.645

const average = (values: number[]) =>
  values.reduce((total, value) => total + value, 0) / values.length

/**
 * What the balance could become if the strategy kept trading exactly as it has so far.
 * The range covers luck in future trades and uncertainty about the average itself.
 */
export function projectBalance(
  account: Pick<Pool, 'strategy' | 'startUsd' | 'equityUsd'>,
  trades: Trade[],
  now: number,
): Projection {
  const { strategy, startUsd, equityUsd } = account
  const own = trades.filter((trade) => trade.strategy === strategy && isByTheRules(trade))
  const empty = { strategy, trades: own.length, tradesNeeded: MIN_TRADES, balances: [] }
  const firstOpenedAt = Math.min(...own.map((trade) => trade.openedAt))
  if (own.length < MIN_TRADES || equityUsd <= 0)
    return { ...empty, tradesPerDay: null, daysToDouble: null }

  // Under a day of history is treated as a full day, so a busy first hour is not multiplied by 24.
  const days = Math.max(1, (now - firstOpenedAt) / DAY)
  const tradesPerDay = own.length / days
  const growth = own.map((trade) => Math.log(Math.max(0.01, 1 + trade.pnlUsd / startUsd)))
  const mean = average(growth)
  const variance =
    growth.reduce((total, value) => total + (value - mean) ** 2, 0) / (growth.length - 1)

  return {
    ...empty,
    tradesPerDay,
    daysToDouble: mean > 0 ? Math.LN2 / (mean * tradesPerDay) : null,
    balances: HORIZONS.map((horizon) => {
      const future = tradesPerDay * horizon
      const drift = future * mean
      const doubt = SPREAD * Math.sqrt(future * variance + (future ** 2 * variance) / own.length)
      return {
        days: horizon,
        lowUsd: equityUsd * Math.exp(drift - doubt),
        middleUsd: equityUsd * Math.exp(drift),
        highUsd: equityUsd * Math.exp(drift + doubt),
      }
    }),
  }
}

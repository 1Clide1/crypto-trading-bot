import { MONTE_CARLO_TRADES } from '../../shared/backtests.ts'
import type { Edge, MonteCarlo, Verdict } from '../../shared/backtests.ts'
import { RULES, emptyBelowUsd } from '../../shared/playbook.ts'
import type { Settings } from '../../shared/types.ts'
import { averageWithoutBest, measure, randomFrom } from './lab.ts'
import type { LabTrade } from './lab.ts'

const LEAST_TRADES = 100
const LEAST_DAYS = 8
const DAY_MS = 24 * 60 * 60_000
const mean = (values: number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null

/**
 * What a strategy makes on a trade, and how sure that is. Many strategies are tried at the same
 * time, and one of them always looks good by luck, so each gets only its share of that luck.
 */
export function edgeOf(trades: LabTrade[], strategiesTried: number): Edge {
  const surePct = 100 - 2.5 / strategiesTried
  const found = measure(trades, 1, surePct)
  const turned = measure(
    trades.map((trade) => ({ ...trade, resultPct: -trade.resultPct })),
    1,
    surePct,
  )
  const results = trades.map(({ resultPct }) => resultPct)
  const [won, lost] = [results.filter((own) => own > 0), results.filter((own) => own <= 0)]
  const lostSum = -lost.reduce((sum, own) => sum + own, 0)
  const highPct = turned.surelyAbovePct === null ? null : -turned.surelyAbovePct
  const withoutBestPct = trades.length ? averageWithoutBest(trades) : null
  const verdict = ((): Verdict => {
    if (found.trades < LEAST_TRADES || found.days < LEAST_DAYS) return 'early'
    if (found.surelyAbovePct === null || highPct === null) return 'early'
    if (highPct < 0) return 'losing'
    return found.surelyAbovePct > 0 && (withoutBestPct ?? 0) > 0 ? 'promising' : 'unclear'
  })()
  return {
    ...{ trades: found.trades, coins: found.coins, days: found.days, wonPct: found.wonPct },
    ...{ averageWinPct: mean(won), averageLossPct: mean(lost) },
    ...{ expectedPct: found.averagePct, lowPct: found.surelyAbovePct, highPct },
    profitFactor: lostSum > 0 ? won.reduce((sum, own) => sum + own, 0) / lostSum : null,
    ...{ withoutBestPct, verdict },
  }
}

const PATHS = 10_000
const PATH_TRADES = 100
const STEPS = 20
const SAMPLES = 8
type Pool = Pick<Settings, 'poolStartUsd' | 'riskPerTradePct' | 'maxCoinPct'>

/** The share of the pool in one trade of a strategy that is not proven, as the desk sizes it. */
export const shareOfPool = (settings: Pool, stopPct: number): number =>
  (Math.min(settings.maxCoinPct, (settings.riskPerTradePct / stopPct) * 100) / 100) *
  RULES.unprovenSize

/**
 * What the next trades could do to the pool: whole days of past trades, drawn at random again and
 * again, because trades of one day move together. null: there are too few trades for that.
 */
export function monteCarlo(
  trades: LabTrade[],
  settings: Pool,
  stopPct: number,
  { paths = PATHS, seed = 1 } = {},
): MonteCarlo | null {
  if (trades.length < MONTE_CARLO_TRADES) return null
  const days = [...Map.groupBy(trades, ({ openedAt }) => Math.floor(openedAt / DAY_MS)).values()]
    .map((own) => own.toSorted((left, right) => left.openedAt - right.openedAt))
    .map((own) => own.map(({ resultPct }) => resultPct / 100))
  const share = shareOfPool(settings, stopPct)
  const [startUsd, emptyUsd] = [settings.poolStartUsd, emptyBelowUsd(settings)]
  const random = randomFrom(seed)
  const runs = Array.from({ length: paths }, () => {
    const pool = { usd: startUsd, peak: startUsd, fall: 0, least: startUsd, done: 0 }
    const seen = [startUsd]
    while (pool.done < PATH_TRADES)
      for (const result of days[Math.floor(random() * days.length)]!) {
        if (pool.done === PATH_TRADES) break
        pool.done++
        // An empty pool buys nothing any more.
        if (pool.usd >= emptyUsd) pool.usd *= 1 + share * result
        pool.least = Math.min(pool.least, pool.usd)
        pool.peak = Math.max(pool.peak, pool.usd)
        pool.fall = Math.max(pool.fall, 1 - pool.usd / pool.peak)
        if (pool.done % (PATH_TRADES / STEPS) === 0) seen.push(pool.usd)
      }
    return { seen, fall: pool.fall * 100, least: pool.least }
  })
  const sorted = (values: number[]) => values.toSorted((left, right) => left - right)
  const at = (values: number[], share: number) =>
    values[Math.min(values.length - 1, Math.floor(values.length * share))]!
  const pctOf = (test: (run: (typeof runs)[number]) => boolean) =>
    (runs.filter(test).length / paths) * 100
  const falls = sorted(runs.map(({ fall }) => fall))
  return {
    ...{ paths, tradesPerPath: PATH_TRADES, startUsd },
    bands: Array.from({ length: STEPS + 1 }, (_, step) => {
      const own = sorted(runs.map(({ seen }) => seen[step]!))
      return {
        trade: (step * PATH_TRADES) / STEPS,
        ...{ low: at(own, 0.05), lower: at(own, 0.25), middle: at(own, 0.5) },
        ...{ upper: at(own, 0.75), high: at(own, 0.95) },
      }
    }),
    samples: runs.slice(0, SAMPLES).map(({ seen }) => seen),
    losesPct: pctOf(({ seen }) => seen.at(-1)! < startUsd),
    halvedPct: pctOf(({ least }) => least <= startUsd / 2),
    emptyPct: pctOf(({ least }) => least < emptyUsd),
    ...{ usualFallPct: at(falls, 0.5), badFallPct: at(falls, 0.95) },
  }
}

import { isByTheRules, isDeskTrade } from '../../shared/types.ts'
import { RULES, emptyBelowUsd } from '../../shared/playbook.ts'
import type {
  Pool,
  PoolSummary,
  Settings,
  StrategyId,
  StrategyInfo,
  StrategyRecord,
  StrategySwitch,
  SwitchTrigger,
  Trade,
} from '../../shared/types.ts'

const dollars = (amount: number) => `$${amount.toFixed(2)}`

/** The size that costs are worked out for, also of trades that are only followed. */
export const usualBuyUsd = ({ poolStartUsd }: Pick<Settings, 'poolStartUsd'>): number =>
  poolStartUsd / 10

/** Below this, the part of the pool that may go in one coin is under the smallest trade. */
export const isEmpty = (
  { equityUsd }: Pick<Pool, 'equityUsd'>,
  settings: Pick<Settings, 'maxCoinPct'>,
): boolean => equityUsd < emptyBelowUsd(settings)

/**
 * The share of losing trades at which a strategy stops making money: its usual win against its
 * usual loss. Winning 10% and losing 5% allows 67% losers.
 */
export function failureLimitPct({ exit }: StrategyInfo, costPct: number): number {
  // What is sold at each target, until everything is gone.
  const { winPct } = exit.takeProfits.reduce(
    ({ winPct, left }, { atPct, sellFraction }) => {
      const sold = Math.min(left, sellFraction)
      return { winPct: winPct + atPct * sold, left: left - sold }
    },
    { winPct: 0, left: 1 },
  )
  const [won, lost] = [Math.max(0, winPct - costPct), exit.stopPct + costPct]
  return (won / (won + lost)) * 100
}

/** Finished trades the strategy in charge opened since it took over, newest last. */
const tradesInCharge = (pool: Pool, trades: Trade[]): Trade[] =>
  trades
    .filter(
      (trade) =>
        isByTheRules(trade) &&
        trade.strategy === pool.strategy &&
        trade.pool === pool.number &&
        trade.openedAt >= pool.strategySince,
    )
    .toSorted((left, right) => left.closedAt - right.closedAt)

export function failureRate(pool: Pool, trades: Trade[]): { pct: number | null; trades: number } {
  const last = tradesInCharge(pool, trades).slice(-RULES.failureWindow)
  const failed = last.filter(({ pnlUsd }) => pnlUsd < 0).length
  return { pct: last.length ? (failed / last.length) * 100 : null, trades: last.length }
}

/** What the user made or lost by hand in this pool, also in trades that are still open. */
export const byHandSoFar = (pool: Pick<Pool, 'number'>, trades: Trade[], openUsd: number): number =>
  trades
    .filter((trade) => !isDeskTrade(trade) && trade.pool === pool.number)
    .reduce((total, { pnlUsd }) => total + pnlUsd, openUsd)

/** Why the strategy in charge has to go, or null while it may stay. */
export function whySwitch(
  pool: Pool,
  trades: Trade[],
  info: StrategyInfo,
  costPct: number,
  /** What open trades of the user have made or lost so far. */
  openByHandUsd = 0,
): { trigger: SwitchTrigger; reason: string } | null {
  // What the user won or lost by hand since then is not the strategy's doing. What was there before
  // is a part of what it started with.
  const byHandUsd = byHandSoFar(pool, trades, openByHandUsd) - (pool.byHandAtStartUsd ?? 0)
  const ownUsd = pool.equityUsd - byHandUsd
  const lostPct = (1 - ownUsd / pool.strategyStartUsd) * 100
  if (ownUsd <= pool.strategyStartUsd * (1 - RULES.switchAfterDropPct / 100))
    return {
      trigger: 'drop',
      reason: `The pool fell ${lostPct.toFixed(1)}% since ${info.name} took over.`,
    }
  const { pct, trades: count } = failureRate(pool, trades)
  const limitPct = failureLimitPct(info, costPct)
  if (pct === null || count < RULES.switchAfterTrades || pct <= limitPct) return null
  return {
    trigger: 'failures',
    reason: `${info.name} lost ${pct.toFixed(0)}% of its last ${count} trades. Its limit is ${limitPct.toFixed(0)}%.`,
  }
}

/** Few measured coins say little, so they count for little. Unknown is in the middle. */
export const ratingOf = (record: StrategyRecord | undefined): number =>
  record?.avgPct == null
    ? 0
    : record.avgPct * (record.measured / (record.measured + RULES.enoughCoins))

/**
 * What may trade next, best background result first. A strategy that failed before may come back
 * once its last coins made money, and a measured loser waits while there is anything better.
 */
export function nextStrategies(
  from: StrategyId | null,
  strategies: StrategyInfo[],
  record: StrategyRecord[],
  switches: StrategySwitch[],
): { options: StrategyId[]; isEveryoneFailing: boolean } {
  const recordOf = (id: StrategyId) => record.find(({ strategy }) => strategy === id)
  const failed = new Set(
    switches.flatMap(({ from: old, trigger }) =>
      old && (trigger === 'failures' || trigger === 'drop') ? [old] : [],
    ),
  )
  const others = strategies
    .map(({ id }) => id)
    .filter((id) => id !== from)
    .toSorted((left, right) => ratingOf(recordOf(right)) - ratingOf(recordOf(left)))
  const allowed = others.filter((id) => !failed.has(id) || (recordOf(id)?.recentAvgPct ?? -1) > 0)
  if (!allowed.length) return { options: others, isEveryoneFailing: true }
  const isLoser = (id: StrategyId) =>
    (recordOf(id)?.measured ?? 0) >= RULES.enoughCoins && ratingOf(recordOf(id)) < 0
  const better = allowed.filter((id) => !isLoser(id))
  return { options: better.length ? better : allowed, isEveryoneFailing: !better.length }
}

/** Why a strategy is next when only the numbers decided, without calling a loser a winner. */
export function describeRating(name: string, record: StrategyRecord | undefined): string {
  if (record?.avgPct == null) return `${name} has not been measured yet, so it gets its chance.`
  const { avgPct, measured } = record
  const coins = `${measured} ${measured === 1 ? 'coin' : 'coins'}`
  if (avgPct > 0)
    return `${name} made ${avgPct.toFixed(1)}% per coin on ${coins}, the best result so far.`
  const doubt = measured < RULES.enoughCoins ? ', which is too few to rule it out' : ''
  return `No strategy makes money yet. ${name} lost ${Math.abs(avgPct).toFixed(1)}% per coin on ${coins}${doubt}.`
}

/** Every pool so far with what each strategy did to it, oldest first. */
export const summariesOf = (pools: Pool[], trades: Trade[]): PoolSummary[] =>
  pools.map((pool) => {
    const own = trades.filter((trade) => trade.pool === pool.number)
    return {
      number: pool.number,
      startUsd: pool.startUsd,
      valueUsd: pool.equityUsd,
      startedAt: pool.startedAt,
      endedAt: pool.endedAt,
      byStrategy: [
        ...Map.groupBy(own, (trade) => (isDeskTrade(trade) ? trade.strategy : ('you' as const))),
      ].map(([strategy, list]) => ({
        strategy,
        trades: list.length,
        won: list.filter(({ pnlUsd }) => pnlUsd > 0).length,
        pnlUsd: list.reduce((total, { pnlUsd }) => total + pnlUsd, 0),
      })),
    }
  })

/** What went wrong, for the user. */
export function describeLoss(
  { number, startUsd, valueUsd, byStrategy }: PoolSummary,
  strategies: StrategyInfo[],
): string {
  const parts = byStrategy
    .toSorted((left, right) => left.pnlUsd - right.pnlUsd)
    .map(({ strategy, trades, won, pnlUsd }) => {
      const name =
        strategy === 'you'
          ? 'You'
          : (strategies.find(({ id }) => id === strategy)?.name ?? strategy)
      const result = `${pnlUsd < 0 ? 'lost' : 'made'} ${dollars(Math.abs(pnlUsd))}`
      return `${name} ${result} in ${trades} ${trades === 1 ? 'trade' : 'trades'}, ${won} won`
    })
  return `Pool ${number} is empty: ${dollars(valueUsd)} of ${dollars(startUsd)} is left. ${parts.join('. ')}.`
}

import type { StrategyStats } from './types.ts'

/** Wins in percent. Profitable needs the first, the loop aims for the second, real money needs the last. */
export const WIN_RATE = { profitable: 50, goal: 56, realMoney: 60 } as const
/** With fewer trades, a win rate says more about luck. */
export const ENOUGH_TRADES = 20

export type ProfitVerdict =
  'too early' | 'profitable' | 'losses too large' | 'wins too few' | 'losing'
/**
 * Whether trading makes money. Both halves count: many small wins can be lost in a few large
 * losses, and one lucky trade can hide that most of them lose.
 */
export function profitVerdict({
  trades,
  winRatePct,
  netPnlUsd,
}: Pick<StrategyStats, 'trades' | 'winRatePct' | 'netPnlUsd'>): ProfitVerdict {
  if (trades < ENOUGH_TRADES || winRatePct === null) return 'too early'
  const [winsEnough, makesMoney] = [winRatePct >= WIN_RATE.profitable, netPnlUsd > 0]
  if (winsEnough) return makesMoney ? 'profitable' : 'losses too large'
  return makesMoney ? 'wins too few' : 'losing'
}
export function describeProfit(
  stats: Pick<StrategyStats, 'trades' | 'winRatePct' | 'netPnlUsd'>,
): string {
  const won = `${(stats.winRatePct ?? 0).toFixed(0)}% of ${stats.trades} trades won`
  switch (profitVerdict(stats)) {
    case 'too early':
      return `Too early to say: ${stats.trades} of ${ENOUGH_TRADES} trades`
    case 'profitable':
      return `Profitable: ${won}, and it made money after costs`
    case 'losses too large':
      return `Not profitable: ${won}, but the losses are larger than the wins`
    case 'wins too few':
      return `Not yet: it made money, but only ${won}. It needs ${WIN_RATE.profitable}%`
    case 'losing':
      return `Not profitable: only ${won}, and it lost money`
  }
}

import type { StrategyStats, TradeStyle } from './types.ts'

/** Wins in percent. Profitable needs the first, the loop aims for the second, real money needs the last. */
export const WIN_RATE = { profitable: 50, goal: 56, realMoney: 60 } as const
/**
 * Swing and hold strategies win rarely and earn from a few large trades, so for them the win rate
 * proves nothing. They have to be this sure, in percent, that the average trade makes money.
 */
export const SURE_PCT = 95
/** With fewer trades, a win rate says more about luck. */
export const ENOUGH_TRADES = 20

export type ProfitVerdict =
  'too early' | 'profitable' | 'losses too large' | 'wins too few' | 'maybe luck' | 'losing'
type Results = Pick<StrategyStats, 'trades' | 'winRatePct' | 'netPnlUsd'> &
  Partial<Pick<StrategyStats, 'confidenceProfitablePct'>>
/**
 * Whether trading makes money. Both halves count: many small wins can be lost in a few large
 * losses, and one lucky trade can hide that most of them lose.
 */
export function profitVerdict(
  { trades, winRatePct, netPnlUsd, confidenceProfitablePct = null }: Results,
  style: TradeStyle = 'day',
): ProfitVerdict {
  if (trades < ENOUGH_TRADES || winRatePct === null) return 'too early'
  const makesMoney = netPnlUsd > 0
  if (style !== 'day')
    return !makesMoney
      ? 'losing'
      : (confidenceProfitablePct ?? 0) >= SURE_PCT
        ? 'profitable'
        : 'maybe luck'
  const winsEnough = winRatePct >= WIN_RATE.profitable
  if (winsEnough) return makesMoney ? 'profitable' : 'losses too large'
  return makesMoney ? 'wins too few' : 'losing'
}
export function describeProfit(stats: Results, style: TradeStyle = 'day'): string {
  const won = `${(stats.winRatePct ?? 0).toFixed(0)}% of ${stats.trades} trades won`
  switch (profitVerdict(stats, style)) {
    case 'too early':
      return `Too early to say: ${stats.trades} of ${ENOUGH_TRADES} trades`
    case 'profitable':
      return `Profitable: ${won}, and it made money after costs`
    case 'losses too large':
      return `Not profitable: ${won}, but the losses are larger than the wins`
    case 'wins too few':
      return `Not yet: it made money, but only ${won}. It needs ${WIN_RATE.profitable}%`
    case 'maybe luck':
      return `Not yet: it made money, but that may be luck. It has to be ${SURE_PCT}% sure`
    case 'losing':
      return `Not profitable: only ${won}, and it lost money`
  }
}

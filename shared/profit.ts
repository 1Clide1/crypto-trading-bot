import type { StrategyStats, TradeStyle } from './types.ts'

/** Wins in percent. Profitable needs the first, the loop aims for the second, real money needs the last. */
export const WIN_RATE = { profitable: 50, goal: 56, realMoney: 60 } as const
/** The same for trades that last days or longer. The user wants these to win more often. */
export const LONG_WIN_RATE = { profitable: 60, goal: 70 } as const
/**
 * A longer strategy makes few trades, so one lucky one weighs a lot. It also has to be this sure, in
 * percent, that its average trade makes money.
 */
export const SURE_PCT = 95
/** With fewer trades, a win rate says more about luck. */
export const ENOUGH_TRADES = 20

export const leastWinRate = (style: TradeStyle): number =>
  (style === 'day' ? WIN_RATE : LONG_WIN_RATE).profitable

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
  const winsEnough = winRatePct >= leastWinRate(style)
  const isSure = style === 'day' || (confidenceProfitablePct ?? 0) >= SURE_PCT
  if (winsEnough && makesMoney && !isSure) return 'maybe luck'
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
      return `Not yet: it made money, but only ${won}. It needs ${leastWinRate(style)}%`
    case 'maybe luck':
      return `Not yet: it made money, but that may be luck. It has to be ${SURE_PCT}% sure`
    case 'losing':
      return `Not profitable: only ${won}, and it lost money`
  }
}

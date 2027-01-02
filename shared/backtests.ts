/** What the numbers say about a strategy. Only prices from after it was written can prove it. */
export type Verdict = 'promising' | 'unclear' | 'losing' | 'early'
export const VERDICTS: Record<Verdict, string> = {
  promising: 'Promising',
  unclear: 'Could be luck',
  losing: 'Loses money',
  early: 'Too early',
}

/** How long a trade may last. Every strategy is tested with each. */
export const HORIZONS = {
  day: { name: 'Up to a day', days: 1 },
  week: { name: 'Up to a week', days: 7 },
  month: { name: 'Up to a month', days: 30 },
  quarter: { name: 'Up to 3 months', days: 90 },
  year: { name: 'Up to a year', days: 365 },
} as const
export type Horizon = keyof typeof HORIZONS

export interface Edge {
  trades: number
  coins: number
  days: number
  wonPct: number | null
  averageWinPct: number | null
  averageLossPct: number | null
  /** What a trade makes on average after costs, and between what it surely lies. */
  expectedPct: number | null
  lowPct: number | null
  highPct: number | null
  /** Won for every dollar that was lost. null: nothing was lost yet. */
  profitFactor: number | null
  withoutBestPct: number | null
  verdict: Verdict
}
export interface MonteCarlo {
  paths: number
  tradesPerPath: number
  startUsd: number
  /** The pool at evenly spread moments, for the worst 5%, 25%, half, 75% and 95% of all paths. */
  bands: {
    trade: number
    low: number
    lower: number
    middle: number
    upper: number
    high: number
  }[]
  samples: number[][]
  losesPct: number
  halvedPct: number
  emptyPct: number
  usualFallPct: number
  badFallPct: number
}
export interface StrategyTest extends Edge {
  strategy: string
  horizon: Horizon
  candleMinutes: number
  risk: MonteCarlo | null
  /** The same, but only trades from after the app had found the coin and not filtered it out. */
  listed: Edge
}
export type FilterVerdict = 'helps' | 'same' | 'hurts' | 'early'
export const FILTER_VERDICTS: Record<FilterVerdict, string> = {
  helps: 'The filter helps',
  same: 'No clear difference',
  hurts: 'It throws away winners',
  early: 'Too early to say',
}
/** Coins the app kept against those it filtered out, bought the same way from that moment on. */
export interface FilterTest {
  kept: Edge
  out: Edge
  /** How much more a trade in a kept coin makes, and between what that surely lies. */
  differencePct: number | null
  lowPct: number | null
  highPct: number | null
  verdict: FilterVerdict
}
export interface FilterReport {
  /** Bought the moment the app decided, and sold within hours. It tests only the filter. */
  atOnce: FilterTest
  /** All day strategies together. */
  strategies: FilterTest
  /** The same over all the history there is, also from before the app met the coin. */
  history?: FilterTest
  reasons: { reason: string; coins: number; averagePct: number | null; wonPct: number | null }[]
  /** Trades whose end was not seen, because the app no longer followed the coin. */
  unknown: number
}
/** Where the costs in the backtests come from. */
export interface CostReport {
  knownTrades: number
  knownCoins: number
  /** What a trade really cost, in the middle. null: too few to say. */
  middlePct: number | null
  /** What a coin without costs of its own is charged at least. */
  basePct: number
}
export interface BacktestRun {
  at: number
  trades: number
  coins: number
  strategies: StrategyTest[]
  costs?: CostReport
  /** Missing in runs from before filtered coins were tested. */
  filter?: FilterReport
  /** How far back the prices go that were tested. */
  days: number
}
export interface TestedCoin {
  mint: string
  symbol: string
  listedAt: number
  /** null: it was met before this was saved. */
  priority: number | null
  trades: number
  averagePct: number | null
  bestStrategy: string | null
  bestHorizon: Horizon | null
  bestPct: number | null
}
/** How far the price history of all coins was read from GeckoTerminal. */
export interface HistoryProgress {
  kept: { coins: number; read: number }
  filtered: { coins: number; read: number }
  candles: number
  /** Histories read in the last hour. */
  lastHour: number
  /** The last time the source refused, and when it was asked again. null: it never did. */
  limit: { at: number; askAgainAt: number; today: number } | null
}
export interface BacktestPage {
  history: HistoryProgress | null
  run: BacktestRun | null
  coins: TestedCoin[]
  state: 'waiting' | 'running' | 'done' | 'failed'
}

/** From this Priority on, a coin of the feed is tested. */
export const LEAST_PRIORITY = 10
/** With fewer, a picture of the risk would show more than is known. */
export const MONTE_CARLO_TRADES = 1_000

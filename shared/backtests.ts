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
export interface BacktestRun {
  at: number
  trades: number
  coins: number
  strategies: StrategyTest[]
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
export interface BacktestPage {
  run: BacktestRun | null
  coins: TestedCoin[]
  state: 'waiting' | 'running' | 'done' | 'failed'
}

/** From this Priority on, a coin of the feed is tested. */
export const LEAST_PRIORITY = 10
/** With fewer, a picture of the risk would show more than is known. */
export const MONTE_CARLO_TRADES = 1_000

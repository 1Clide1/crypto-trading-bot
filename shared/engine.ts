import type {
  AnalyticsReport,
  Candidate,
  Decision,
  EquityPoint,
  ExitDecision,
  Fill,
  FunnelResult,
  Pool,
  PoolSummary,
  Position,
  PriceTick,
  RiskVerdict,
  Score,
  Settings,
  StrategyId,
  StrategyInfo,
  Trade,
} from './types.ts'

/** What server/engine/index.ts exports as `engine`. Fetchers do I/O; everything else is pure. */
export interface Engine {
  strategies: StrategyInfo[]
  /** Trending / most-traded Solana tokens, deduplicated, normalised. */
  fetchUniverse(signal?: AbortSignal): Promise<Candidate[]>
  /** Adds RugCheck facts and pairAddress. Failure leaves those fields null, never throws. */
  enrich(c: Candidate, signal?: AbortSignal): Promise<Candidate>
  fetchPrices(mints: string[], signal?: AbortSignal): Promise<PriceTick[]>
  score(c: Candidate, s: Settings): Score
  /** Cheapest check first. `benched` = mints currently benched (skip silently). */
  funnel(cs: Candidate[], s: Settings, benched: ReadonlySet<string>, now: number): FunnelResult
  /** Facts that need enrichment (authorities, holders, risks). null = passes. */
  factCheck(c: Candidate, s: Settings, now: number): FunnelResult['rejections'][number] | null
  /** Sizing plus hard vetoes. */
  risk(a: {
    pool: Pool
    strategy: StrategyId
    candidate: Candidate
    confidence: number
    open: Position[]
    settings: Settings
    isProven: boolean
  }): RiskVerdict
  buy(a: {
    strategy: StrategyId
    candidate: Candidate
    sizeUsd: number
    confidence: number | null
    decisionId: string | null
    settings: Settings
    now: number
    id: string
  }): { position: Position; fill: Fill }
  /** Updates peak/last price. */
  mark(p: Position, tick: PriceTick): Position
  /** null = keep holding. */
  exit(p: Position, s: Settings, now: number): ExitDecision | null
  /** Returns a Trade when the position is fully closed. */
  sell(
    p: Position,
    d: ExitDecision,
    s: Settings,
    now: number,
  ): { position: Position; fill: Fill; trade: Trade | null }
  /** Value if sold now, after impact and fees. */
  liquidationValue(p: Position, s: Settings): number
  analytics(a: {
    trades: Trade[]
    decisions: Decision[]
    equity: EquityPoint[]
    settings: Settings
    pools?: PoolSummary[]
    now: number
  }): AnalyticsReport
}

/**
 * The contract between the engine (server/engine), the desk (server/desk.ts) and the UI (web).
 * Percentages are whole numbers: 12.5 means 12.5%. Money is USD. Times are epoch ms.
 * `null` means "we could not find out". It never means zero and never means fine.
 */

export type StrategyId = 'scalp' | 'pullback' | 'runner'
export type ProviderId = 'claude' | 'grok'

export interface Window {
  priceChangePct: number | null
  buyVolumeUsd: number
  sellVolumeUsd: number
  buys: number
  sells: number
  traders: number
  holderChangePct: number | null
}

/** Holder figures as shown on Axiom's coin page. null = not shown or not readable. */
export interface AxiomStats {
  top10Pct: number | null
  devPct: number | null
  snipersPct: number | null
  insidersPct: number | null
  bundlersPct: number | null
  lpBurnedPct: number | null
  mcapUsd: number | null
  liquidityUsd: number | null
}

export type CoinSource = 'pulse' | 'trending' | 'both'

export interface Candidate {
  axiom?: AxiomStats | null
  mint: string
  symbol: string
  name: string
  icon: string | null
  pairAddress: string | null
  priceUsd: number
  mcapUsd: number
  liquidityUsd: number
  holderCount: number | null
  ageMinutes: number | null
  m5: Window
  h1: Window
  h6: Window
  h24: Window
  organicScore: number | null
  topHoldersPct: number | null
  devPct: number | null
  /** Share of supply bought by bundled wallets. Only Axiom shows this; null until read there. */
  bundlerPct: number | null
  /** RugCheck's count of linked insider wallets. Related to bundling, but not the same number. */
  insiderWallets: number | null
  mintAuthorityDisabled: boolean | null
  freezeAuthorityDisabled: boolean | null
  lpLockedPct: number | null
  rugRisks: string[]
  fetchedAt: number
}

export interface ScorePart {
  key: string
  label: string
  points: number
  max: number
  detail: string
}
export interface Score {
  total: number
  parts: ScorePart[]
}

export interface Rejection {
  mint: string
  symbol: string
  stage: 'free' | 'facts' | 'signal' | 'judges' | 'risk'
  check: string
  detail: string
  benchMinutes: number
  at: number
}
export interface ScoredCandidate {
  candidate: Candidate
  score: Score
  signals: EntrySignal[]
}
export interface FunnelResult {
  survivors: ScoredCandidate[]
  rejections: Rejection[]
}

export interface EntrySignal {
  strategy: StrategyId
  enter: boolean
  strength: number
  reason: string
}

export interface ExitPlan {
  /** Positive numbers. stopPct 10 sells everything at -10%. */
  stopPct: number
  takeProfits: { atPct: number; sellFraction: number }[]
  /** Once peak gain passes armPct, sell if price falls trailPct from the peak. */
  trail: { armPct: number; trailPct: number } | null
  maxHoldMinutes: number
}

export interface StrategyInfo {
  id: StrategyId
  name: string
  summary: string
  exit: ExitPlan
}

export interface Position {
  /** What buying and selling this coin really costs, from live quotes. */
  roundTripPct?: number
  id: string
  strategy: StrategyId
  mint: string
  symbol: string
  icon: string | null
  pairAddress: string | null
  openedAt: number
  /** Effective price per token including price impact, before fees. */
  entryPrice: number
  /** USD spent including fees. */
  costUsd: number
  tokens: number
  tokensRemaining: number
  /** USD received so far from partial sells, after fees. */
  realizedUsd: number
  feesUsd: number
  peakPrice: number
  lastPrice: number
  lastPriceAt: number
  takeProfitsHit: number
  liquidityUsd: number
  /** Combined judge probability at entry, 0..1; null if judges did not run. */
  confidence: number | null
  decisionId: string | null
  /** Who wanted this trade: the strategy's own rule, the agents' pick, or both. */
  pickedBy?: PickedBy
  /** Market cap at the moment of buying. */
  entryMcapUsd?: number
}
/** Results grouped by the coin's market cap when it was bought. */
export interface CapBand {
  label: string
  minUsd: number
  /** null = no upper limit. */
  maxUsd: number | null
  trades: number
  winRatePct: number | null
  avgPnlPct: number | null
  netPnlUsd: number
}
export type PickedBy = 'rule' | 'agents' | 'both'

export type ExitReason =
  | 'stop'
  | 'take-profit'
  | 'trail'
  | 'time'
  | 'stale-data'
  | 'usage-limit'
  | 'manual'
  | 'kill-switch'
  | 'daily-loss'
  | 'shutdown'
  | 'agent'
export interface ExitDecision {
  sellFraction: number
  reason: ExitReason
  detail: string
}

export interface Fill {
  side: 'buy' | 'sell'
  price: number
  tokens: number
  grossUsd: number
  netUsd: number
  feeUsd: number
  impactPct: number
  at: number
}

export interface Trade {
  id: string
  strategy: StrategyId
  mint: string
  symbol: string
  openedAt: number
  closedAt: number
  costUsd: number
  proceedsUsd: number
  pnlUsd: number
  pnlPct: number
  feesUsd: number
  exitReason: ExitReason
  confidence: number | null
  pickedBy?: PickedBy
  /** Market cap at the moment of buying. */
  entryMcapUsd?: number
}

export interface PriceTick {
  mint: string
  priceUsd: number
  liquidityUsd: number | null
  at: number
}

export interface Account {
  strategy: StrategyId
  startUsd: number
  cashUsd: number
  dayStartEquityUsd: number
  equityUsd: number
}
export interface RiskVerdict {
  ok: boolean
  sizeUsd: number
  veto: string | null
  detail: string
}

/** The filters agents may adjust. Stops, sizes, loss limits and confidence are not among them. */
export type SearchSettings = Pick<
  Settings,
  | 'minMcapUsd'
  | 'maxMcapUsd'
  | 'minLiquidityUsd'
  | 'maxTopHoldersPct'
  | 'maxBundlerPct'
  | 'minScore'
  | 'scanSeconds'
>
export interface Tuning {
  provider: ProviderId
  changes: Partial<SearchSettings>
  reason: string
  at: number
}

export interface Settings {
  /** Let agents adjust the search filters within safe ranges. */
  agentTuning: boolean
  /** Let agents steer the Axiom window: tabs, scrolling, opening coins. */
  agentPilot: boolean
  pilotSeconds: number
  /** Start the agents by themselves once a model and Axiom are both signed in. */
  autoStart: boolean
  coinSource: CoinSource
  browserId: string | null
  bankPerStrategyUsd: number
  /** Percent of the bank lost if a stop fills exactly at its level. */
  riskPerTradePct: number
  maxPositionPct: number
  dailyLossLimitPct: number
  /** Never more than this. A strategy may use a tighter stop, never a wider one. */
  hardStopPct: number
  minMcapUsd: number
  maxMcapUsd: number
  minLiquidityUsd: number
  maxTopHoldersPct: number
  maxBundlerPct: number
  minScore: number
  minConfidence: number
  scanSeconds: number
  /** 0 = automatic: one agent per model, more only when they disagree or the call is close. */
  agentsPerProvider: number
  claudeModel: string
  grokModel: string
  usageWarnPct: number
  usageStopPct: number
  grokDailyTokenBudget: number
  feePct: number
  fixedFeeUsd: number
}

export const DEFAULT_SETTINGS: Settings = {
  agentTuning: true,
  agentPilot: true,
  pilotSeconds: 30,
  autoStart: true,
  coinSource: 'both',
  browserId: null,
  bankPerStrategyUsd: 100,
  riskPerTradePct: 1,
  maxPositionPct: 10,
  dailyLossLimitPct: 5,
  hardStopPct: 10,
  minMcapUsd: 1_000_000,
  maxMcapUsd: 500_000_000,
  minLiquidityUsd: 75_000,
  maxTopHoldersPct: 35,
  maxBundlerPct: 15,
  minScore: 60,
  minConfidence: 0.6,
  scanSeconds: 60,
  agentsPerProvider: 0,
  claudeModel: 'haiku',
  grokModel: 'grok-4.7',
  usageWarnPct: 75,
  usageStopPct: 90,
  grokDailyTokenBudget: 2_000_000,
  feePct: 0.5,
  fixedFeeUsd: 0.065,
}

/** One judge's typed answers about one coin. Probabilities 0..1. */
export interface JudgeAnswer {
  provider: ProviderId
  seat: string
  model: string
  /** P(price rises at least 10% before it falls 10%). This is the number we calibrate. */
  pUpFirst: number
  pMoveAlreadySpent: number
  pManipulated: number
  /** Which strategy this judge thinks suits the coin right now. */
  bestStrategy: StrategyId | 'none'
  note: string
  latencyMs: number
  tokens: number
}
export interface JudgeFailure {
  provider: ProviderId
  seat: string
  error: string
  latencyMs: number
}

export interface Decision {
  id: string
  at: number
  mint: string
  symbol: string
  priceUsd: number
  score: number
  answers: JudgeAnswer[]
  failures: JudgeFailure[]
  confidence: number | null
  action: 'buy' | 'skip'
  reason: string
  strategies: StrategyId[]
  /** Filled in later: did it go +10% before -10%? null while pending, or if neither happened in 60 min. */
  outcome: boolean | null
  resolvedAt: number | null
}

export interface EquityPoint {
  at: number
  strategy: StrategyId
  equityUsd: number
}

export interface StrategyStats {
  strategy: StrategyId
  trades: number
  wins: number
  losses: number
  winRatePct: number | null
  netPnlUsd: number
  avgPnlPct: number | null
  avgWinPct: number | null
  avgLossPct: number | null
  /** Gross wins / gross losses. null when there are no losses yet. */
  profitFactor: number | null
  maxDrawdownPct: number
  avgHoldMinutes: number | null
  feesUsd: number
  /** 0..100. Confidence that the true average trade is profitable after fees. null under 20 trades. */
  confidenceProfitablePct: number | null
  byExit: { reason: ExitReason; count: number; pnlUsd: number }[]
}
export interface CalibrationBucket {
  from: number
  to: number
  count: number
  avgPredicted: number
  actualRate: number
}
export interface JudgeStats {
  provider: ProviderId
  resolved: number
  brier: number | null
  buckets: CalibrationBucket[]
}
export interface ReadinessCheck {
  key: string
  label: string
  passed: boolean
  detail: string
}
export interface Readiness {
  strategy: StrategyId | null
  ready: boolean
  checks: ReadinessCheck[]
}
export interface AnalyticsReport {
  generatedAt: number
  strategies: StrategyStats[]
  best: StrategyId | null
  judges: JudgeStats[]
  equity: EquityPoint[]
  readiness: Readiness
  capBands: CapBand[]
}

/** Where the balance could go if results stay as they are. Empty until there are enough trades. */
export interface Projection {
  strategy: StrategyId
  trades: number
  tradesNeeded: number
  tradesPerDay: number | null
  /** null while the average trade loses money. */
  daysToDouble: number | null
  balances: { days: number; lowUsd: number; middleUsd: number; highUsd: number }[]
}
export type DeskReport = AnalyticsReport & { projections: Projection[] }

/** What one agent is doing now, and the last thing it concluded. */
export interface AgentActivity {
  provider: ProviderId
  seat: string
  thinkingAbout: string[]
  said: { symbol: string; text: string; pUpFirst: number; at: number } | null
  problem: string | null
}

/** Progress of signing in to one model. */
export interface SignIn {
  waiting: boolean
  /** The provider's own sign-in page, in case the browser did not open it. */
  url: string | null
  error: string | null
  check: 'testing' | { ok: boolean; detail: string } | null
}

export interface FeedCoin {
  mint: string
  symbol: string
  name: string
  priceUsd: number
  /** Change since the previous refresh. */
  tickPct: number | null
  change5mPct: number | null
  change1hPct: number | null
  mcapUsd: number
  liquidityUsd: number
  buys: number
  sells: number
}
export type TerminalTab = 'Rising' | 'Busiest' | 'New'
export interface Bar {
  time: number
  open: number
  high: number
  low: number
  close: number
}
export interface TerminalCoin {
  details: Candidate
  bars: Bar[]
  barsAt: number
}
/** What the app's own trading screen shows. */
export interface TerminalState {
  page: 'feed' | 'coin'
  tab: TerminalTab
  /** First visible row of the feed. */
  scroll: number
  coin: TerminalCoin | null
  /** What the agents' hand is on, by name. */
  pointer: { target: string; at: number } | null
}
/** A coin bought with real money. Amounts are in the coin's smallest unit, as text. */
export interface LiveHolding {
  positionId: string
  mint: string
  symbol: string
  tokens: string
  costUsd: number
  costSol: number
  receivedUsd: number
  receivedSol: number
  openedAt: number
  signature: string
}
export interface LiveTrade {
  mint: string
  symbol: string
  costUsd: number
  resultUsd: number
  resultSol: number
  closedAt: number
  /** Empty when the buy was only found in the wallet afterwards. */
  buySignature: string
  signature: string | null
}
export interface LiveLimits {
  strategy: StrategyId
  tradeUsd: number
  maxLossUsd: number
}
export interface LiveState {
  address: string | null
  balanceSol: number | null
  enabled: boolean
  limits: LiveLimits | null
  resultUsd: number
  holdings: LiveHolding[]
  trades: LiveTrade[]
  problem: string | null
}
export interface MarketFeed {
  at: number | null
  coins: FeedCoin[]
  error: string | null
}

/** One command an agent gave the browser script, and what came of it. */
export interface PilotStep {
  at: number
  provider: ProviderId
  text: string
  reason: string
  result: string
}
/** Where the script's mouse is, as fractions of the Axiom view. */
export interface Pointer {
  x: number
  y: number
  at: number
}

export interface ConnectionCheck {
  key: string
  label: string
  status: 'waiting' | 'running' | 'pass' | 'warn' | 'fail'
  detail: string
}
export interface ConnectionTest {
  running: boolean
  finishedAt: number | null
  checks: ConnectionCheck[]
  /** The lines of Axiom's page around the stats, to help fix a misread. No account details. */
  report: string | null
}

export type UsageLevel = 'ok' | 'warn' | 'stop' | 'unknown' | 'off'
export interface ProviderUsage {
  provider: ProviderId
  configured: boolean
  via: string
  level: UsageLevel
  /** Every limit the provider reports, not just the tightest one. */
  windows: { label: string; usedPct: number; resetsAt: number }[]
  usedPct: number | null
  windowLabel: string | null
  resetsAt: number | null
  /** At the current pace, when usage reaches the stop level. */
  projectedStopAt: number | null
  calls: number
  tokens: number
  lastLatencyMs: number | null
  lastError: string | null
  /** Seats this provider can sustain until its window resets, at the measured pace. */
  sustainableSeats: number | null
}

/** Which models the desk is using. When one runs low the desk moves to the one with more left. */
export interface Routing {
  active: ProviderId[]
  preferred: ProviderId | null
  detail: string
}

export interface BrowserInfo {
  id: string
  name: string
  engine: 'chromium' | 'firefox'
  path: string
}
/** signing-in: an ordinary window is open for the user, which the app cannot see into. */
export type AxiomState =
  'closed' | 'opening' | 'signing-in' | 'waiting-for-sign-in' | 'signed-in' | 'error'
export type DeskMode =
  'idle' | 'handed-over' | 'scanning' | 'judging' | 'holding' | 'paused' | 'halted'

export interface FeedEvent {
  id: number
  at: number
  who: 'desk' | 'claude' | 'grok' | 'risk' | 'broker' | 'browser'
  level: 'info' | 'good' | 'bad' | 'warn'
  text: string
  mint?: string
}

export interface DeskSnapshot {
  mode: DeskMode
  modeDetail: string
  running: boolean
  /** Running on public data only, without an Axiom window. */
  practice: boolean
  /** Who controls the Axiom window. While it is the user, the agents do nothing except run stops. */
  control: 'agents' | 'user'
  /** Study mode: watch only this coin. */
  study: { mint: string; symbol: string } | null
  pausedUntil: number | null
  axiom: { state: AxiomState; detail: string; url: string | null; browserId: string | null }
  browsers: (BrowserInfo & { attachCommand: string })[]
  attachPort: number
  usage: ProviderUsage[]
  routing: Routing
  agents: AgentActivity[]
  connection: ConnectionTest
  pilotSteps: PilotStep[]
  pointer: Pointer | null
  marketFeed: MarketFeed
  terminal: TerminalState
  live: LiveState
  /** The agents' current adjustments to the user's settings. */
  tuning: Tuning | null
  signIns: Record<ProviderId, SignIn>
  accounts: Account[]
  positions: Position[]
  candidates: ScoredCandidate[]
  rejections: Rejection[]
  scannedTotal: number
  decisions: Decision[]
  trades: Trade[]
  feed: FeedEvent[]
  strategies: StrategyInfo[]
  settings: Settings
  lastScanAt: number | null
  nextScanAt: number | null
}

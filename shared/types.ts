/**
 * The contract between the engine (server/engine), the desk (server/desk.ts) and the UI (web).
 * Percentages are whole numbers: 12.5 means 12.5%. Money is USD. Times are epoch ms.
 * `null` means "we could not find out". It never means zero and never means fine.
 */

import type { WalletInterest } from './wallets.ts'
import type { ChartRange } from './chartRanges.ts'
import type { LookReason, LookResult } from './looks.ts'
import type { LocalState } from './localModels.ts'
import type { CoinEarnings, MarketMood } from './market.ts'

import type { TradeQuestion } from './tradeQuestion.ts'
export const PAPER_IDS = [
  'reclaim',
  'average',
  'breakout',
  'crash',
  'swing',
  'trend',
  'range',
  'snapback',
  'fifty',
  'hold',
] as const
export type PaperId = (typeof PAPER_IDS)[number]
export const isPaperId = (id: StrategyId): id is PaperId => PAPER_IDS.some((own) => own === id)
export type StrategyId = 'scalp' | 'pullback' | 'runner' | 'rebound' | PaperId
/** local: a model on this computer. */
export type ProviderId = 'claude' | 'grok' | 'openai' | 'gemini' | 'local'
/** Whose word counts when real money is in it, for buying, for selling early and for being ready. */
export const countsForRealMoney = (provider: ProviderId): boolean =>
  provider === 'claude' || provider === 'grok'

export interface Window {
  priceChangePct: number | null
  buyVolumeUsd: number
  sellVolumeUsd: number
  buys: number
  sells: number
  traders: number
  holderChangePct: number | null
}

export interface Candidate {
  paperSignal?: PaperId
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
  /** RugCheck's count of linked insider wallets. */
  insiderWallets: number | null
  /** Share of the coin that linked wallets hold now, read from Solana. */
  bundledPct: number | null
  /** The latest scan for linked wallets. Missing: not scanned yet. */
  bundlers?: BundlerCheck
  /** Missing: not known, which is not the same as on no exchange. */
  listings?: CoinListings
  /** Missing: no project with known income uses this coin. */
  earnings?: CoinEarnings
  /** What tracked wallets do with it. Missing: none of them was seen with it. */
  wallets?: WalletInterest
  /** Jupiter's own label for where the coin was created. null: it has none, usually an older coin. */
  launchpad: string | null
  /** Our name for the launchpad, from the label or confirmed on Solana. null: not known. */
  launchpadId: string | null
  /** What the coin itself takes from every transfer. null: not read yet. */
  transferFeePct?: number | null
  /** When it left its bonding curve for a normal pool. Missing: it did not, or it is not known. */
  graduatedAt?: number
  /** Missing: not checked yet. */
  earlyRise?: EarlyRise
  mintAuthorityDisabled: boolean | null
  freezeAuthorityDisabled: boolean | null
  lpLockedPct: number | null
  /** The warnings RugCheck gives. null: its report was not read. */
  rugRisks: string[] | null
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
  /** How close the coin is to what this strategy asks, 0 to 100. 100: it wants to buy. */
  closePct: number
  strength: number
  reason: string
}

export interface ExitPlan {
  stakeOutPct?: number
  stakeProfitPct?: number
  afterStakeTrailPct?: number
  /** Positive numbers. stopPct 10 sells everything at -10%. */
  stopPct: number
  takeProfits: { atPct: number; sellFraction: number }[]
  /** Once peak gain passes armPct, sell if price falls trailPct from the peak. */
  trail: { armPct: number; trailPct: number } | null
  maxHoldMinutes: number
}

/** How long a trade is meant to last: within a day, some days or weeks, or as long as the trend is up. */
export type TradeStyle = 'day' | 'swing' | 'hold'
/** A better way of selling that the learning loop found, and that also won on prices from after it. */
export interface Adopted {
  strategy: StrategyId
  exit: ExitPlan
  since: number
  why: string
}
export interface StrategyInfo {
  id: StrategyId
  style: TradeStyle
  name: string
  summary: string
  exit: ExitPlan
  /** Missing: it sells as its author wrote it. */
  changed?: Pick<Adopted, 'since' | 'why'>
}

/** What a trade may bring, after costs, from similar coins that were followed. */
export interface TradeProjection {
  /** The first target, and how many reached it before the stop or the time limit. */
  targetPct: number
  targetFirstPct: number | null
  /** Eight in ten results lie between low and high. The middle is the average. */
  lowPct: number
  middlePct: number
  highPct: number
  /** How many coins, and what they have in common with this one. */
  basedOn: number
  alike: string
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
  /** The lowest price seen since buying. Missing on trades from before it was tracked. */
  lowPrice?: number
  lastPrice: number
  lastPriceAt: number
  /** How long the app has asked for a price without getting one. Time it was off does not count. */
  silentMs?: number
  /** The last reading said the pool was nearly empty. Believed only when the next one agrees. */
  doubtsLiquidity?: true
  takeProfitsHit: number
  liquidityUsd: number
  /** Combined judge probability at entry, 0..1; null if judges did not run. */
  confidence: number | null
  decisionId: string | null
  /** Who wanted this trade: the strategy's own rule, the agents' pick, or both. */
  pickedBy?: PickedBy
  /** Market cap at the moment of buying. */
  entryMcapUsd?: number
  launchpadId?: string
  /** Bought by a strategy that is not proven yet, at half size. Never copied with real money. */
  isPractice?: boolean
  /** Under 100: it only nearly met the rules when it was bought. */
  fitPct?: number
  /** The number of the pool that paid for it. */
  pool?: number
  /** How it is sold, when the learning loop had changed that. It keeps this until it is closed. */
  exitPlan?: ExitPlan
  /** What similar coins had made when it was bought. Missing: there were too few. */
  projection?: TradeProjection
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
export type PickedBy = 'rule' | 'agents' | 'both' | 'user'
/** What the user bought says nothing about a strategy or a model. */
export const isDeskTrade = ({ pickedBy }: { pickedBy?: PickedBy }): boolean => pickedBy !== 'user'
/** Bought by the desk, on a coin that met every rule. Only these show how good a strategy is. */
export const isByTheRules = (trade: { pickedBy?: PickedBy; fitPct?: number }): boolean =>
  isDeskTrade(trade) && (trade.fitPct ?? 100) >= 100

export type ExitReason =
  | 'strategy'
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
  isPractice?: boolean
  /** Under 100: it only nearly met the rules when it was bought. */
  fitPct?: number
  /** The number of the pool that paid for it. */
  pool?: number
  projection?: TradeProjection
}

export interface PriceTick {
  mint: string
  priceUsd: number
  liquidityUsd: number | null
  at: number
}

/** The one paper balance. One strategy at a time trades it. */
export interface Pool {
  /** Counts up. A new pool starts only when the one before is empty, or the user starts again. */
  number: number
  strategy: StrategyId
  startUsd: number
  cashUsd: number
  /** Cash, plus what the open trades would bring in now. */
  equityUsd: number
  peakUsd: number
  dayStartEquityUsd: number
  /** The midnight the daily loss limit counts from. */
  dayStartedAt: number
  startedAt: number
  /** When it was empty. null: this is the pool in use. */
  endedAt: number | null
  /** When the strategy in charge took over, and what the pool was worth then. */
  strategySince: number
  strategyStartUsd: number
  /** What the user had won or lost by hand in this pool by then. */
  byHandAtStartUsd?: number
}
/** What a pool came to, and what each strategy did to it. */
export interface PoolSummary extends Pick<Pool, 'number' | 'startUsd' | 'startedAt' | 'endedAt'> {
  valueUsd: number
  /** you: what the user bought by hand. */
  byStrategy: { strategy: StrategyId | 'you'; trades: number; won: number; pnlUsd: number }[]
}
/** start: the first pool. refill: the pool before was empty. */
export type SwitchTrigger = 'start' | 'refill' | 'backtest' | 'failures' | 'drop'
export interface StrategySwitch {
  id: string
  pool: number
  at: number
  from: StrategyId | null
  to: StrategyId
  trigger: SwitchTrigger
  reason: string
  /** code: only the numbers decided. */
  chosenBy: ProviderId | 'code'
  poolUsd: number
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
  | 'maxBundledPct'
  | 'minScore'
  | 'scanSeconds'
>
/** What the agents changed about the feed: the order and the filters. */
export interface Tuning extends FeedPlan {
  provider: ProviderId
  changes: Partial<SearchSettings>
  reason: string
  at: number
}

export type LaunchpadAccess = 'off' | 'test' | 'full'
/** Where a coin was created, as confirmed on Solana. launchpadId null: it could not be confirmed. */
/**
 * jumped: worth $1M about an hour after it was made, which the user counts as a scam. old: made so
 * long ago that its first hours cannot be read any more.
 */
export type EarlyRise = 'unchecked' | 'fine' | 'jumped' | 'old'
export interface EarlyRiseRecord {
  mint: string
  symbol: string
  bornAt: number
  verdict: 'fine' | 'jumped'
  /** The most it was worth at the end of any five minutes in that time. */
  peakUsd: number
  checkedAt: number
}
/** The exchanges that trade a coin, found by its address. */
export interface CoinListings {
  mint: string
  symbol: string
  checkedAt: number
  on: {
    exchange: string
    firstSeenAt: number
    /** When it was gone at the latest look. It is kept, so that coming back does not look new. */
    goneAt: number | null
    /** It was not there at an earlier look. Otherwise its real age is not known. */
    isNew: boolean
  }[]
}
/** Wallets that sent a coin to each other, so one person probably runs them. */
export interface LinkedGroup {
  wallets: number
  heldPct: number
}
/** One look at how much of a coin probably linked wallets hold. null: it could not be measured. */
export interface BundlerCheck {
  id: string
  mint: string
  symbol: string
  at: number
  wallets: number | null
  /** The largest holder first. */
  groups: LinkedGroup[] | null
  heldPct: number | null
  /** Bought together within about a second of the coin being made. */
  launchBoughtPct: number | null
  /** Since the look before. null: this is the first. */
  direction: 'buying' | 'selling' | 'steady' | null
  problem: string | null
}
export interface CoinOrigin {
  mint: string
  symbol: string
  launchpadId: string | null
  checkedAt: number
  transferFeePct: number | null
}

export interface Settings {
  /** Which models may be used. Off: never asked, and its agents leave the screen. */
  providers: Record<ProviderId, boolean>
  /** Which launchpads are on. Only the user changes this. What is not listed is off. */
  launchpads: Record<string, LaunchpadAccess>
  /** Let agents adjust the search filters within safe ranges. */
  agentTuning: boolean
  /** Allow paper buys below the usual confidence until each strategy has enough results. */
  practiceBuys: boolean
  /** Let agents work the trading screen: scrolling, opening coins, choosing what to buy. */
  /** bot: models choose the coins, code buys and sells by the rules. ai: models decide every trade. */
  trader: 'bot' | 'ai'
  agentPilot: boolean
  pilotSeconds: number
  /** Start the agents by themselves once a model is signed in. */
  autoStart: boolean
  /** False until the tour of the first start ended or was skipped. Nothing trades before that. */
  hasSeenGuide: boolean
  /** When the user started the trial of two weeks. null: not yet. */
  trialStartedAt: number | null
  /** What a new pool starts with. */
  poolStartUsd: number
  /** Percent of the bank lost if a stop fills exactly at its level. */
  riskPerTradePct: number
  /** The most of the pool in one coin. */
  maxCoinPct: number
  maxOpenCoins: number
  dailyLossLimitPct: number
  /** Never more than this. A strategy may use a tighter stop, never a wider one. */
  hardStopPct: number
  minMcapUsd: number
  maxMcapUsd: number
  minLiquidityUsd: number
  maxTopHoldersPct: number
  /** The most that wallets linked to each other may hold together. */
  maxBundledPct: number
  minScore: number
  minConfidence: number
  scanSeconds: number
  /** 0 = automatic: one agent per model, more only when they disagree or the call is close. */
  agentsPerProvider: number
  /** For simple work: moving through the screen, and running the feed. */
  claudeModel: string
  /** For judging coins and choosing strategies. */
  claudeJudgeModel: string
  /** The app moves to the size that is worth its price. Off as soon as the user chooses one. */
  claudeJudgeAuto: boolean
  grokModel: string
  chatGptModel: string
  geminiModel: string
  /** The program that runs models on this computer. Empty: not set. */
  localEngine: string
  /** Where models are looked for, besides the folder of this app. */
  localFolders: string[]
  localModel: string | null
  /** The app takes the one that does best. Off as soon as the user chooses one. */
  localModelAuto: boolean
  /** What the user keeps an eye on. */
  savedCoins: SavedCoin[]
  /** Public Telegram channels that name the wallets of traders. */
  walletChannels: string[]
  /** The most a buy may cost more than the price that was seen. */
  maxSlippagePct: number
  usageWarnPct: number
  usageStopPct: number
  grokDailyTokenBudget: number
  feePct: number
  fixedFeeUsd: number
}

export const DEFAULT_SETTINGS: Settings = {
  providers: { claude: true, grok: true, openai: false, gemini: false, local: false },
  launchpads: {
    'pump-fun': 'full',
    bags: 'full',
    stonkfun: 'full',
    letsbonk: 'test',
    'met-dbc': 'test',
  },
  agentTuning: true,
  practiceBuys: true,
  trader: 'bot',
  agentPilot: true,
  pilotSeconds: 30,
  autoStart: true,
  hasSeenGuide: false,
  trialStartedAt: null,
  poolStartUsd: 100,
  riskPerTradePct: 1,
  maxCoinPct: 25,
  maxOpenCoins: 3,
  dailyLossLimitPct: 5,
  hardStopPct: 10,
  minMcapUsd: 1_000_000,
  maxMcapUsd: 500_000_000,
  minLiquidityUsd: 75_000,
  maxTopHoldersPct: 35,
  maxBundledPct: 25,
  minScore: 60,
  minConfidence: 0.6,
  scanSeconds: 60,
  agentsPerProvider: 0,
  claudeModel: 'haiku',
  // Stronger, and used until the comparison proves that a smaller one is as good and as fast.
  claudeJudgeModel: 'sonnet',
  claudeJudgeAuto: true,
  grokModel: 'grok-4.6',
  chatGptModel: 'gpt-6.3-astra',
  geminiModel: 'gemini-3.5-flash-lite',
  localEngine: '',
  localFolders: [],
  localModel: null,
  localModelAuto: true,
  savedCoins: [],
  walletChannels: ['KOLWalletAlert'],
  maxSlippagePct: 1,
  usageWarnPct: 95,
  usageStopPct: 98,
  grokDailyTokenBudget: 2_000_000,
  feePct: 0.5,
  fixedFeeUsd: 0.03,
}

/** One judge's typed answers about one coin. Probabilities 0..1. */
export interface JudgeAnswer {
  provider: ProviderId
  seat: string
  model: string
  /** P(the target comes before the stop), as in the question. This is the number we calibrate. */
  pUpFirst: number
  pMoveAlreadySpent: number
  pManipulated: number
  /** Which strategy this judge thinks suits the coin right now. */
  bestStrategy: StrategyId | 'none'
  note: string
  latencyMs: number
  tokens: number
  /** What the desk had measured, as the model read it before the question. */
  briefing?: string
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
  /** What the models were asked. Missing: the usual question. */
  question?: TradeQuestion
  /** Filled in later: did the target come before the stop? null while pending, or when neither came in time. */
  outcome: boolean | null
  resolvedAt: number | null
}

export interface EquityPoint {
  at: number
  /** The number of the pool. */
  pool: number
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
  /**
   * What the better of two guesses would have scored on the same questions: the odds of pure chance,
   * or the share that really came true.
   */
  guessing: number | null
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
  forecasts: ForecastCheck
}
/** What trades were expected to bring, next to what they brought. null: too few to tell. */
export interface ForecastCheck {
  trades: number
  /** Good when it is near 80, because eight in ten results should lie between low and high. */
  withinPct: number | null
  expectedPct: number | null
  realPct: number | null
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
  /** needed: the odds from which the desk may buy. */
  said: { symbol: string; text: string; pUpFirst: number; needed: number; at: number } | null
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
  priceAt?: number
  mint: string
  symbol: string
  name: string
  icon: string | null
  priceUsd: number
  /** Change since the previous refresh. */
  tickPct: number | null
  change5mPct: number | null
  change1hPct: number | null
  change24hPct: number | null
  mcapUsd: number
  holderCount: number | null
  topHoldersPct: number | null
  /** What linked wallets hold together. null: not checked yet. */
  bundledPct: number | null
  bundlers: BundlerCheck | null
  /** null: not known. */
  listings: CoinListings | null
  earnings: CoinEarnings | null
  wallets: WalletInterest | null
  /** About what buying and selling costs. An estimate until a live quote is asked for. */
  aboutCostPct: number | null
  liquidityUsd: number
  buys: number
  sells: number
  launchpad: string | null
  launchpadId: string | null
  /** On a launchpad that is only being tested: never bought with the pool or real money. */
  isTest: boolean
  earlyRise: EarlyRise
  /** 0 to 100. The feed is sorted by it. */
  priority: number
  status: FeedStatus
  fitPct: number
  why: string
}
/**
 * ready: a strategy wants to buy it now. done: not available again, or not for a while. small: under
 * $1M, so it is only shown.
 */
/** close: it nearly meets the rules, so it may be bought on paper to learn from. */
export type FeedStatus = 'ready' | 'close' | 'waiting' | 'done' | 'small'
export interface TraderRecord {
  trades: number
  avgPct: number | null
  wonPct: number | null
}
/** Who trades better, measured on the same coins without money. */
export interface Traders {
  /** Coins that a model chose out of the feed, bought once the rules wanted them. */
  bot: TraderRecord
  /** Coins the models said yes to when asked about the trade itself. */
  ai: TraderRecord
  /** On how many coins both can be compared. */
  asked: number
  verdict: 'needs more data' | 'bot' | 'ai'
  why: string
}
export interface RankedCoin {
  coin: Candidate
  status: FeedStatus
  /** How close it is to the rules of the strategies the feed looks for, 0 to 100. */
  fitPct: number
  /** Strategies that want to buy it, even if the desk already has or recently turned it down. */
  wantedBy: StrategyId[]
  isTest: boolean
  priority: number
  why: string
}
export type FeedTrait =
  'rising' | 'buyers' | 'organic' | 'holders' | 'size' | 'liquidity' | 'safety'
/** What the agents want at the top of the feed. It changes the order, never the safety limits. */
export interface FeedPlan {
  style: StrategyId | 'any'
  prefer: FeedTrait[]
  /** Coins from this launchpad come first. null: all count the same. */
  launchpad: string | null
}
/** One coin followed with a strategy's own rules, without using any balance. */
export interface Tryout {
  id: string
  strategy: StrategyId
  mint: string
  at: number
  priceUsd: number
  /** missed: prices were not available the whole time. */
  status: 'open' | 'done' | 'missed'
  position: Position | null
  resultPct: number | null
  /** Whether it gained 10% before it lost 10%, within an hour. */
  upFirst: 'pending' | 'yes' | 'no' | 'neither'
  launchpad?: string | null
  bundledPct?: number | null
  /** On how many exchanges it was, and how long ago the newest known one came. */
  listings?: number | null
  newestListingDays?: number | null
  /** The best gain before the stop or the time limit, and where the price stood then. */
  /** When its price was last seen. */
  checkedAt?: number
  peakPct?: number
  endPct?: number | null
  /** A model picked it out of the feed by itself. Missing: the rule of the strategy wanted it. */
  pick?: PickInfo
  /** How it is sold, when the learning loop had changed that. Missing: as its author wrote it. */
  exitPlan?: ExitPlan
}
export interface PickInfo {
  provider: ProviderId
  model: string
  /** Its priority in the feed at that moment, and how many coins it was compared with. */
  priority: number
  among: number
}
/** What coins made that models picked by themselves, and how high a coin has to stand for that. */
export interface PickSummary extends GroupRecord {
  bar: number
}
/** What selling everything at one target would have made on average, after costs. */
export interface TargetRecord {
  strategy: StrategyId
  coins: number
  results: { atPct: number; avgPct: number; reachedPct: number }[]
}
/** Followed coins that have something in common, and what they made after costs. */
export interface GroupRecord {
  label: string
  measured: number
  following: number
  avgPct: number | null
  wonPct: number | null
}
export interface OriginRecord {
  launchpads: GroupRecord[]
  bundles: GroupRecord[]
  listings: GroupRecord[]
  newListings: GroupRecord[]
}
/** What a strategy makes on every coin it wants, bought or not, after costs. */
export interface StrategyRecord {
  strategy: StrategyId
  measured: number
  following: number
  missed: number
  avgPct: number | null
  wonPct: number | null
  /** Of the last 20 coins. null while there are fewer. */
  recentAvgPct: number | null
  /** Coins that gained or lost 10% within an hour. */
  graded: number
  gainedFirstPct: number | null
  /** Chance of gaining 10% first, from the graded coins. Close to even while there are few. */
  startingOdds: number
  /** Coins that reached the first target or the stop of the strategy itself, in time. */
  targetGraded: number
  reachedTargetPct: number | null
  /** Chance of the first target, from those coins. Close to pure chance while there are few. */
  targetOdds: number
}
export type PickGroup = 'ready' | 'top' | 'rest'
/** The figures a coin had when it was listed, to find out later which ones matter. */
export interface PickFacts {
  m5Pct: number | null
  h1Pct: number | null
  h6Pct: number | null
  h24Pct: number | null
  /** Share of the 5-minute volume that was buying. null: nothing was traded. */
  buySharePct: number | null
  traders: number
  organicScore: number | null
  topHoldersPct: number | null
  liquidityUsd: number
  mcapUsd: number
  ageMinutes: number | null
  launchpad: string | null
}
/** A coin as it stood in the feed, and what its price did in the next hour. */
export interface FeedPick {
  mint: string
  group: PickGroup
  at: number
  priceUsd: number
  /** missed: there was no price an hour later, or the app was closed. */
  outcome: 'pending' | 'known' | 'missed'
  changePct: number | null
  facts?: PickFacts
}
/** How one part of the feed did after an hour, with the expected cost of trading taken off. */
/** What a model is asked to do. */
export type ModelJob =
  'judge' | 'check' | 'feed' | 'strategy' | 'screen' | 'pick' | 'ideas' | 'test' | 'trial'
/** How models did on exactly the same questions. */
export interface TrialScore {
  model: string
  asked: number
  failed: number
  usualMs: number | null
  slowMs: number | null
  costUsd: number | null
  /** Questions every model answered, about coins that then rose or fell 10%. */
  graded: number
  error: number | null
  /** The questions the best cloud model answered as well, and what this one scored on those. */
  shared: number
  sharedError: number | null
  /** What the best cloud model scored on the same questions. null: it is that model, or none took part. */
  rivalError: number | null
}
/** The same model on the same questions, once with what the desk has measured and once without. */
export interface BriefingScore {
  graded: number
  withError: number | null
  withoutError: number | null
}
/** How well one model does one job. */
export interface ModelScore {
  provider: string
  model: string
  job: string
  calls: number
  failed: number
  /** Half of the answers came within this time. */
  usualMs: number | null
  /** Nine in ten answers came within this time. */
  slowMs: number | null
  tokens: number | null
  /** At list price. A subscription does not charge it, but it shows which model is cheap. */
  costUsd: number | null
  graded: number
  /** From 0, always right and sure, to 1. */
  error: number | null
  /** What naming the odds of pure chance would have scored on the same questions. */
  guessing: number | null
}
export const TEST_STAGES = ['backtest-1', 'backtest-2', 'blind', 'future'] as const
export type TestStage = (typeof TEST_STAGES)[number]
/** The latest result of one test of the newest version of a strategy. */
export interface TestResult {
  strategy: string
  style: 'day' | 'swing' | 'hold'
  stage: TestStage
  at: number
  /** null: too few trades to say. */
  hasPassed: boolean | null
  trades: number
  averagePct: number | null
  why: string
}
/** One change that was tried on a strategy, and what came of it. */
export interface Improvement {
  id: string
  at: number
  strategy: string
  idea: string
  status: 'kept' | 'undone' | 'rejected'
  why: string
  /** On the newer prices, after costs, against what it would have replaced. */
  averagePct: number | null
  beforePct: number | null
}
export interface PickResult {
  group: PickGroup
  known: number
  pending: number
  missed: number
  avgPct: number | null
  wonPct: number | null
}
export type SavedCoin = Pick<Candidate, 'mint' | 'symbol' | 'name'>
/** null: not read yet, or not listed any more. */
export interface SavedCoinRow extends SavedCoin {
  icon: string | null
  priceUsd: number | null
  mcapUsd: number | null
  change24hPct: number | null
}
export interface Bar {
  time: number
  open: number
  high: number
  low: number
  close: number
}
export interface TerminalCoin {
  ticks?: Pick<PriceTick, 'at' | 'priceUsd'>[]
  openingPrice?: number
  details: Candidate
  bars: Bar[]
  range: ChartRange
  barsAt: number
  /** What the desk thinks of it now. null: it is not followed. */
  reason: LookReason | null
}
/** What the app's own trading screen shows. */
export interface TerminalState {
  page: 'feed' | 'coin'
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
  filtered?: { symbol: string | null; reason: string }[]
  at: number | null
  coins: FeedCoin[]
  error: string | null
}

/** One command an agent gave the trading screen, and what came of it. */
export interface PilotStep {
  at: number
  provider: ProviderId
  text: string
  reason: string
  result: string
}
export type UsageLevel = 'ok' | 'warn' | 'stop' | 'unknown' | 'off'
export interface ProviderUsage {
  /** The user has it switched on. */
  enabled: boolean
  provider: ProviderId
  configured: boolean
  via: string
  level: UsageLevel
  /** Every limit the provider reports, not just the tightest one. */
  windows: { label: string; usedPct: number; resetsAt: number }[]
  usedPct: number | null
  windowLabel: string | null
  /** Why it rests although no limit is used up, such as failing again and again. */
  trouble: string | null
  resetsAt: number | null
  /** At the current pace, when usage reaches the stop level. */
  projectedStopAt: number | null
  calls: number
  tokens: number
  lastLatencyMs: number | null
  /** When the provider last told its limits. It only does so with an answer. null: it never did. */
  toldAt: number | null
  lastError: string | null
  /** The newest question that counted, why it failed and how many did in a row. null: none yet. */
  lastCall: { at: number; error: string | null; failures: number } | null
  /** Seats this provider can sustain until its window resets, at the measured pace. */
  sustainableSeats: number | null
}

/** Which models the desk is using. When one runs low the desk moves to the one with more left. */
export interface Routing {
  active: ProviderId[]
  preferred: ProviderId | null
  detail: string
}

/** A launchpad as the Launchpads tab shows it. */
export interface LaunchpadRow {
  id: string
  name: string
  firstRelease: string | null
  dateNote: string
  sourceUrl: string | null
  stillActive: boolean | null
  access: LaunchpadAccess
  /** Its coins over $1M in the lists right now. */
  coinsNow: number
  measured: number
  avgPct: number | null
  wonPct: number | null
}

/** Whether records reach the database, and how many are still on their way. */
export type CheckStatus = 'working' | 'not-working' | 'not-enough-data'
/** What the system check found about one part of the app. */
export interface CheckedPart {
  part: string
  status: CheckStatus
  reason: string
  tookMs: number
}
export interface SystemCheckState {
  /** null: not since the app started. */
  at: number | null
  isRunning: boolean
  parts: CheckedPart[]
}
export interface DatabaseHealth {
  isUp: boolean
  waiting: number
  /** Records that failed a check since the app started. They are kept aside and never used. */
  issues: number
  problem: string | null
}

export type DeskMode =
  'idle' | 'handed-over' | 'scanning' | 'judging' | 'holding' | 'paused' | 'halted'

export interface FeedEvent {
  id: number
  at: number
  who: 'desk' | ProviderId | 'risk' | 'broker'
  /** Which model on this computer it was at that moment. */
  model?: string
  level: 'info' | 'good' | 'bad' | 'warn'
  text: string
  mint?: string
}

export interface CoinCounts {
  /** Every coin the app ever met. */
  found: number
  /** Those that were shown in the feed and not filtered out. */
  kept: number
  /** Kept coins with saved candles, which backtests need. */
  withHistory: number
}
export interface DeskSnapshot {
  /** This page is on a phone, which can look and change nothing. */
  viewOnly: boolean
  /** Whether the bot or the models trade better. */
  traders: Traders
  mode: DeskMode
  modeDetail: string
  running: boolean
  /** Who controls the trading screen. While it is the user, the agents do nothing except run stops. */
  control: 'agents' | 'user'
  /** Study mode: watch only this coin. */
  study: { mint: string; symbol: string } | null
  pausedUntil: number | null
  usage: ProviderUsage[]
  routing: Routing
  agents: AgentActivity[]
  pilotSteps: PilotStep[]
  marketFeed: MarketFeed
  pickResults: PickResult[]
  /** What became of coins the desk wanted, and of those it passed over. */
  lookResults: LookResult[]
  trialScores: TrialScore[]
  briefing: { score: BriefingScore | null; isUsed: boolean }
  systemCheck: SystemCheckState
  /** Pictures of the coins this page names, by address. Missing: none is known. */
  pictures: Record<string, string>
  saved: SavedCoinRow[]
  /** null: not read yet. */
  mood: MarketMood | null
  database: DatabaseHealth
  launchpads: LaunchpadRow[]
  terminal: TerminalState
  live: LiveState
  strategyRecord: StrategyRecord[]
  agentPicks: PickSummary
  originRecord: OriginRecord
  targetRecord: TargetRecord[]
  /** The agents' current adjustments to the user's settings. */
  tuning: Tuning | null
  signIns: Record<ProviderId, SignIn>
  local: LocalState
  pool: Pool
  /** Every pool so far, oldest first. More than one means the money ran out. */
  pools: PoolSummary[]
  /** Newest first. */
  switches: StrategySwitch[]
  /** How often the strategy in charge fails now, and above which share it is replaced. */
  failure: { pct: number | null; trades: number; limitPct: number }
  recentTrades: Pick<Trade, 'id' | 'symbol' | 'pnlUsd' | 'closedAt'>[]
  comparing: Pick<Candidate, 'symbol' | 'mint'>[]
  checking: Pick<Candidate, 'symbol' | 'mint'>[]
  positions: Position[]
  candidates: ScoredCandidate[]
  rejections: Rejection[]
  scannedTotal: number
  /** Different coins, all time. null: not read yet. */
  coinCounts: CoinCounts | null
  decisions: Decision[]
  trades: Trade[]
  feed: FeedEvent[]
  strategies: StrategyInfo[]
  settings: Settings
  lastScanAt: number | null
  nextScanAt: number | null
}

export interface DeskHistory {
  prices: { at: number; btc: number | null; sol: number | null }[]
  sources: { name: string; last: number | null }[]
  refused: { source: string; count: number; last: number }[]
  gaps: { from: number; to: number }[]
  wallets: { number: number; graded: number; up: number }[]
}

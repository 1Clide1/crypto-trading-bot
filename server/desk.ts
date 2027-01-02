import { isPaperId } from '../shared/types.ts'
import type { BacktestRun } from '../shared/backtests.ts'
import { rankedPaper, whyTest } from './engine/paperChoice.ts'
import type { PaperSignals } from './engine/paperChoice.ts'
import { GAP_MS, catchUp } from './engine/downtime.ts'
import type { CandleBar } from './engine/candles.ts'
import { countsForRealMoney, isByTheRules, isDeskTrade } from '../shared/types.ts'
import { headsUps } from '../shared/headsUp.ts'
import { fitPctOf, isCloseEnough, ownPlan, signalsFor } from './engine/strategies.ts'
import type { MarketMood } from '../shared/market.ts'
import { randomUUID } from 'node:crypto'
import type { Engine } from '../shared/engine.ts'
import type {
  ProviderId,
  Candidate,
  Decision,
  DeskMode,
  DeskReport,
  DeskSnapshot,
  ExitDecision,
  FeedEvent,
  FeedPlan,
  Fill,
  JudgeAnswer,
  LaunchpadAccess,
  PickedBy,
  Pool,
  Position,
  PriceTick,
  RankedCoin,
  Rejection,
  ScoredCandidate,
  Settings,
  StrategyId,
  StrategySwitch,
  SwitchTrigger,
  Trade,
  Tuning,
} from '../shared/types.ts'
import { buySlippagePct, transferCostPct } from './engine/fills.ts'
import {
  describeLoss,
  describeRating,
  failureLimitPct,
  failureRate,
  isEmpty,
  nextStrategies,
  summariesOf,
  usualBuyUsd,
  byHandSoFar,
  whySwitch,
} from './engine/pool.ts'
import { accessOf, atPrice, recentMovePct, whyHidden, whyNotBuyable } from '../shared/coinRules.ts'
import { RULES, describePlan } from '../shared/playbook.ts'
import type { Store } from './store.ts'
import type { UsageTracker } from './agents/usage.ts'
import { chosenStrategy, combine, manipulationRisk } from './agents/judges.ts'
import { Pilot } from './agents/pilot.ts'
import type { PilotHands } from './agents/pilot.ts'
import type { FeedReview, SearchReview } from './agents/tuning.ts'
import { priorityOf, rankCoins } from './engine/priority.ts'
import { STALE_MS, withoutPrice } from './engine/paper.ts'
import { priceGuard } from './engine/priceGuard.ts'
import type { PriceGuard } from './engine/priceGuard.ts'
import {
  USUAL_QUESTION,
  describeQuestion,
  neededOdds,
  questionOf,
} from '../shared/tradeQuestion.ts'
import { capacityOf } from '../shared/capacity.ts'
import { projectBalance } from './projection.ts'
import { projectTrade, projectedTooLow } from './tradeProjection.ts'
import type { Background, Judges } from './agents/judges.ts'
import type { Terminal } from './terminal.ts'
import type { LiveBroker } from './live/broker.ts'
import type { Tryouts } from './tryouts.ts'

export function windowTrades(pool: Pool, trades: Trade[]): DeskSnapshot['recentTrades'] {
  return trades
    .filter(
      (trade) =>
        isByTheRules(trade) &&
        trade.pool === pool.number &&
        trade.strategy === pool.strategy &&
        trade.openedAt >= pool.strategySince,
    )
    .sort((left, right) => left.closedAt - right.closedAt)
    .slice(-RULES.failureWindow)
    .map(({ id, symbol, pnlUsd, closedAt }) => ({ id, symbol, pnlUsd, closedAt }))
}

const SETTINGS_UNKNOWN =
  'Your settings are still being read from the database. Try again in a moment.'
const MIN = 60_000
const REVIEW_EVERY = RULES.minutesPerFeedPlan * MIN
/** The first look at the feed comes soon after starting. */
const FIRST_REVIEW = 2 * MIN
const emptyReview = (): SearchReview => ({
  scans: 0,
  coinsChecked: 0,
  passedFilters: 0,
  judged: 0,
  bought: 0,
  turnedDownBy: {},
})
/** A coin that just became ready is looked at right away, but scans are never closer than this. */
const SCAN_GAP_MS = 15_000
/** How long a scan lets an agent finish what it is doing on screen. */
const PILOT_PATIENCE_MS = 15_000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** Sending a swap costs well under a cent; this rounds up. */
const NETWORK_FEE_USD = 0.005
/** Solana keeps about this much for every new coin a wallet holds. */
const COIN_DEPOSIT_USD = 0.05
const FRESH_PRICE_MS = 10_000
/** The price or the costs may fit again a little later. */
const BOT_AGAIN_MINUTES = 5
const BOUGHT = 'Bought on paper'
const STOPPED = 'Not bought: it was stopped'
const COMPARE_AGAIN_MS = 6 * 60 * MIN
/** Always has a price, so an answer without it means the source is down, not the coin. */
const HEARTBEAT = 'So11111111111111111111111111111111111111112'
/** One failed round counts for at most this much silence, however long ago the last one was. */
const ROUND_MS = 10_000
/** How long an open trade waits for its candles before it goes on without them. */
const LOOK_BACK_MS = 60_000
const money = (amount: number) => `${amount < 0 ? '-' : '+'}$${Math.abs(amount).toFixed(2)}`
const midnight = (now: number) => {
  const date = new Date(now)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}
const clock = (timestamp: number) =>
  new Date(timestamp).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })

export interface DeskDeps {
  engine: Engine
  store: Store
  usage: UsageTracker
  /** Why the desk buys nothing by itself yet. Stops, and what the user buys, never wait for it. */
  paperSignals?: Pick<PaperSignals, 'wants' | 'leaves'>
  whyWait?: () => string | null
  /** What new prices are compared with. Missing: the one of the app. */
  guard?: Pick<PriceGuard, 'remember'>
  /** What the desk has measured itself, for a question about this coin. */
  briefing?: (coin: Candidate, failure: DeskSnapshot['failure']) => Background['briefing']
  /** False once enough answers show that it does not help. */
  isBriefingUsed?: () => boolean
  judges: Pick<Judges, 'judge' | 'prepare' | 'activity' | 'tune' | 'steer' | 'chooseStrategy'> &
    Partial<Pick<Judges, 'pick' | 'picker'>>
  /** Asks several models the same, to find out which is best. */
  compare?: Judges['compare']
  terminal: Pick<Terminal, 'state' | 'look' | 'gesture' | 'showFeed' | 'reveal' | 'showCoin'> &
    Partial<Pick<Terminal, 'onPrices'>>
  coins: {
    byMint(mints: string[], signal?: AbortSignal): Promise<Candidate[]>
  }
  /** Follows every coin a strategy wants, to learn what works. */
  tryouts?: Pick<
    Tryouts,
    'note' | 'mints' | 'onPrices' | 'record' | 'origins' | 'targets' | 'clear'
  > &
    Partial<Pick<Tryouts, 'inUse' | 'picks' | 'followPick' | 'wasPicked' | 'hasRoomForPick'>>
  /** Repeats trades with real money when the user has turned that on. */
  live?: Pick<LiveBroker, 'paperBought' | 'paperSold'> & Partial<Pick<LiveBroker, 'hasCopy'>>
  /** Whether a strategy passed its tests. Until then it trades at half size. */
  isProven?: (strategy: StrategyId) => boolean
  /** What a round trip in this coin costs right now, in percent. null = could not be priced. */
  costPct?: (mint: string, usd: number) => Promise<number | null>
  /** The state of the whole market, for the agents to know. */
  mood?: () => MarketMood | null
  /** The candles since a moment, for prices nobody saw. null: there are none. */
  barsSince?: (position: Position, from: number) => Promise<CandleBar[] | null>
  /** Told about every coin that is turned down. */
  onRejected?: (rejection: Rejection) => void
  now?: () => number
  onChange?: () => void
}

/** The page shows what a model read only for the newest decision. The others would weigh a lot. */
const withoutOldBriefing = (decision: Decision, index: number): Decision =>
  index === 0
    ? decision
    : {
        ...decision,
        answers: decision.answers.map((answer) => {
          const short = { ...answer }
          delete short.briefing
          return short
        }),
      }

/**
 * Runs the paper-trading loop on two independent clocks:
 *  - scan: find coins, ask the judges, open paper positions
 *  - price: watch open positions and close them. Never waits for a model.
 */
export class Desk {
  settings: Settings
  running = false
  /** Keeps automatic start from undoing a Stop. */
  stoppedByUser = false
  #tuning: Tuning | null = null
  #isReviewing = false
  #ranked: RankedCoin[] = []
  #readyMints = new Set<string>()
  /** Replaced whenever the user takes back the filters, so a late review is recognised. */
  #tuningTurn = Symbol()
  #review: SearchReview = emptyReview()
  #reviewedAt = 0
  #piloting: Promise<void> | null = null
  #picking: Promise<void> | null = null
  #pickedAt = 0
  #comparedAt = new Map<string, number>()
  /** Comparisons in a row without a usable answer. Each one doubles the wait for the next. */
  #failedPicks = 0
  #pilotedAt = 0
  #pilot: Pilot
  /** While it is the user, the agents do nothing except run stops. */
  control: 'agents' | 'user' = 'agents'
  pausedUntil: number | null = null
  study: { mint: string; symbol: string } | null = null
  positions: Position[]
  /** The one paper balance, and the strategy that trades it. */
  pool: Pool
  /** While the next strategy is being chosen, nothing is bought. */
  #changing: Promise<void> | null = null
  /** Coins that were ever bought. They are never bought again, whatever the result. */
  #bought: Set<string>
  #quoted = new Map<string, number>()
  /** Sales that were decided while there was no usable price. */
  #waitingSales = new Map<string, ExitDecision>()
  #askedAt = 0
  #deps: DeskDeps
  #now: () => number
  #mode: DeskMode = 'idle'
  #detail = 'Not started.'
  #candidates: ScoredCandidate[] = []
  #rejections: Rejection[] = []
  #scanned = 0
  #feed: FeedEvent[] = []
  #feedId = 0
  #scanTimer: NodeJS.Timeout | null = null
  #priceTimer: NodeJS.Timeout
  #abort = new AbortController()
  #lastScan: number | null = null
  #nextScan: number | null = null
  /** The run that is scanning now. An interrupted run never blocks or overwrites the next one. */
  #scanning: AbortController | null = null
  #pricing = false
  #pending: Decision[]
  /** When the coin of a pending decision last had a price. */
  #seenAt = new Map<string, number>()
  #lastPendingPrice = 0
  #lastEquityAt = 0
  #day: number
  /** True while the real balances could not be read. Nothing is bought or saved over them. */
  #hasGuessedBalances: boolean
  #routeDetail = ''
  #warned = new Set<string>()

  constructor(deps: DeskDeps) {
    this.#deps = deps
    this.#pilot = new Pilot({
      hands: this.#hands(),
      positions: () => this.positions,
      notes: () => ({ plan: this.#feedPlan(), record: this.#record() }),
      ask: (request, isToTrade, schema) =>
        this.#deps.judges.steer(request, this.settings, isToTrade, schema),
      hasCloud: () =>
        this.#deps.usage.routing(this.settings).active.some((provider) => provider !== 'local'),
      mayAct: () => this.#mayPilot(),
      onStep: () => this.#deps.onChange?.(),
    })
    this.#now = deps.now ?? Date.now
    this.settings = deps.store.settings()
    this.positions = deps.store.positions()
    this.#hasGuessedBalances = !this.#knowsPool()
    this.pool = this.#poolInUse() ?? this.#openPool('start')
    this.#rememberPrices()
    this.#bought = new Set([...this.positions, ...deps.store.trades()].map((entry) => entry.mint))
    this.#pending = deps.store.decisions().filter((decision) => decision.resolvedAt === null)
    this.#day = midnight(this.#now())
    this.#startDay()
    this.#priceTimer = setInterval(() => void this.priceTick(), 3000)
    if (this.positions.length)
      this.say(
        'desk',
        'warn',
        `Resumed ${this.positions.length} open paper position(s) from the last session.`,
      )
  }

  /** The first price after a restart is compared with the last one from before it. */
  #rememberPrices() {
    const guard = this.#deps.guard ?? priceGuard
    for (const { mint, lastPrice } of this.positions) guard.remember(mint, lastPrice)
  }
  /** False while the pool could still be in the database, unread. */
  #knowsPool(): boolean {
    const { store } = this.#deps
    return store.knowsBalances && (store.hasReadHistory || this.#poolInUse() !== undefined)
  }
  #poolInUse(): Pool | undefined {
    return this.#deps.store.pools().find(({ endedAt }) => endedAt === null)
  }
  /** Starts the next pool with the strategy that has the best results so far. */
  #openPool(trigger: Extract<SwitchTrigger, 'start' | 'refill'>, before?: Pool): Pool {
    const { store, engine } = this.#deps
    const from = before?.strategy ?? null
    const { options } = this.#nextStrategies(from)
    const strategy = options[0]!
    const [now, startUsd] = [this.#now(), this.settings.poolStartUsd]
    const pool: Pool = {
      number: store.nextPoolNumber,
      strategy,
      startUsd,
      cashUsd: startUsd,
      equityUsd: startUsd,
      peakUsd: startUsd,
      dayStartEquityUsd: startUsd,
      dayStartedAt: midnight(now),
      startedAt: now,
      endedAt: null,
      strategySince: now,
      strategyStartUsd: startUsd,
      byHandAtStartUsd: 0,
    }
    // Balances that could not be read yet are not replaced by new ones.
    if (!this.#knowsPool()) return pool
    store.savePool(pool)
    const { name } = engine.strategies.find(({ id }) => id === strategy)!
    const reason = this.#whyNext(name, strategy)
    this.#saveSwitch(pool, { from, to: strategy, trigger, reason, chosenBy: 'code' })
    return pool
  }
  #saveSwitch(
    { number, equityUsd }: Pool,
    change: Omit<StrategySwitch, 'id' | 'at' | 'pool' | 'poolUsd'>,
  ) {
    const about = { id: randomUUID(), at: this.#now(), pool: number, poolUsd: equityUsd }
    this.#deps.store.saveStrategySwitch({ ...about, ...change })
  }
  #ranking: ReturnType<typeof rankedPaper> = []
  #testedAt: number | null = null
  useBacktests(run: BacktestRun): boolean {
    if (this.#testedAt === run.at) return true
    if (
      this.#changing ||
      this.#hasGuessedBalances ||
      !this.#deps.store.hasReadHistory ||
      isEmpty(this.pool, this.settings)
    )
      return false
    this.#ranking = rankedPaper(run.strategies, this.#deps.engine.strategies)
    const best = this.#nextStrategies(null).options[0]
    if (!best || !this.#ranking.some((row) => row.id === best)) return false
    if (best !== this.pool.strategy)
      this.#switchTo(
        best,
        'backtest',
        'The latest day tests chose the paper strategy. ' +
          this.#whyNext(this.#infoOf(best).name, best),
        'code',
      )
    this.#testedAt = run.at
    return true
  }
  #nextStrategies(from: StrategyId | null) {
    const { engine, store } = this.#deps
    const available = engine.strategies.filter(
      ({ id }) => !isPaperId(id) || this.#ranking.some((row) => row.id === id),
    )
    const allowed = nextStrategies(from, available, this.#record(), store.strategySwitches())
    const best = this.#ranking.find((row) => allowed.options.includes(row.id))
    return best ? { options: [best.id], isEveryoneFailing: false } : allowed
  }
  /** The same question to several models. Nothing is traded on it. */
  async compareModels(coin: Candidate, onAsked: (prompt: string) => void) {
    const mood = this.#deps.mood?.() ?? null
    const background = {
      ...{ wantedBy: [], record: this.#record(), mood },
      briefing: this.#deps.briefing?.(coin, this.#failure()),
    }
    return (await this.#deps.compare?.(coin, this.settings, background, onAsked)) ?? []
  }
  #failure(): DeskSnapshot['failure'] {
    return {
      ...failureRate(this.pool, this.#deps.store.trades()),
      limitPct: failureLimitPct(this.#infoOf(this.pool.strategy), this.#usualCostPct()),
    }
  }
  #whyNext(name: string, id: StrategyId) {
    const row = this.#ranking.find((own) => own.id === id)
    if (row) return whyTest(row.test)
    return describeRating(
      name,
      this.#record().find(({ strategy }) => strategy === id),
    )
  }
  #infoOf(id: StrategyId) {
    return this.#deps.engine.strategies.find((strategy) => strategy.id === id)!
  }
  #openByHandUsd(): number {
    return this.positions
      .filter((position) => !isDeskTrade(position))
      .reduce((total, position) => {
        const settings = this.#costsOf('sell', position.roundTripPct)
        const worthUsd = this.#deps.engine.liquidationValue(position, settings)
        return total + worthUsd + position.realizedUsd - position.costUsd
      }, 0)
  }
  /** What a trade usually costs, for the failure limit. Real trades use live quotes. */
  #usualCostPct() {
    const { feePct, fixedFeeUsd } = this.settings
    return 2 * (feePct + (fixedFeeUsd / usualBuyUsd(this.settings)) * 100)
  }
  /** Code decides when a strategy has to go and when the pool is empty. No agent can stop it. */
  #reviewStrategy() {
    // Without the results so far, any strategy would look as good as another.
    if (this.#changing || this.#hasGuessedBalances || !this.#deps.store.hasReadHistory) return
    if (isEmpty(this.pool, this.settings)) {
      if (!this.positions.length) this.#refill()
      return
    }
    const why = whySwitch(
      this.pool,
      this.#deps.store.trades(),
      this.#infoOf(this.pool.strategy),
      this.#usualCostPct(),
      this.#openByHandUsd(),
    )
    if (why)
      this.#changing = this.#changeStrategy(why).finally(() => {
        this.#changing = null
      })
  }
  async #changeStrategy({ trigger, reason }: { trigger: SwitchTrigger; reason: string }) {
    const { number, strategy: from } = this.pool
    const { options, isEveryoneFailing } = this.#nextStrategies(from)
    const asked =
      options.length > 1 && this.running
        ? await this.#deps.judges
            .chooseStrategy({ options, record: this.#record(), reason }, this.settings)
            .catch(() => null)
        : null
    // The pool may have run empty or been cleared while the agent was thinking.
    if (
      this.pool.number !== number ||
      this.pool.strategy !== from ||
      isEmpty(this.pool, this.settings)
    )
      return
    const to = options.find((option) => option === asked?.strategy) ?? options[0]!
    const { name } = this.#infoOf(to)
    const why =
      asked?.strategy === to
        ? asked.reason
        : isEveryoneFailing
          ? 'Every strategy is losing, so the best of them goes on at a small size.'
          : this.#whyNext(name, to)
    const chosenBy = asked?.strategy === to ? asked.provider : 'code'
    this.#switchTo(to, trigger, reason + ' ' + why, chosenBy)
  }
  #switchTo(
    to: StrategyId,
    trigger: SwitchTrigger,
    reason: string,
    chosenBy: StrategySwitch['chosenBy'],
  ) {
    const now = this.#now()
    const { strategy: from } = this.pool
    const { name } = this.#infoOf(to)
    this.#saveTogether(() => {
      this.#updatePool((pool) => ({
        ...pool,
        strategy: to,
        strategySince: now,
        strategyStartUsd: pool.equityUsd,
        byHandAtStartUsd: byHandSoFar(pool, this.#deps.store.trades(), this.#openByHandUsd()),
      }))
      this.#saveSwitch(this.pool, { from, to, trigger, reason, chosenBy })
    })
    this.#readyMints = new Set()
    this.say('desk', 'warn', `Changed from ${this.#infoOf(from).name} to ${name}. ${reason}`)
  }
  /** The money ran out. The pool is closed for good, and counted, before a new one starts. */
  #refill() {
    const { store, engine } = this.#deps
    this.#updatePool((pool) => ({ ...pool, endedAt: this.#now() }))
    const [ended] = summariesOf([this.pool], store.trades())
    this.say('desk', 'bad', describeLoss(ended!, engine.strategies))
    this.pool = this.#openPool('refill', this.pool)
    const { number, startUsd, strategy } = this.pool
    this.say(
      'desk',
      'warn',
      `Pool ${number} starts with $${startUsd.toFixed(2)}, and ${this.#infoOf(strategy).name} trades it.`,
    )
  }
  /** The daily loss limit counts from midnight, also when the app was closed at midnight. */
  #startDay() {
    if (this.pool.dayStartedAt !== this.#day)
      this.#updatePool((pool) => ({
        ...pool,
        dayStartEquityUsd: pool.equityUsd,
        dayStartedAt: this.#day,
      }))
  }
  say(who: FeedEvent['who'], level: FeedEvent['level'], text: string, mint?: string) {
    this.#feed.unshift({
      id: ++this.#feedId,
      at: this.#now(),
      who,
      level,
      text,
      ...(who === 'local' && this.settings.localModel ? { model: this.settings.localModel } : {}),
      ...(mint ? { mint } : {}),
    })
    this.#feed.length = Math.min(this.#feed.length, 200)
    this.#deps.onChange?.()
  }
  #set(mode: DeskMode, detail: string) {
    this.#mode = mode
    this.#detail = detail
    this.#deps.onChange?.()
  }

  start() {
    if (this.running) return
    const route = this.#deps.usage.routing(this.settings)
    if (route.active.length === 0) throw new Error(route.detail)
    this.running = true
    this.stoppedByUser = false
    this.#reviewedAt = this.#now() - REVIEW_EVERY + FIRST_REVIEW
    this.#deps.judges.prepare(this.settings)
    this.pausedUntil = null
    this.#abort = new AbortController()
    this.control = 'agents'
    this.say('desk', 'info', 'Started on live market data. Paper money only.')
    this.#schedule(0)
  }
  /** Takes in the history once the database has it. Until then nothing is bought. */
  readHistory() {
    const { store } = this.#deps
    if (!store.hasReadHistory || !store.knowsBalances) return
    if (this.#hasGuessedBalances) {
      this.#hasGuessedBalances = false
      this.settings = store.settings()
      this.positions = store.positions()
      this.pool = this.#poolInUse() ?? this.#openPool('start')
      for (const { mint } of this.positions) this.#bought.add(mint)
      this.#rememberPrices()
      this.#startDay()
    }
    for (const { mint } of store.trades()) this.#bought.add(mint)
    const known = new Set(this.#pending.map(({ id }) => id))
    this.#pending.push(
      ...store.decisions().filter(({ id, resolvedAt }) => resolvedAt === null && !known.has(id)),
    )
  }
  /** The models choose the coins and the strategy. Code then buys and sells at its rules and targets. */
  get #isBot(): boolean {
    return this.settings.trader === 'bot'
  }
  /** Starts by itself, unless the user pressed Stop. */
  startIfReady() {
    const { autoStart, hasSeenGuide } = this.settings
    if (this.running || this.stoppedByUser || !autoStart || !hasSeenGuide) return
    if (this.control === 'user') return
    // Also with the bot: it only trades coins that a model chose.
    if (!this.#deps.usage.routing(this.settings).active.length) return
    this.start()
  }
  /** Stops looking for new coins. Open positions keep their stops. */
  stop() {
    this.running = false
    this.pausedUntil = null
    this.#abort.abort()
    if (this.#scanTimer) clearTimeout(this.#scanTimer)
    this.#nextScan = null
    this.#set(
      'idle',
      this.positions.length ? 'Stopped. Open positions still have their stops.' : 'Stopped.',
    )
    this.say('desk', 'info', 'Stopped looking for new coins.')
  }
  /** Closes everything now and stops. */
  kill() {
    this.closeAll('kill-switch', 'You pressed close everything.')
    this.stop()
    this.#set('halted', 'Everything closed.')
  }
  closeAll(reason: ExitDecision['reason'], detail: string) {
    for (const position of [...this.positions])
      this.#sell(position, { sellFraction: 1, reason, detail })
  }
  closeOne(id: string) {
    const position = this.positions.find((position) => position.id === id)
    if (position)
      this.#sell(position, { sellFraction: 1, reason: 'manual', detail: 'You closed it.' })
  }
  /**
   * A paper buy the user chose. Every safety rule and limit of the agents holds here as well: only
   * the opinion of the models and the wish of the strategy are left out. Never copied with real money.
   */
  async buyAsUser(mint: string, seenPriceUsd?: number): Promise<void> {
    if (this.control !== 'user') throw new Error('Press Take over first.')
    const { engine, coins, costPct } = this.#deps
    const [listed] = await coins.byMint([mint])
    if (!listed) throw new Error('There is no fresh price for this coin.')
    const checked = await engine.enrich(listed)
    const fact = engine.factCheck(checked, this.settings, this.#now())
    if (fact) throw new Error(`Not bought: ${fact.detail}`)
    const quoted = (await costPct?.(mint, usualBuyUsd(this.settings))) ?? null
    const transferPct = transferCostPct(checked)
    if (quoted !== null && transferPct !== null) this.#quoted.set(mint, quoted + transferPct)
    // The checks took a moment, so the price is read again, as for the agents.
    const { coin, problem } = await this.#atPriceOfNow(checked)
    // The user may have given the screen back while this was being checked.
    if (this.#isAgentsTurn()) throw new Error('The agents are in control again.')
    if (problem) throw new Error(`Not bought: ${problem}`)
    // The user decided on the price on screen, so that is what the buy is held to.
    const morePct = seenPriceUsd ? (coin.priceUsd / seenPriceUsd - 1) * 100 : 0
    if (morePct > this.settings.maxSlippagePct)
      throw new Error(
        `Not bought. The price is ${morePct.toFixed(2)}% higher than the one you saw, more than your limit of ${this.settings.maxSlippagePct}%. Look at the new price and press again.`,
      )
    const refused = this.#whyNotNow(coin)
    if (refused) throw new Error(refused)
    const verdict = this.#sizeFor(coin, 1, false, 0)
    if (!verdict.ok) throw new Error(`Not bought: ${verdict.detail}.`)
    const decidedUsd = seenPriceUsd ?? coin.priceUsd
    const slippage = this.#slippageProblem(coin, verdict.sizeUsd, decidedUsd)
    if (slippage) throw new Error(`Not bought. ${slippage}`)
    this.#buy(this.pool.strategy, coin, verdict.sizeUsd, null, {
      pickedBy: 'user',
      isPractice: true,
      decidedUsd,
    })
  }
  #isAgentsTurn = () => this.control === 'agents'
  /** The commands an agent may give, each ending in a plain sentence it can learn from. */
  #hands(): PilotHands {
    const { terminal } = this.#deps
    const TAKEN = 'The user took over'
    return {
      look: () => terminal.look(),
      openFeed: async () => {
        if (!(await terminal.gesture('feed'))) return TAKEN
        terminal.showFeed()
        return 'The feed is open'
      },
      openCoin: async (mint) => {
        terminal.reveal(mint)
        if (!(await terminal.gesture(`coin:${mint}`))) return TAKEN
        const shown = await terminal.showCoin(mint)
        return shown ? `Its page is open: ${shown}` : 'It did not open'
      },
      considerBuying: async () =>
        (await terminal.gesture('buy')) ? this.#considerOpenCoin(this.#abort.signal) : TAKEN,
      sell: async (positionId, reason, provider) =>
        (await terminal.gesture('sell')) ? this.#sellForAgent(positionId, reason, provider) : TAKEN,
    }
  }
  /** Not known counts as yes. Trades to learn from are never copied. */
  #mayBeReal({ id, isPractice }: Position): boolean {
    const { live } = this.#deps
    return live !== undefined && !isPractice && (live.hasCopy?.(id) ?? true)
  }
  #sellForAgent(positionId: string, reason: string, provider: ProviderId): string {
    const position = this.positions.find((open) => open.id === positionId)
    if (!position) return 'It was already closed'
    // Stops and targets still sell it.
    if (!countsForRealMoney(provider) && this.#mayBeReal(position))
      return 'Real money is in it, so only Claude or Grok may sell it early'
    this.#sell(position, {
      sellFraction: 1,
      reason: 'agent',
      detail: `An agent sold it: ${reason}`,
    })
    return 'Sold on paper'
  }
  /** Coins a model may pick: the highest of the feed that could be bought at all. */
  #pickable(limit: number): RankedCoin[] {
    const { tryouts, store } = this.#deps
    const benched = store.benched(this.#now())
    const bar = tryouts?.picks?.bar ?? 0
    return this.#ranked
      .filter(
        ({ coin, status, isTest, priority }) =>
          !isTest &&
          (status === 'ready' || status === 'close' || status === 'waiting') &&
          priority >= bar &&
          (recentMovePct(coin) ?? 0) >= RULES.leastMovePct &&
          whyNotBuyable(coin, this.settings) === null &&
          !this.#bought.has(coin.mint) &&
          !benched.has(coin.mint) &&
          !tryouts?.wasPicked?.(coin.mint),
      )
      .toSorted(
        (left, right) =>
          (this.#comparedAt.get(left.coin.mint) ?? 0) -
          (this.#comparedAt.get(right.coin.mint) ?? 0),
      )
      .slice(0, limit)
  }
  /**
   * A model compares the best of the feed and picks the most promising coin. It is always followed
   * without money, which shows whether models pick well. The pool buys it only after the judges and
   * every limit agreed, as with any other coin.
   */
  async pickTurn(): Promise<void> {
    const { judges, tryouts } = this.#deps
    if (!judges.pick || this.#picking || !this.#mayPick()) return
    // Without a place to follow it, a pick would be paid for and lost.
    if (!tryouts?.followPick || tryouts.hasRoomForPick === false) return
    const provider = judges.picker?.(this.settings)
    if (!provider) return
    // The bot is waiting: a coin meets the rules, and no model has looked at it yet.
    const isWaiting =
      this.#isBot &&
      this.#pickable(Infinity).some(
        ({ status, wantedBy }) => status === 'ready' && wantedBy.includes(this.pool.strategy),
      )
    const usualMs = capacityOf(provider, this.settings.localModel).everyMs
    const waitMs = (isWaiting ? MIN : usualMs) * 2 ** Math.min(this.#failedPicks, 4)
    if (this.#now() - this.#pickedAt < waitMs) return
    const offered = this.#pickable(capacityOf(provider, this.settings.localModel).coins)
    // One coin alone cannot be compared with anything.
    if (offered.length < 2) return
    this.#pickedAt = this.#now()
    const present = new Set(this.#ranked.map(({ coin }) => coin.mint))
    for (const mint of this.#comparedAt.keys())
      if (!present.has(mint)) this.#comparedAt.delete(mint)
    for (const { coin } of offered) this.#comparedAt.set(coin.mint, this.#pickedAt)
    const { signal } = this.#abort
    this.#picking = this.#pickOne(offered, signal)
      .catch((error: unknown) => {
        if (!this.#interrupted(signal))
          this.say('desk', 'warn', `Comparing the feed failed: ${(error as Error).message}`)
      })
      .finally(() => (this.#picking = null))
    await this.#picking
  }
  #comparing: { coins: DeskSnapshot['comparing']; signal: AbortSignal } | null = null
  #checking = new Map<Pick<Candidate, 'mint' | 'symbol'>, AbortSignal>()
  async #pickOne(offered: RankedCoin[], signal: AbortSignal): Promise<void> {
    const { judges, tryouts } = this.#deps
    const { strategy } = this.pool
    const question = questionOf(this.#infoOf(strategy).exit, this.settings.hardStopPct)
    const coins = offered.map(({ coin }) => coin)
    const compare = async () => {
      this.#comparing = { coins: coins.map(({ mint, symbol }) => ({ mint, symbol })), signal }
      try {
        this.#deps.onChange?.()
        return await judges.pick!(coins, question, this.settings)
      } finally {
        this.#comparing = null
        this.#deps.onChange?.()
      }
    }
    const picked = await compare()
    if (this.#interrupted(signal)) return
    this.#failedPicks = picked?.coin ? 0 : this.#failedPicks + 1
    if (!picked) return
    const { coin, among, model, provider, why } = picked
    if (!coin)
      return this.say(provider, 'info', `Compared ${among} coins, but gave no usable answer.`)
    const { priority } = offered.find((entry) => entry.coin.mint === coin.mint)!
    const isFollowed = tryouts!.followPick!(coin, strategy, {
      ...{ provider, model, among },
      priority: Math.min(100, Math.max(0, priority)),
    })
    if (!isFollowed) return
    this.say(provider, 'info', `Picked ${coin.symbol} out of ${among} coins. ${why}`, coin.mint)
    const hasRoom = this.positions.length < this.settings.maxOpenCoins
    if (hasRoom && this.checkUsage()) {
      const outcome = await this.#consider(coin, signal, true)
      this.say(
        'desk',
        'info',
        `${coin.symbol}, the pick of the feed: ${outcome.replace(/\.$/, '')}.`,
        coin.mint,
      )
    }
  }
  #mayPick = () =>
    this.running &&
    !this.study &&
    this.control === 'agents' &&
    this.pausedUntil === null &&
    this.#scanning !== this.#abort &&
    this.#deps.store.canBuy &&
    !this.#deps.whyWait?.()
  /** Puts the coin on screen through the same filters, judges and limits as any other. */
  async #considerOpenCoin(signal: AbortSignal): Promise<string> {
    const testsFirst = this.#deps.whyWait?.()
    if (testsFirst) return testsFirst
    const mint = this.#deps.terminal.state.coin?.details.mint
    const coin = (await this.#deps.coins.byMint(mint ? [mint] : [], signal))[0]
    return coin ? this.#consider(coin, signal) : 'No market data for this coin yet'
  }
  /** Its price is read again before anything is bought, so these figures may be some seconds old. */
  async #consider(coin: Candidate, signal: AbortSignal, isPick = false): Promise<string> {
    const { engine, store } = this.#deps
    const refused = whyNotBuyable(coin, this.settings)
    if (refused) return `Not allowed: ${refused}`
    if (this.#bought.has(coin.mint)) return 'Already bought once'
    if (store.benched(this.#now()).has(coin.mint)) return 'It was turned down recently'
    const { survivors, rejections } = engine.funnel(
      [coin],
      this.#searchSettings(),
      new Set(),
      this.#now(),
    )
    // No rule wants it, but the agents may, as long as they name a strategy for it.
    const isAgentsOwnPick = rejections[0]?.check === 'no-entry'
    const passed =
      survivors[0] ??
      (isAgentsOwnPick
        ? {
            candidate: coin,
            score: engine.score(coin, this.#searchSettings()),
            signals: signalsFor(coin),
          }
        : null)
    if (!passed) return `Turned down: ${rejections[0]?.detail ?? 'filters'}`
    const inspected = await this.#inspect(passed, signal)
    if (!inspected) return 'Turned down by a safety check'
    return this.#decide(inspected, signal, isPick)
  }
  #mayPilot() {
    return (
      this.running &&
      !this.study &&
      // Working the screen only serves to decide on buying and selling.
      !this.#isBot &&
      this.settings.agentPilot &&
      this.control === 'agents' &&
      this.pausedUntil === null
    )
  }
  /** One agent command. Skipped while a scan is running. */
  async pilotTurn() {
    if (this.#piloting || this.#scanning === this.#abort || !this.#mayPilot()) return
    if (
      this.#now() - this.#pilotedAt < this.settings.pilotSeconds * 1000 * this.#pilot.patience ||
      !this.checkUsage()
    )
      return
    // A step that fails is skipped; it must never hold up the next scan.
    this.#piloting = this.#pilot.turn().catch(() => {})
    await this.#piloting
    this.#piloting = null
    this.#pilotedAt = this.#now()
  }

  /** The user takes the screen. Anything the agents were in the middle of is dropped. */
  takeOver() {
    if (this.control === 'user') return
    this.control = 'user'
    this.#abort.abort()
    if (this.#scanTimer) clearTimeout(this.#scanTimer)
    this.#nextScan = null
    this.#set(
      'handed-over',
      'You are in control. The agents have stopped. Open paper positions keep their stops.',
    )
    this.say('desk', 'warn', 'You took over. The agents stopped.')
  }
  /** Gives the screen back. The agents start a fresh loop and keep nothing from before. */
  handBack() {
    if (this.control === 'agents') return
    this.control = 'agents'
    this.#candidates = []
    this.#abort = new AbortController()
    this.say(
      'desk',
      'good',
      this.running
        ? 'You handed control back. The agents are starting a fresh loop.'
        : 'You handed control back.',
    )
    if (this.running) this.#schedule(0)
    else this.#set('idle', 'Not started.')
  }
  /** Watches one coin instead of the whole market. null goes back to the market. */
  async setStudy(mint: string | null) {
    if (mint === null) this.study = null
    else {
      const coin = (await this.#deps.coins.byMint([mint]))[0]
      if (!coin)
        throw new Error('No market data for that address. Check that it is a Solana token address.')
      const hidden = whyHidden(coin, this.settings)
      if (hidden) throw new Error(`${coin.symbol} cannot be studied: ${hidden}.`)
      this.study = { mint: coin.mint, symbol: coin.symbol }
    }
    this.#candidates = []
    this.say(
      'desk',
      'info',
      this.study
        ? `Study mode: watching only ${this.study.symbol}.`
        : 'Study mode off. Watching the whole market.',
    )
    if (this.running && this.control === 'agents') this.#schedule(0)
  }
  /** The user's filters, with the agents' current adjustments on top. */
  #searchSettings(): Settings {
    return this.settings.agentTuning
      ? { ...this.settings, ...this.#tuning?.changes }
      : this.settings
  }
  /** The order the agents asked for, unless the user keeps it fixed. */
  #feedPlan(): FeedPlan {
    const wanted = this.settings.agentTuning ? this.#tuning : null
    const { prefer = [], launchpad = null } = wanted ?? {}
    // Only the strategy in charge can buy, so its coins come first whatever the agents prefer.
    return { style: this.pool.strategy, prefer, launchpad }
  }
  #origins() {
    return (
      this.#deps.tryouts?.origins ?? { launchpads: [], bundles: [], listings: [], newListings: [] }
    )
  }
  #record() {
    return this.#deps.tryouts?.record ?? []
  }
  resetTuning() {
    this.#tuning = null
    this.#tuningTurn = Symbol()
    this.#review = emptyReview()
    this.#reviewedAt = this.#now()
    this.say(
      'desk',
      'info',
      'The search filters and the order of the feed are back to your settings.',
    )
  }
  /** What the feed offers now, for the agent that decides what it should look for. */
  #feedNow(): FeedReview {
    const usable = this.#ranked.filter(({ status }) => status !== 'small')
    const ready = usable
      .filter(({ status }) => status === 'ready')
      .flatMap(({ wantedBy }) => wantedBy)
    const changes = usable.flatMap(({ coin }) => coin.h1.priceChangePct ?? [])
    const rising = changes.filter((change) => change > 0).length
    return {
      plan: this.#feedPlan(),
      record: this.#record(),
      origins: this.#origins(),
      launchpadsNow: Object.fromEntries(
        [
          ...Map.groupBy(
            usable.flatMap(({ coin }) => coin.launchpad ?? []),
            (launchpad) => launchpad,
          ),
        ].map(([name, coins]) => [name, coins.length]),
      ),
      readyNow: Object.fromEntries(
        [...Map.groupBy(ready, (strategy) => strategy)].map(([name, coins]) => [
          name,
          coins.length,
        ]),
      ),
      risingLastHourPct: changes.length ? Math.round((rising / changes.length) * 100) : null,
    }
  }
  /** Runs beside the scans, so a slow answer never holds up a trade. */
  async #reviewFeed(signal: AbortSignal) {
    const isDue = this.#now() - this.#reviewedAt >= REVIEW_EVERY && this.#review.scans > 0
    if (!this.settings.agentTuning || !isDue || this.#isReviewing || !this.checkUsage()) return
    const turn = this.#tuningTurn
    this.#isReviewing = true
    const tuning = await this.#deps.judges
      .tune(this.settings, this.#searchSettings(), this.#review, this.#feedNow())
      .finally(() => {
        this.#isReviewing = false
      })
    this.#reviewedAt = this.#now()
    if (this.#interrupted(signal) || !tuning || turn !== this.#tuningTurn) return
    this.#review = emptyReview()
    const before = this.#tuning
    this.#tuning = { ...tuning, style: this.pool.strategy }
    const isSame =
      describePlan(this.#tuning) ===
        describePlan(before ?? { style: 'any', prefer: [], launchpad: null }) &&
      JSON.stringify(tuning.changes) === JSON.stringify(before?.changes ?? {})
    this.say(
      tuning.provider,
      'info',
      `${isSame ? 'Kept the feed' : 'Changed the feed'}: looking for ${describePlan(this.#tuning)}. ${tuning.reason}`,
    )
  }
  /** Only the user's own click gets here. Open trades keep their stops when a launchpad goes off. */
  setLaunchpad(id: string, access: LaunchpadAccess) {
    // Saving now would put the defaults over settings that could not be read yet.
    if (this.#hasGuessedBalances) throw new Error(SETTINGS_UNKNOWN)
    const was = accessOf({ launchpadId: id }, this.settings)
    if (was === access && Object.hasOwn(this.settings.launchpads, id)) return
    this.#deps.store.saveSwitch({ launchpadId: id, at: this.#now(), was, access })
    this.settings = { ...this.settings, launchpads: { ...this.settings.launchpads, [id]: access } }
    this.#deps.store.saveSettings(this.settings)
    this.say('desk', 'info', `You set ${id} to ${access}.`)
  }
  updateSettings(settings: Settings) {
    if (this.#hasGuessedBalances) throw new Error(SETTINGS_UNKNOWN)
    if (isEmpty(this.pool, settings) && !isEmpty(this.pool, this.settings))
      throw new Error(
        'With so little in one coin, this pool could not buy anything any more and would end. Allow more in one coin.',
      )
    this.#tuning = null
    this.#tuningTurn = Symbol()
    this.settings = settings
    this.#deps.store.saveSettings(settings)
    this.#deps.onChange?.()
  }
  resetPaper() {
    if (this.#hasGuessedBalances) throw new Error(SETTINGS_UNKNOWN)
    if (this.running || this.positions.length)
      throw new Error('Stop the desk and close open positions first.')
    this.#deps.store.startAgain(this.#now())
    this.#bought = new Set()
    this.pool = this.#openPool('start')
    // The trades the trial was about are gone from here, so a report about it would be wrong.
    this.settings = { ...this.settings, trialStartedAt: null }
    this.#deps.store.saveSettings(this.settings)
    this.say('desk', 'info', 'Started again with a new pool. Earlier trades and lessons are kept.')
  }

  #schedule(ms: number) {
    if (!this.running || this.control === 'user') return
    if (this.#scanTimer) clearTimeout(this.#scanTimer)
    this.#nextScan = this.#now() + ms
    const run = this.#abort
    this.#scanTimer = setTimeout(
      () =>
        void this.scan().finally(() => {
          if (run === this.#abort) this.#schedule(this.#searchSettings().scanSeconds * 1000)
        }),
      ms,
    )
  }

  /** New prices on the feed. A coin that just became ready is not left waiting for the next scan. */
  onFeed(ranked: RankedCoin[]) {
    this.#ranked = ranked
    this.#deps.tryouts?.note(ranked)
    const ready = ranked
      .filter(
        ({ status, wantedBy }) =>
          status === 'close' || (status === 'ready' && wantedBy.includes(this.pool.strategy)),
      )
      .map(({ coin }) => coin.mint)
    const isNew = ready.some((mint) => !this.#readyMints.has(mint))
    const isResting =
      this.running && this.control === 'agents' && this.pausedUntil === null && !this.study
    if (!isResting || this.#scanning === this.#abort || this.#nextScan === null) return
    this.#readyMints = new Set(ready)
    if (!isNew) return
    const soonest = (this.#lastScan ?? 0) + SCAN_GAP_MS
    if (this.#nextScan > soonest) this.#schedule(Math.max(0, soonest - this.#now()))
  }

  /** Handles a model running low or out. Returns false when no model is left. */
  checkUsage(): boolean {
    const now = this.#now()
    const all = this.#deps.usage.all(this.settings, now)
    for (const usage of all) {
      for (const { key, label, usedPct, resetsAt } of headsUps(usage)) {
        if (this.#warned.has(key)) continue
        this.#warned.add(key)
        // From here on, the messages below say it. They are only about models that work here.
        if (usedPct < this.settings.usageWarnPct || !usage.enabled)
          this.say(
            usage.provider,
            'warn',
            `Heads-up: ${Math.floor(usedPct)}% of the ${label} is used. It resets ${clock(resetsAt)}, and work goes on by itself after that.`,
          )
      }
      const key = `${usage.provider}:${usage.level}:${usage.resetsAt}`
      if ((usage.level !== 'warn' && usage.level !== 'stop') || this.#warned.has(key)) continue
      this.#warned.add(key)
      // A model on this computer has no limit to warn about.
      if (usage.provider === 'local') continue
      const who = { claude: 'Claude', grok: 'Grok', openai: 'ChatGPT', gemini: 'Gemini' }[
        usage.provider
      ]
      const isTired = (usage.usedPct ?? 0) >= this.settings.usageWarnPct
      const used = usage.usedPct === null ? '' : `${Math.round(usage.usedPct)}%, `
      this.say(
        usage.provider,
        usage.level === 'stop' ? 'bad' : 'warn',
        `${who} usage: ${used}${usage.windowLabel}. ${isTired ? (usage.level === 'stop' ? 'It is tired and goes to bed, so it is switched off until then. ' : 'It is getting tired, so better stop using it soon. ') : ''}${usage.resetsAt ? `Resets ${clock(usage.resetsAt)}.` : 'Reset time unknown.'}`,
      )
    }
    const routing = this.#deps.usage.routing(this.settings, now)
    if (this.#routeDetail && routing.detail !== this.#routeDetail && this.running)
      this.say('desk', routing.active.length > 1 ? 'info' : 'warn', routing.detail)
    this.#routeDetail = routing.detail
    if (routing.active.length > 0) {
      if (this.pausedUntil !== null) {
        this.pausedUntil = null
        if (this.running) this.say('desk', 'good', `Usage is back. ${routing.detail}`)
      }
      return true
    }
    // The bot goes on with the coins that were chosen before, and sells at the targets and the stop.
    // New coins have to wait for a model.
    if (this.#isBot) {
      this.pausedUntil = null
      return true
    }
    // In the user's hands, trades go on: the stops need no model.
    if (this.positions.length && this.control === 'agents')
      this.closeAll('usage-limit', 'No model has usage left, so the position was closed.')
    if (this.running && this.control === 'agents') {
      const resets = all
        .filter((usage) => usage.configured && usage.resetsAt !== null)
        .map((usage) => usage.resetsAt!)
      this.pausedUntil = resets.length ? Math.min(...resets) : now + 10 * MIN
      this.#set(
        'paused',
        `All models are asleep. They are back ${clock(this.pausedUntil)}. Until then you can take over and trade yourself.`,
      )
    }
    return false
  }

  async scan() {
    if (this.#scanning === this.#abort || !this.running || this.control === 'user') return
    this.#scanning = this.#abort
    // Neither may judge a coin that the scan judges at the same moment.
    await Promise.race([Promise.all([this.#piloting, this.#picking]), sleep(PILOT_PATIENCE_MS)])
    if (this.#interrupted(this.#scanning.signal)) return
    const settings = this.#searchSettings()
    const { engine, store } = this.#deps
    const abort = this.#abort
    try {
      if (!this.checkUsage()) return
      if (!store.canBuy)
        return this.#set(
          'scanning',
          'Waiting for the database. Stops keep working; nothing is bought.',
        )
      const testsFirst = this.#deps.whyWait?.() ?? null
      if (testsFirst) return this.#set('scanning', testsFirst)
      const { maxOpenCoins } = this.settings
      if (this.positions.length >= maxOpenCoins)
        return this.#set('holding', `${maxOpenCoins} trades are open, which is the most at once.`)
      if (this.#changing) return this.#set('scanning', 'Choosing the next strategy.')
      if (isEmpty(this.pool, this.settings))
        return this.#set('holding', 'The pool is empty. A new one starts after the open trades.')
      this.#set('scanning', 'Reading the market.')
      this.#lastScan = this.#now()
      if (this.study) return await this.#studyCoin(abort.signal)
      const universe = await engine.fetchUniverse(abort.signal)
      this.#scanned += universe.length
      const funnel = engine.funnel(universe, settings, store.benched(this.#now()), this.#now())
      funnel.rejections.forEach((rejection) => this.#reject(rejection))
      if (this.#interrupted(abort.signal)) return
      const wanted = funnel.survivors.filter(
        (scored) =>
          whyNotBuyable(scored.candidate, this.settings) === null &&
          !this.#bought.has(scored.candidate.mint) &&
          isCloseEnough(fitPctOf(scored, settings, this.pool.strategy)),
      )
      this.#candidates = funnel.survivors.slice(0, 12)
      this.#review.scans++
      this.#review.coinsChecked += universe.length
      this.#review.passedFilters += funnel.survivors.length
      this.say(
        'desk',
        'info',
        `Checked ${universe.length} coins. ${funnel.survivors.length} passed, ${wanted.length} worth a closer look.`,
      )
      const plan = this.#feedPlan()
      const best = wanted.toSorted(
        (left, right) => priorityOf(right, plan) - priorityOf(left, plan),
      )
      // Facts first, then every surviving coin is judged at the same time.
      const ready = (
        await Promise.all(best.slice(0, 3).map((scored) => this.#inspect(scored, abort.signal)))
      ).filter((ready) => ready !== null)
      if (this.#interrupted(abort.signal)) return
      if (ready.length && this.checkUsage()) {
        this.#set(
          'judging',
          `Asking the judges about ${ready.map((scored) => scored.candidate.symbol).join(', ')}.`,
        )
        await Promise.all(ready.map((scored) => this.#decide(scored, abort.signal)))
      }
      void this.#reviewFeed(abort.signal)
      if (!this.#interrupted(abort.signal) && this.pausedUntil === null)
        this.#set(
          this.positions.length ? 'holding' : 'scanning',
          this.positions.length
            ? `${this.positions.length} open. Checking prices every 3 seconds.`
            : 'Waiting for the next scan.',
        )
    } catch (error) {
      if (!this.#interrupted(abort.signal)) {
        this.say('desk', 'warn', `Scan failed: ${(error as Error).message}`)
        this.#set('scanning', 'The last scan failed. Trying again soon.')
      }
    } finally {
      if (this.#scanning === abort) this.#scanning = null
    }
  }

  /** True once the user stopped the desk or took over while this work was in progress. */
  #interrupted(signal: AbortSignal) {
    return signal.aborted || !this.running
  }

  /** Study mode skips the market filter, so every look at the coin teaches something. */
  async #studyCoin(signal: AbortSignal) {
    const { engine, coins } = this.#deps
    const coin = (await coins.byMint([this.study!.mint], signal))[0]
    if (!coin)
      return this.#set('scanning', `No fresh data for ${this.study!.symbol}. Trying again soon.`)
    const hidden = whyHidden(coin, this.settings)
    if (hidden) return this.#set('scanning', `${coin.symbol} is not looked at: ${hidden}.`)
    this.#scanned++
    const signals =
      engine.funnel(
        [coin],
        { ...this.settings, minScore: 0, minMcapUsd: 0, maxMcapUsd: Infinity, minLiquidityUsd: 0 },
        new Set(),
        this.#now(),
      ).survivors[0]?.signals ?? []
    const inspected = await this.#inspect(
      { candidate: coin, score: engine.score(coin, this.settings), signals },
      signal,
    )
    if (!inspected)
      return this.#set(
        'scanning',
        `${coin.symbol} failed a safety check. Studying it without trading.`,
      )
    this.#candidates = [inspected]
    this.#set(
      'judging',
      this.#isBot
        ? `Checking ${coin.symbol} against the rules.`
        : `Asking the judges about ${coin.symbol}.`,
    )
    await this.#decide(inspected, signal)
    if (!this.#interrupted(signal))
      this.#set(this.positions.length ? 'holding' : 'scanning', `Watching ${coin.symbol}.`)
  }

  /** Adds contract facts. null = a hard fact ruled it out. */
  async #inspect(scored: ScoredCandidate, signal: AbortSignal): Promise<ScoredCandidate | null> {
    const { engine } = this.#deps
    const inspect = async () => {
      const { mint, symbol } = scored.candidate
      const entry = { mint, symbol }
      this.#checking.set(entry, signal)
      try {
        this.#deps.onChange?.()
        return await engine.enrich(scored.candidate, signal)
      } finally {
        this.#checking.delete(entry)
        this.#deps.onChange?.()
      }
    }
    const coin = await inspect()
    const updated = {
      ...scored,
      candidate: coin,
      score: engine.score(coin, this.#searchSettings()),
    }
    this.#candidates = this.#candidates.map((scored) =>
      scored.candidate.mint === coin.mint ? updated : scored,
    )
    const fact = engine.factCheck(coin, this.#searchSettings(), this.#now())
    if (!fact) return updated
    this.#reject(fact)
    return null
  }

  /** The coin as it is now, and why it cannot be bought at that price, or null. */
  async #atPriceOfNow(
    before: Candidate,
    signal?: AbortSignal,
  ): Promise<{ coin: Candidate; problem: string | null; hasPrice: boolean }> {
    const ticks = await this.#deps.engine
      .fetchPrices([before.mint], signal)
      .catch(() => [] as PriceTick[])
    const tick = ticks.find((entry) => this.#now() - entry.at < FRESH_PRICE_MS)
    if (!tick) return { coin: before, problem: 'No fresh price, so no trade.', hasPrice: false }
    const drift = (tick.priceUsd / before.priceUsd - 1) * 100
    return {
      coin: {
        ...atPrice(before, tick.priceUsd),
        liquidityUsd: tick.liquidityUsd ?? before.liquidityUsd,
      },
      problem:
        Math.abs(drift) > RULES.maxDriftPct
          ? `Price moved ${drift.toFixed(1)}% while it was being checked.`
          : null,
      hasPrice: true,
    }
  }

  /**
   * Buys a coin that a model chose, once it meets every rule of the strategy in charge. The bot never
   * acts on a coin by itself, and a model is not asked again for the trade.
   */
  async #tradeByRule(scored: ScoredCandidate, signal: AbortSignal): Promise<string> {
    const settings = this.settings
    const before = scored.candidate
    const { strategy } = this.pool
    const question = questionOf(this.#infoOf(strategy).exit, settings.hardStopPct)
    void this.#askToCompare(scored, signal)
    const { name } = this.#infoOf(strategy)
    if (!this.#deps.tryouts?.wasPicked?.(before.mint)) return 'Not bought: no model chose it'
    if (fitPctOf(scored, this.#searchSettings(), strategy) < 100)
      return `Chosen. The bot buys it as soon as it meets every rule of ${name}, within six hours`
    const costPct = (await this.#deps.costPct?.(before.mint, usualBuyUsd(settings))) ?? null
    const transferPct = transferCostPct(before)
    if (costPct !== null && transferPct !== null)
      this.#quoted.set(before.mint, costPct + transferPct)
    const { coin, problem } = await this.#atPriceOfNow(before, signal)
    if (this.#interrupted(signal)) return STOPPED
    const decision: Decision = {
      ...{ id: randomUUID(), at: this.#now(), mint: coin.mint, symbol: coin.symbol, question },
      ...{ priceUsd: coin.priceUsd, score: scored.score.total, answers: [], failures: [] },
      ...{ confidence: null, action: 'skip', strategies: [], outcome: null, resolvedAt: null },
      reason: `A model chose it, and it meets every rule of ${name}.`,
    }
    const isPractice = isPaperId(strategy) || !(this.#deps.isProven?.(strategy) ?? false)
    const refused =
      problem ??
      this.#tryToBuy({ ...scored, candidate: coin }, decision, isPractice, before.priceUsd)
    if (!refused) {
      this.#deps.store.saveDecision(decision)
      return BOUGHT
    }
    this.#reject({
      ...{ mint: coin.mint, symbol: coin.symbol, stage: 'risk', check: 'bot', detail: refused },
      ...{ benchMinutes: BOT_AGAIN_MINUTES, at: this.#now() },
    })
    return `Not bought: ${refused}`
  }
  #compared = new Map<string, number>()
  /**
   * A model on this computer says what it would have done, and nothing happens with it. Only so can
   * anyone tell later who trades better. A cloud model is not asked, because that costs usage.
   */
  async #askToCompare(scored: ScoredCandidate, signal: AbortSignal) {
    const { judges, store, usage } = this.#deps
    const coin = scored.candidate
    const active = usage.routing(this.settings).active
    const now = this.#now()
    const isRecent = now - (this.#compared.get(coin.mint) ?? -Infinity) < COMPARE_AGAIN_MS
    if (!active.length || active.some((provider) => provider !== 'local') || isRecent) return
    this.#compared.set(coin.mint, now)
    const question = questionOf(this.#infoOf(this.pool.strategy).exit, this.settings.hardStopPct)
    const wantedBy = scored.signals
      .filter(({ closePct }) => isCloseEnough(closePct))
      .map(({ strategy }) => strategy)
    const { answers, failures } = await judges
      .judge(coin, this.settings, {
        ...{ wantedBy, record: this.#record(), mood: this.#deps.mood?.() ?? null },
        ...{ strategy: this.pool.strategy, question },
      })
      .catch(() => ({ answers: [], failures: [] }))
    if (!answers.length || signal.aborted) return
    const { confidence } = combine(
      answers,
      failures,
      neededOdds(this.settings.minConfidence, question),
    )
    const decision: Decision = {
      ...{ id: randomUUID(), at: now, mint: coin.mint, symbol: coin.symbol, question, confidence },
      ...{ priceUsd: coin.priceUsd, score: scored.score.total, answers, failures },
      ...{ action: 'skip', strategies: [], outcome: null, resolvedAt: null },
      reason: 'Only asked to compare the models with the bot.',
    }
    store.saveDecision(decision)
    this.#pending.push(decision)
  }

  /** isPick: a model chose it out of the feed by itself. The pool then only learns from it. */
  async #decide(scored: ScoredCandidate, signal: AbortSignal, isPick = false): Promise<string> {
    if (this.#isBot) return this.#tradeByRule(scored, signal)
    const settings = this.settings
    const { judges, store } = this.#deps
    const before = scored.candidate
    const sizeUsd = usualBuyUsd(settings)
    const question = questionOf(this.#infoOf(this.pool.strategy).exit, settings.hardStopPct)
    const asked = describeQuestion(question)
    const fitPct = fitPctOf(scored, this.#searchSettings(), this.pool.strategy)
    const isNear = fitPct < 100
    const wantedBy = scored.signals
      .filter(({ closePct }) => isCloseEnough(closePct))
      .map(({ strategy }) => strategy)
    const [{ answers, failures, late }, costPct] = await Promise.all([
      judges.judge(before, settings, {
        ...{ wantedBy, record: this.#record(), mood: this.#deps.mood?.() ?? null },
        ...{ strategy: this.pool.strategy, question },
        ...(isNear ? { fitPct } : {}),
        ...(this.#deps.isBriefingUsed?.()
          ? { briefing: this.#deps.briefing?.(before, this.#failure()) }
          : {}),
      }),
      this.#deps.costPct?.(before.mint, sizeUsd) ?? null,
    ])
    const transferPct = transferCostPct(before)
    if (costPct !== null && transferPct !== null)
      this.#quoted.set(before.mint, costPct + transferPct)
    if (signal.aborted) return STOPPED
    for (const answer of answers)
      this.say(
        answer.provider,
        'info',
        `${before.symbol}: ${Math.round(answer.pUpFirst * 100)}% chance of ${asked}. ${answer.note}`,
        before.mint,
      )
    for (const failure of failures)
      this.say(failure.provider, 'warn', `${before.symbol}: ${failure.error}`, before.mint)
    // Judges take seconds, so decide on the price as it is now.
    const { coin, problem, hasPrice } = await this.#atPriceOfNow(before, signal)
    if (this.#interrupted(signal) || this.pausedUntil !== null) return STOPPED
    const verdict = combine(answers, failures, neededOdds(settings.minConfidence, question))
    // Until a strategy is proven a lower bar is enough, at half size, so there is something to learn.
    // A coin that only nearly meets the rules proves nothing about them, and never costs real money.
    const isPractice =
      isPaperId(this.pool.strategy) ||
      isPick ||
      isNear ||
      !(this.#deps.isProven?.(this.pool.strategy) ?? false)
    const isToLearn =
      isPractice &&
      settings.practiceBuys &&
      !!verdict.isOnlyUnsure &&
      (verdict.confidence ?? 0) >= neededOdds(RULES.practiceConfidence, question)
    const { ok, reason } = problem
      ? { ok: false, reason: problem }
      : { ...verdict, ok: verdict.ok || isToLearn }
    const decision: Decision = {
      id: randomUUID(),
      at: this.#now(),
      mint: coin.mint,
      symbol: coin.symbol,
      priceUsd: coin.priceUsd,
      score: scored.score.total,
      answers,
      failures,
      confidence: verdict.confidence,
      action: 'skip',
      reason,
      strategies: [],
      outcome: null,
      resolvedAt: null,
      question,
    }
    if (ok) {
      const outcome = this.#tryToBuy(
        { ...scored, candidate: coin },
        decision,
        isPractice,
        before.priceUsd,
      )
      if (outcome) decision.reason = outcome
      else if (isToLearn)
        decision.reason = `Bought to learn from, at ${Math.round((verdict.confidence ?? 0) * 100)}% confidence.`
    }
    // Asking about the same coin again in a minute would only use up usage.
    if (decision.action === 'skip' && answers.length && !this.study)
      this.#reject({
        mint: coin.mint,
        symbol: coin.symbol,
        stage: 'judges',
        check: 'judges',
        detail: decision.reason,
        benchMinutes: 20,
        at: this.#now(),
      })
    if (answers.length && hasPrice) {
      store.saveDecision(decision)
      this.#review.judged++
      this.#pending.push(decision)
      void late?.then((more) => this.#hearSecondOpinion(decision, more))
    }
    if (!answers.length) return 'Not bought: no model answered'
    return decision.action === 'buy' ? BOUGHT : `Not bought: ${decision.reason}`
  }

  /** The other model answered after the trade was decided. It can still undo it. */
  #hearSecondOpinion(decision: Decision, answers: JudgeAnswer[]) {
    if (!answers.length || this.control === 'user') return
    decision.answers.push(...answers)
    this.#deps.store.saveDecision(decision)
    const position = this.positions.find((open) => open.decisionId === decision.id)
    if (!position) return
    const heard = this.#mayBeReal(position)
      ? answers.filter(({ provider }) => countsForRealMoney(provider))
      : answers
    if (manipulationRisk(heard) <= RULES.maxManipulated) return
    this.#sell(position, {
      sellFraction: 1,
      reason: 'agent',
      detail: `The second check found a risk of manipulation: ${heard[0]!.note}`,
    })
  }

  /** Real quoted costs when there are any, otherwise the assumed ones. */
  #costsOf(side: 'buy' | 'sell', roundTripPct: number | undefined): Settings {
    const fixedFeeUsd = NETWORK_FEE_USD + (side === 'buy' ? COIN_DEPOSIT_USD : 0)
    return roundTripPct === undefined
      ? this.settings
      : { ...this.settings, feePct: roundTripPct / 2, fixedFeeUsd }
  }
  /** Buys when the strategy in charge or the agents want it. Returns why not, or null once bought. */
  #tryToBuy(
    scored: ScoredCandidate,
    decision: Decision,
    isPractice: boolean,
    /** What the coin cost when the models were asked about it. */
    decidedUsd: number,
  ): string | null {
    const { candidate: coin, signals } = scored
    const refused = this.#whyNotNow(coin)
    if (refused) return refused
    const { strategy } = this.pool
    if (
      isPaperId(strategy) &&
      (!isPractice || !this.#deps.paperSignals?.wants(coin, strategy, this.#now()))
    )
      return 'Waiting for the tested entry on a completed candle.'
    const byRule = signals.some(
      (signal) => isCloseEnough(signal.closePct) && signal.strategy === strategy,
    )
    const byAgents = chosenStrategy(decision.answers) === strategy
    if (!byRule && !byAgents)
      return `${this.#infoOf(strategy).name} trades the pool, and it does not want this coin.`
    const isLowerBar = isPractice && this.settings.practiceBuys
    const minConfidence = neededOdds(
      isLowerBar ? RULES.practiceConfidence : this.settings.minConfidence,
      decision.question ?? USUAL_QUESTION,
    )
    const info = this.#infoOf(strategy)
    const followed = this.#deps.tryouts?.inUse ?? []
    const tooLow = projectedTooLow(
      projectTrade(info, coin, followed),
      info,
      followed,
      this.#deps.isProven?.(strategy) ?? false,
    )
    if (tooLow) return tooLow
    // The bot has no doubts to weigh: a rule is met or it is not.
    const verdict = this.#sizeFor(
      coin,
      decision.confidence ?? minConfidence,
      !isPractice,
      minConfidence,
    )
    if (!verdict.ok) {
      this.say('risk', 'warn', `${coin.symbol}: ${verdict.detail}`, coin.mint)
      return verdict.detail
    }
    const slippage = this.#slippageProblem(coin, verdict.sizeUsd, decidedUsd)
    if (slippage) return `Not bought. ${slippage}`
    const pickedBy = !byRule ? 'agents' : byAgents ? 'both' : 'rule'
    const fitPct = fitPctOf(scored, this.#searchSettings(), strategy)
    this.#buy(strategy, coin, verdict.sizeUsd, decision, {
      pickedBy,
      isPractice,
      fitPct,
      decidedUsd,
    })
    return null
  }
  #slippageProblem(coin: Candidate, sizeUsd: number, decidedUsd: number): string | null {
    const slippagePct = buySlippagePct(decidedUsd, coin, sizeUsd)
    const { maxSlippagePct } = this.settings
    return slippagePct > maxSlippagePct
      ? `Slippage would be ${slippagePct.toFixed(2)}%, more than your limit of ${maxSlippagePct}%.`
      : null
  }
  #sizeFor(coin: Candidate, confidence: number, isProven: boolean, minConfidence: number) {
    return this.#deps.engine.risk({
      ...{ pool: this.pool, strategy: this.pool.strategy, candidate: coin, confidence, isProven },
      open: this.positions,
      settings: { ...this.#costsOf('buy', this.#quoted.get(coin.mint)), minConfidence },
    })
  }
  /** What stops every buy, whoever wants it. */
  #whyNotNow(coin: Candidate): string | null {
    const waiting = this.#deps.whyWait?.()
    if (waiting) return waiting
    if (!this.#deps.store.canBuy) return 'The database is away, so nothing new is bought.'
    const refused = whyNotBuyable(coin, this.settings)
    if (refused) return `Not bought: ${refused}.`
    if (this.#bought.has(coin.mint)) return 'Already bought once, so it is not bought again.'
    if (transferCostPct(coin) === null)
      return 'What the coin takes from every transfer is not known yet, so it is not bought.'
    const costPct = this.#quoted.get(coin.mint)
    if (this.#deps.costPct && costPct === undefined)
      return 'What it costs to trade is unknown, so it is not bought.'
    if (costPct !== undefined && costPct > RULES.maxCostPct)
      return `Buying and selling it costs ${costPct.toFixed(1)}%, more than the ${RULES.maxCostPct}% limit.`
    if (this.#changing) return 'The strategy is being changed, so nothing is bought.'
    return null
  }

  #reject(rejection: Rejection) {
    // That no rule wants a coin now is no reason to keep the agents from it, or to miss it when one
    // does a moment later. Everything else is.
    if (rejection.check !== 'no-entry' && rejection.check !== 'min-score')
      this.#deps.store.bench(rejection.mint, rejection.at + rejection.benchMinutes * MIN)
    this.#deps.onRejected?.(rejection)
    this.#rejections.unshift(rejection)
    this.#review.turnedDownBy[rejection.check] =
      (this.#review.turnedDownBy[rejection.check] ?? 0) + 1
    this.#rejections.length = Math.min(this.#rejections.length, 150)
  }
  #buy(
    strategy: StrategyId,
    coin: Candidate,
    sizeUsd: number,
    /** null: the user chose it. */
    decision: Decision | null,
    {
      pickedBy,
      isPractice,
      fitPct = 100,
      decidedUsd,
    }: { pickedBy: PickedBy; isPractice: boolean; fitPct?: number; decidedUsd: number },
  ) {
    const { position: opened, fill } = this.#deps.engine.buy({
      strategy,
      candidate: coin,
      sizeUsd,
      confidence: decision?.confidence ?? null,
      decisionId: decision?.id ?? null,
      settings: this.#costsOf('buy', this.#quoted.get(coin.mint)),
      now: this.#now(),
      id: randomUUID(),
    })
    const roundTripPct = this.#quoted.get(coin.mint)
    const info = this.#infoOf(strategy)
    const projection = projectTrade(info, coin, this.#deps.tryouts?.inUse ?? [])
    const position: Position = {
      ...{ ...opened, ...ownPlan(info) },
      pool: this.pool.number,
      pickedBy,
      entryMcapUsd: coin.mcapUsd,
      ...(coin.launchpadId === null ? {} : { launchpadId: coin.launchpadId }),
      ...(isPractice ? { isPractice } : {}),
      ...(fitPct < 100 ? { fitPct } : {}),
      ...(roundTripPct === undefined ? {} : { roundTripPct }),
      ...(projection ? { projection } : {}),
    }
    this.#saveTogether(() => {
      this.#deps.store.savePosition(position)
      this.#saveCost(position, 'buy', fill)
      this.#updatePool((pool) => ({ ...pool, cashUsd: pool.cashUsd - position.costUsd }))
    })
    if (decision) {
      decision.action = 'buy'
      decision.strategies.push(strategy)
    }
    this.positions.push(position)
    this.#bought.add(coin.mint)
    this.#review.bought++
    // For real money, Claude and Grok have to agree. No other model is proven enough for that.
    const checkedBy = new Set(
      decision?.answers.flatMap(({ provider }) => (countsForRealMoney(provider) ? [provider] : [])),
    )
    // Real money is never spent on one model's word, or when linked wallets could not be checked.
    if (!isPractice && checkedBy.size > 1 && coin.bundledPct !== null)
      void this.#deps.live?.paperBought(position, decidedUsd)
    this.#revalue()
    this.say(
      'broker',
      'info',
      `Paper buy ${coin.symbol} for $${position.costUsd.toFixed(2)} (${pickedBy === 'user' ? `your choice, sold by the rules of ${strategy}` : strategy}). Price impact ${fill.impactPct.toFixed(2)}%.`,
      coin.mint,
    )
  }
  /** pastAt: it was sold at that moment, by the candles. Its price is old because the sale is. */
  #sell(position: Position, exit: ExitDecision, pastAt?: number) {
    const isStale = this.#now() - position.lastPriceAt >= STALE_MS
    if (isStale && pastAt === undefined && exit.reason !== 'stale-data') {
      if (this.#waitingSales.has(position.id)) return
      this.#waitingSales.set(position.id, exit)
      // A real coin is sold at a real quote, so it does not wait for a price on paper.
      void this.#deps.live?.paperSold(position.id, exit.sellFraction, exit.sellFraction >= 1)
      return this.say(
        'broker',
        'warn',
        `${position.symbol} has no price right now. It is sold at the next one.`,
        position.mint,
      )
    }
    this.#waitingSales.delete(position.id)
    const sale = this.#deps.engine.sell(
      position,
      exit,
      this.#costsOf('sell', position.roundTripPct),
      pastAt ?? this.#now(),
    )
    const trade: Trade | null = sale.trade && {
      ...sale.trade,
      ...(position.pickedBy ? { pickedBy: position.pickedBy } : {}),
      ...(position.entryMcapUsd ? { entryMcapUsd: position.entryMcapUsd } : {}),
      ...(position.isPractice ? { isPractice: true } : {}),
      ...(position.fitPct === undefined ? {} : { fitPct: position.fitPct }),
      ...(position.pool === undefined ? {} : { pool: position.pool }),
      ...(position.projection ? { projection: position.projection } : {}),
    }
    // One step: money that came in while its coin is still held would be counted twice.
    const save = () => {
      this.#saveCost(position, 'sell', sale.fill)
      this.#updatePool((pool) => ({ ...pool, cashUsd: pool.cashUsd + sale.fill.netUsd }))
      if (trade) {
        this.#deps.store.dropPosition(position.id)
        this.#deps.store.addTrade(trade)
      } else this.#deps.store.savePosition(sale.position)
    }
    try {
      this.#saveTogether(save)
    } catch (error) {
      // A real coin does not wait for a disk. Asking twice is harmless: after the first it is gone.
      if (trade) void this.#deps.live?.paperSold(position.id, exit.sellFraction, true)
      throw error
    }
    void this.#deps.live?.paperSold(
      position.id,
      exit.sellFraction,
      trade !== null,
      ...(exit.reason === 'take-profit' ? ([true] as const) : []),
    )
    this.positions = trade
      ? this.positions.filter((open) => open.id !== position.id)
      : this.positions.map((open) => (open.id === position.id ? sale.position : open))
    if (trade)
      this.say(
        'broker',
        trade.pnlUsd >= 0 ? 'good' : 'bad',
        `Closed ${position.symbol} (${position.strategy}): ${money(trade.pnlUsd)}, ${trade.pnlPct.toFixed(1)}%. ${exit.detail}`,
        position.mint,
      )
    else
      this.say(
        'broker',
        'good',
        `Sold ${Math.round(exit.sellFraction * 100)}% of ${position.symbol} (${position.strategy}). ${exit.detail}`,
        position.mint,
      )
    this.#revalue()
  }
  #saveCost({ id, roundTripPct }: Position, side: Fill['side'], { feeUsd, impactPct, at }: Fill) {
    const isEstimate = roundTripPct === undefined
    this.#deps.store.saveCost({ tradeId: id, at, side, feeUsd, impactPct, isEstimate })
  }
  /** All of it is saved, or none. When it fails, the pool is what it was as well. */
  #saveTogether(work: () => void) {
    const before = this.pool
    try {
      this.#deps.store.together(work)
    } catch (error) {
      this.pool = before
      throw error
    }
  }
  #updatePool(change: (pool: Pool) => Pool) {
    const changed = change(this.pool)
    if (!this.#hasGuessedBalances) this.#deps.store.savePool(changed)
    this.pool = changed
  }
  #revalue() {
    const inTradesUsd = this.positions.reduce(
      (total, position) =>
        total +
        this.#deps.engine.liquidationValue(position, this.#costsOf('sell', position.roundTripPct)),
      0,
    )
    const equityUsd = this.pool.cashUsd + inTradesUsd
    this.pool = { ...this.pool, equityUsd, peakUsd: Math.max(this.pool.peakUsd, equityUsd) }
  }

  /** What is being looked up, and since when. A trade waits for it before anything else is decided. */
  #lookingBack = new Map<string, { since: number; isDone: boolean }>()
  /**
   * After a time without prices, the candles come first: a coin may have passed its stop and be up
   * again. A price that is under the stop right now does not wait for that.
   */
  #hasGap(position: Position, tick: PriceTick): boolean {
    const { barsSince, engine } = this.#deps
    if (!barsSince || tick.at - position.lastPriceAt <= GAP_MS) return false
    if (this.#waitingSales.has(position.id)) return false
    const now = this.#now()
    if (engine.exit(engine.mark(position, tick), this.settings, now)?.reason === 'stop')
      return false
    const looking = this.#lookingBack.get(position.id)
    return !looking || (!looking.isDone && now - looking.since < LOOK_BACK_MS)
  }
  async #lookBack({ id, lastPriceAt }: Position) {
    if (this.#lookingBack.has(id)) return
    const looking = { since: this.#now(), isDone: false }
    this.#lookingBack.set(id, looking)
    const position = this.positions.find((open) => open.id === id)!
    const bars = await this.#deps.barsSince!(position, lastPriceAt).catch(() => null)
    looking.isDone = true
    // It may have been sold meanwhile, or the look back took too long and the desk went on.
    const open = this.positions.find((entry) => entry.id === id)
    if (!open || open.lastPriceAt !== lastPriceAt) return void this.#lookingBack.delete(id)
    const found = bars && catchUp(open, this.settings, bars, this.#now())
    if (!found?.last)
      return this.say(
        'desk',
        'warn',
        `${open.symbol} had no price for a while, and its candles could not be read. Whether it passed its stop then is not known.`,
        open.mint,
      )
    for (const { exit, price, at } of found.sales) {
      const held = this.positions.find((entry) => entry.id === id)
      if (held) this.#sell({ ...held, lastPrice: price, lastPriceAt: at }, exit, at)
    }
    const { last, peakPrice, doubtedAt, isFirstUnsure } = found
    if (isFirstUnsure)
      this.say(
        'desk',
        'warn',
        `${open.symbol} touched its stop or a target around the moment the app lost its prices. Whether that was before or after is not known, so nothing was sold because of it.`,
        open.mint,
      )
    if (doubtedAt !== null)
      this.say(
        'desk',
        'warn',
        `${open.symbol} leapt for one candle while the app had no prices. Nothing confirms that price, so it was not used, and whether a target was reached is not known.`,
        open.mint,
      )
    this.positions = this.positions.map((entry) =>
      entry.id === id
        ? { ...entry, lastPrice: last.price, lastPriceAt: this.#now(), peakPrice }
        : entry,
    )
    this.#lookingBack.delete(id)
    this.#revalue()
    this.#deps.onChange?.()
  }

  async priceTick() {
    if (this.#pricing) return
    this.#pricing = true
    try {
      const now = this.#now()
      if (midnight(now) !== this.#day) {
        this.#day = midnight(now)
        this.#deps.store.forgetCallsBefore(this.#day)
        this.#startDay()
      }
      const withPending = now - this.#lastPendingPrice > 10_000
      const mints = new Set(this.positions.map((position) => position.mint))
      const selected = this.#deps.terminal.state.coin?.details.mint
      if (withPending) {
        for (const decision of this.#pending) mints.add(decision.mint)
        for (const mint of this.#deps.tryouts?.mints ?? []) mints.add(mint)
        this.#lastPendingPrice = now
      }
      if (this.positions.length) mints.add(HEARTBEAT)
      const displayOnly = selected && !mints.has(selected)
      if (displayOnly) mints.add(selected)
      if (mints.size) {
        const prices = await this.#deps.engine
          .fetchPrices([...mints])
          .catch(() => [] as PriceTick[])
        if (selected) this.#deps.terminal.onPrices?.(prices, this.#now())
        // A quote requested only for the chart is not a trading heartbeat.
        const ticks = displayOnly ? prices.filter(({ mint }) => mint !== selected) : prices
        const askedForMs = ticks.length ? Math.min(ROUND_MS, now - this.#askedAt) : 0
        this.#askedAt = now
        const at = new Map(ticks.map((tick) => [tick.mint, tick]))
        for (const id of this.positions.map((position) => position.id)) {
          // Re-read: the user may have closed it while prices were loading.
          const position = this.positions.find((position) => position.id === id)
          if (!position) continue
          const tick = at.get(position.mint)
          if (tick && this.#hasGap(position, tick)) {
            void this.#lookBack(position)
            continue
          }
          if (tick) this.#lookingBack.delete(id)
          const marked = tick
            ? this.#deps.engine.mark(position, tick)
            : withoutPrice(position, askedForMs)
          this.positions = this.positions.map((position) =>
            position.id === id ? marked : position,
          )
          this.#deps.store.savePosition(marked)
          const exit =
            this.#waitingSales.get(id) ??
            this.#deps.engine.exit(marked, this.settings, this.#now()) ??
            (this.#deps.paperSignals?.leaves(marked, this.#now())
              ? {
                  sellFraction: 1,
                  reason: 'strategy' as const,
                  detail: 'The completed candle met the tested exit.',
                }
              : null)
          // Without a new price only a write-off is possible. Anything else waits for one.
          if (exit && (tick || exit.reason === 'stale-data')) this.#sell(marked, exit)
        }
        if (withPending) {
          this.#resolve(at)
          this.#deps.tryouts?.onPrices(ticks)
        }
      }
      this.#revalue()
      const { dailyLossLimitPct } = this.settings
      if (this.pool.equityUsd <= this.pool.dayStartEquityUsd * (1 - dailyLossLimitPct / 100))
        for (const position of [...this.positions])
          this.#sell(position, {
            sellFraction: 1,
            reason: 'daily-loss',
            detail: `The pool reached its ${dailyLossLimitPct}% daily loss limit.`,
          })
      this.#reviewStrategy()
      if (this.running && !this.#hasGuessedBalances && now - this.#lastEquityAt > 5 * MIN) {
        this.#lastEquityAt = now
        this.#updatePool((pool) => pool)
        this.#deps.store.addEquity({
          at: now,
          pool: this.pool.number,
          equityUsd: this.pool.equityUsd,
        })
      }
      this.checkUsage()
      this.#deps.onChange?.()
    } catch (error) {
      this.say('desk', 'bad', `Price check failed: ${(error as Error).message}`)
    } finally {
      this.#pricing = false
    }
  }

  /** Marks each past decision right or wrong, bought or not, so the judges can be graded. */
  #resolve(at: Map<string, PriceTick>) {
    const now = this.#now()
    this.#pending = this.#pending.filter((decision) => {
      const { targetPct, stopPct, minutes } = decision.question ?? USUAL_QUESTION
      const tick = at.get(decision.mint)
      const seenAt = this.#seenAt.get(decision.id) ?? decision.at
      // After a longer time without prices nobody knows which came first.
      const isMissed = now - seenAt > GAP_MS
      const movePct = tick ? (tick.priceUsd / decision.priceUsd - 1) * 100 : 0
      const outcome = isMissed
        ? null
        : movePct >= targetPct
          ? true
          : movePct <= -stopPct
            ? false
            : null
      if (tick) this.#seenAt.set(decision.id, now)
      if (outcome === null && !isMissed && now - decision.at < minutes * MIN) return true
      this.#seenAt.delete(decision.id)
      Object.assign(decision, { outcome, resolvedAt: now })
      this.#deps.store.saveDecision(decision)
      return false
    })
  }

  /** The one feed: every coin within the limits, best first. */
  rank(coins: Candidate[], excluded?: (coin: Candidate, reason: string) => void): RankedCoin[] {
    const known = {
      held: new Set(this.positions.map((position) => position.mint)),
      bought: this.#bought,
      benched: this.#deps.store.benched(this.#now()),
      shown: new Set(
        this.#ranked.flatMap(({ coin, status }) => (status === 'small' ? [] : [coin.mint])),
      ),
    }
    return rankCoins(coins, this.#searchSettings(), known, this.#now(), this.#feedPlan(), excluded)
  }

  snapshot(): Omit<
    DeskSnapshot,
    | 'signIns'
    | 'marketFeed'
    | 'pickResults'
    | 'lookResults'
    | 'traders'
    | 'mood'
    | 'trialScores'
    | 'briefing'
    | 'pictures'
    | 'viewOnly'
    | 'coinCounts'
    | 'systemCheck'
    | 'saved'
    | 'local'
    | 'database'
    | 'launchpads'
    | 'terminal'
    | 'live'
  > {
    const now = this.#now()
    const { usage, store, engine } = this.#deps
    return {
      mode: this.#mode,
      modeDetail: this.#detail,
      running: this.running,
      control: this.control,
      study: this.study,
      pausedUntil: this.pausedUntil,
      usage: usage.all(this.settings, now),
      agents: this.#deps.judges.activity,
      tuning: this.#tuning,
      strategyRecord: this.#record(),
      agentPicks: this.#deps.tryouts?.picks ?? {
        ...{ label: 'picks', measured: 0, following: 0, avgPct: null, wonPct: null, bar: 0 },
      },
      originRecord: this.#origins(),
      targetRecord: this.#deps.tryouts?.targets ?? [],
      pilotSteps: this.#pilot.steps,
      routing: usage.routing(this.settings, now),
      pool: this.pool,
      pools: this.#summaries(),
      switches: store.strategySwitches().toReversed(),
      failure: this.#failure(),
      recentTrades: windowTrades(this.pool, store.trades()),
      comparing: this.#comparing && !this.#comparing.signal.aborted ? this.#comparing.coins : [],
      checking: [...this.#checking].flatMap(([coin, signal]) => (signal.aborted ? [] : [coin])),
      positions: this.positions,
      candidates: this.#candidates,
      rejections: this.#rejections,
      scannedTotal: this.#scanned,
      decisions: store.decisions(40).toReversed().map(withoutOldBriefing),
      trades: store.trades(50).toReversed(),
      feed: this.#feed,
      strategies: engine.strategies,
      settings: this.settings,
      lastScanAt: this.#lastScan,
      nextScanAt: this.#nextScan,
    }
  }
  #summaries() {
    const { store } = this.#deps
    const ended = store.pools().filter(({ endedAt }) => endedAt !== null)
    return summariesOf([...ended, this.pool], store.trades())
  }
  analytics(): DeskReport {
    const { engine, store } = this.#deps
    const trades = store.trades()
    const now = this.#now()
    const report = engine.analytics({
      trades,
      decisions: store.decisions(),
      equity: store.equity(),
      settings: this.settings,
      pools: this.#summaries(),
      now,
    })
    const projections = [projectBalance(this.pool, trades, now)]
    return { ...report, projections }
  }
  /** Ends its clocks and nothing else, as a crash would. Open trades stay open. */
  abandon() {
    clearInterval(this.#priceTimer)
    if (this.running) this.stop()
  }
  shutdown() {
    clearInterval(this.#priceTimer)
    if (this.positions.length) this.closeAll('shutdown', 'The app was closed.')
    if (this.running) this.stop()
  }
}

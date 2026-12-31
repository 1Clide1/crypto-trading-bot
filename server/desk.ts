import { randomUUID } from 'node:crypto'
import type { Engine } from '../shared/engine.ts'
import type {
  Account,
  Candidate,
  Decision,
  DeskMode,
  DeskReport,
  DeskSnapshot,
  ExitDecision,
  FeedEvent,
  Fill,
  JudgeAnswer,
  LaunchpadAccess,
  PickedBy,
  Position,
  PriceTick,
  RankedCoin,
  Rejection,
  ScoredCandidate,
  Settings,
  StrategyId,
  Tuning,
} from '../shared/types.ts'
import { transferCostPct } from './engine/fills.ts'
import { accessOf, atPrice, whyHidden, whyNotBuyable } from '../shared/coinRules.ts'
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
import { projectBalance } from './projection.ts'
import type { Judges } from './agents/judges.ts'
import type { Terminal } from './terminal.ts'
import type { LiveBroker } from './live/broker.ts'
import type { Tryouts } from './tryouts.ts'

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
/** Always has a price, so an answer without it means the source is down, not the coin. */
const HEARTBEAT = 'So11111111111111111111111111111111111111112'
/** One failed round counts for at most this much silence, however long ago the last one was. */
const ROUND_MS = 10_000
const OUTCOME_WINDOW = 60 * MIN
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
  judges: Pick<Judges, 'judge' | 'prepare' | 'activity' | 'tune' | 'steer'>
  terminal: Pick<Terminal, 'state' | 'look' | 'gesture' | 'showFeed' | 'scroll' | 'showCoin'>
  coins: {
    byMint(mints: string[], signal?: AbortSignal): Promise<Candidate[]>
  }
  /** Follows every coin a strategy wants, to learn what works. */
  tryouts?: Pick<
    Tryouts,
    'note' | 'mints' | 'onPrices' | 'record' | 'origins' | 'targets' | 'clear'
  >
  /** Repeats trades with real money when the user has turned that on. */
  live?: Pick<LiveBroker, 'paperBought' | 'paperSold'>
  /** What a round trip in this coin costs right now, in percent. null = could not be priced. */
  costPct?: (mint: string, usd: number) => Promise<number | null>
  now?: () => number
  onChange?: () => void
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
  #pilotedAt = 0
  #pilot: Pilot
  /** While it is the user, the agents do nothing except run stops. */
  control: 'agents' | 'user' = 'agents'
  pausedUntil: number | null = null
  study: { mint: string; symbol: string } | null = null
  positions: Position[]
  accounts: Account[]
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
      ask: (request) => this.#deps.judges.steer(request, this.settings),
      mayAct: () => this.#mayPilot(),
      onStep: () => this.#deps.onChange?.(),
    })
    this.#now = deps.now ?? Date.now
    this.settings = deps.store.settings()
    this.positions = deps.store.positions()
    this.#hasGuessedBalances = !deps.store.knowsBalances
    const saved = deps.store.accounts()
    this.accounts = deps.engine.strategies.map(
      (strategy) =>
        saved.find((account) => account.strategy === strategy.id) ?? this.#openAccount(strategy.id),
    )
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
    for (const { mint, lastPrice } of this.positions) priceGuard.remember(mint, lastPrice)
  }
  #openAccount(strategy: StrategyId): Account {
    const bank = this.settings.bankPerStrategyUsd
    const account = {
      strategy,
      startUsd: bank,
      cashUsd: bank,
      dayStartEquityUsd: bank,
      dayStartedAt: midnight(this.#now()),
      equityUsd: bank,
    }
    // Balances that could not be read yet are not replaced by new ones.
    if (this.#deps.store.knowsBalances) this.#deps.store.saveAccount(account)
    return account
  }
  /** The daily loss limit counts from midnight, also when the app was closed at midnight. */
  #startDay() {
    for (const { strategy, dayStartedAt } of this.accounts)
      if (dayStartedAt !== this.#day)
        this.#account(strategy, (account) => ({
          ...account,
          dayStartEquityUsd: account.equityUsd,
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
    const { store, engine } = this.#deps
    if (!store.knowsBalances) return
    if (this.#hasGuessedBalances) {
      this.#hasGuessedBalances = false
      this.settings = store.settings()
      this.positions = store.positions()
      const saved = store.accounts()
      this.accounts = engine.strategies.map(
        ({ id }) => saved.find(({ strategy }) => strategy === id) ?? this.#openAccount(id),
      )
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
  /** Starts by itself once a model is signed in, unless the user pressed Stop. */
  startIfReady() {
    if (this.running || this.stoppedByUser || !this.settings.autoStart) return
    if (this.control === 'user' || !this.#deps.usage.routing(this.settings).active.length) return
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
      scroll: (direction) => {
        terminal.scroll(direction)
        return Promise.resolve('Scrolled')
      },
      openCoin: async (mint) => {
        if (!(await terminal.gesture(`coin:${mint}`))) return TAKEN
        const shown = await terminal.showCoin(mint)
        return shown ? `Its page is open: ${shown}` : 'It did not open'
      },
      considerBuying: async () =>
        (await terminal.gesture('buy')) ? this.#considerOpenCoin(this.#abort.signal) : TAKEN,
      sell: async (positionId, reason) =>
        (await terminal.gesture('sell')) ? this.#sellForAgent(positionId, reason) : TAKEN,
    }
  }
  #sellForAgent(positionId: string, reason: string): string {
    const position = this.positions.find((open) => open.id === positionId)
    if (!position) return 'It was already closed'
    this.#sell(position, {
      sellFraction: 1,
      reason: 'agent',
      detail: `An agent sold it: ${reason}`,
    })
    return 'Sold on paper'
  }
  /** Puts the coin on screen through the same filters, judges and limits as any other. */
  async #considerOpenCoin(signal: AbortSignal): Promise<string> {
    const { coins, engine, store, terminal } = this.#deps
    const mint = terminal.state.coin?.details.mint
    const coin = (await coins.byMint(mint ? [mint] : [], signal))[0]
    if (!coin) return 'No market data for this coin yet'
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
        ? { candidate: coin, score: engine.score(coin, this.#searchSettings()), signals: [] }
        : null)
    if (!passed) return `Turned down: ${rejections[0]?.detail ?? 'filters'}`
    const inspected = await this.#inspect(passed, signal)
    if (!inspected) return 'Turned down by a safety check'
    await this.#decide(inspected, signal)
    const decision = this.#pending.findLast((entry) => entry.mint === coin.mint)
    return decision?.action === 'buy'
      ? 'Bought on paper'
      : `Not bought: ${decision?.reason ?? 'no answer'}`
  }
  #mayPilot() {
    return (
      this.running &&
      !this.study &&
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
  #feedPlan() {
    return this.settings.agentTuning ? this.#tuning : null
  }
  #origins() {
    return this.#deps.tryouts?.origins ?? { launchpads: [], bundles: [] }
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
    this.#tuning = tuning
    const isSame =
      describePlan(tuning) ===
        describePlan(before ?? { style: 'any', prefer: [], launchpad: null }) &&
      JSON.stringify(tuning.changes) === JSON.stringify(before?.changes ?? {})
    this.say(
      tuning.provider,
      'info',
      `${isSame ? 'Kept the feed' : 'Changed the feed'}: looking for ${describePlan(tuning)}. ${tuning.reason}`,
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
    this.#tuning = null
    this.#tuningTurn = Symbol()
    this.settings = settings
    this.#deps.store.saveSettings(settings)
    this.#deps.onChange?.()
  }
  resetPaper() {
    if (this.running || this.positions.length)
      throw new Error('Stop the desk and close open positions first.')
    this.#deps.store.startAgain(this.#now())
    this.#bought = new Set()
    this.accounts = this.accounts.map((account) => this.#openAccount(account.strategy))
    this.say(
      'desk',
      'info',
      'Started again with new balances. Earlier trades and lessons are kept.',
    )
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
    const ready = ranked.filter(({ status }) => status === 'ready').map(({ coin }) => coin.mint)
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
      const key = `${usage.provider}:${usage.level}:${usage.resetsAt}`
      if ((usage.level !== 'warn' && usage.level !== 'stop') || this.#warned.has(key)) continue
      this.#warned.add(key)
      const who = usage.provider === 'claude' ? 'Claude' : 'Grok'
      const used = usage.usedPct === null ? '' : `${Math.round(usage.usedPct)}%, `
      this.say(
        usage.provider,
        usage.level === 'stop' ? 'bad' : 'warn',
        `${who} usage: ${used}${usage.windowLabel}. ${usage.resetsAt ? `Resets ${clock(usage.resetsAt)}.` : 'Reset time unknown.'}`,
      )
    }
    const routing = this.#deps.usage.routing(this.settings, now)
    if (this.#routeDetail && routing.detail !== this.#routeDetail && this.running)
      this.say('desk', routing.active.length === 2 ? 'info' : 'warn', routing.detail)
    this.#routeDetail = routing.detail
    if (routing.active.length > 0) {
      if (this.pausedUntil !== null) {
        this.pausedUntil = null
        if (this.running) this.say('desk', 'good', `Usage is back. ${routing.detail}`)
      }
      return true
    }
    if (this.positions.length)
      this.closeAll('usage-limit', 'No model has usage left, so the position was closed.')
    if (this.running && this.control === 'agents') {
      const resets = all
        .filter((usage) => usage.configured && usage.resetsAt !== null)
        .map((usage) => usage.resetsAt!)
      this.pausedUntil = resets.length ? Math.min(...resets) : now + 10 * MIN
      this.#set('paused', `Out of model usage. Resumes ${clock(this.pausedUntil)}.`)
    }
    return false
  }

  async scan() {
    if (this.#scanning === this.#abort || !this.running || this.control === 'user') return
    this.#scanning = this.#abort
    await Promise.race([this.#piloting, sleep(PILOT_PATIENCE_MS)])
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
      const busy = new Set(this.positions.map((position) => position.strategy))
      if (engine.strategies.every((strategy) => busy.has(strategy.id)))
        return this.#set('holding', 'Every strategy has an open position.')
      this.#set('scanning', 'Reading the market.')
      this.#lastScan = this.#now()
      if (this.study) return await this.#studyCoin(abort.signal)
      const universe = await engine.fetchUniverse(abort.signal)
      this.#scanned += universe.length
      const funnel = engine.funnel(universe, settings, store.benched(this.#now()), this.#now())
      funnel.rejections.forEach((rejection) => this.#reject(rejection))
      if (this.#interrupted(abort.signal)) return
      const pool = funnel.survivors.filter(
        (scored) =>
          whyNotBuyable(scored.candidate, this.settings) === null &&
          !this.#bought.has(scored.candidate.mint) &&
          scored.signals.some((signal) => signal.enter && !busy.has(signal.strategy)),
      )
      this.#candidates = funnel.survivors.slice(0, 12)
      this.#review.scans++
      this.#review.coinsChecked += universe.length
      this.#review.passedFilters += funnel.survivors.length
      this.say(
        'desk',
        'info',
        `Checked ${universe.length} coins. ${funnel.survivors.length} passed, ${pool.length} worth a closer look.`,
      )
      const plan = this.#feedPlan() ?? undefined
      const best = pool.toSorted((left, right) => priorityOf(right, plan) - priorityOf(left, plan))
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
    this.#set('judging', `Asking the judges about ${coin.symbol}.`)
    await this.#decide(inspected, signal)
    if (!this.#interrupted(signal))
      this.#set(this.positions.length ? 'holding' : 'scanning', `Watching ${coin.symbol}.`)
  }

  /** Adds contract facts. null = a hard fact ruled it out. */
  async #inspect(scored: ScoredCandidate, signal: AbortSignal): Promise<ScoredCandidate | null> {
    const { engine } = this.#deps
    const coin = await engine.enrich(scored.candidate, signal)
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

  async #decide(scored: ScoredCandidate, signal: AbortSignal) {
    const settings = this.settings
    const { engine, judges, store } = this.#deps
    const before = scored.candidate
    const sizeUsd = settings.bankPerStrategyUsd * (settings.maxPositionPct / 100)
    const wantedBy = scored.signals.filter(({ enter }) => enter).map(({ strategy }) => strategy)
    const [{ answers, failures, late }, costPct] = await Promise.all([
      judges.judge(before, settings, { wantedBy, record: this.#record() }),
      this.#deps.costPct?.(before.mint, sizeUsd) ?? null,
    ])
    const transferPct = transferCostPct(before)
    if (costPct !== null && transferPct !== null)
      this.#quoted.set(before.mint, costPct + transferPct)
    if (signal.aborted) return
    for (const answer of answers)
      this.say(
        answer.provider,
        'info',
        `${before.symbol}: ${Math.round(answer.pUpFirst * 100)}% chance of +10% before -10%. ${answer.note}`,
        before.mint,
      )
    for (const failure of failures)
      this.say(failure.provider, 'warn', `${before.symbol}: ${failure.error}`, before.mint)
    // Judges take seconds, so decide on the price as it is now.
    const ticks = await engine.fetchPrices([before.mint], signal).catch(() => [] as PriceTick[])
    const tick = ticks.find((entry) => this.#now() - entry.at < FRESH_PRICE_MS)
    if (this.#interrupted(signal) || this.pausedUntil !== null) return
    const verdict = combine(answers, failures, settings.minConfidence)
    const drift = tick ? (tick.priceUsd / before.priceUsd - 1) * 100 : 0
    const isPractice =
      settings.practiceBuys &&
      !!verdict.isOnlyUnsure &&
      (verdict.confidence ?? 0) >= RULES.practiceConfidence
    const { ok, reason } = !tick
      ? { ok: false, reason: 'No fresh price, so no trade.' }
      : Math.abs(drift) > RULES.maxDriftPct
        ? { ok: false, reason: `Price moved ${drift.toFixed(1)}% while it was being checked.` }
        : { ...verdict, ok: verdict.ok || isPractice }
    const coin: Candidate = tick
      ? {
          ...atPrice(before, tick.priceUsd),
          liquidityUsd: tick.liquidityUsd ?? before.liquidityUsd,
        }
      : before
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
    }
    if (ok) {
      const outcome = this.#tryToBuy({ ...scored, candidate: coin }, decision, isPractice)
      if (outcome) decision.reason = outcome
      else if (isPractice)
        decision.reason = `Practice trade at ${Math.round((verdict.confidence ?? 0) * 100)}% confidence.`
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
    if (answers.length && tick) {
      store.saveDecision(decision)
      this.#review.judged++
      this.#pending.push(decision)
      void late?.then((more) => this.#hearSecondOpinion(decision, more))
    }
  }

  /** The other model answered after the trade was decided. It can still undo it. */
  #hearSecondOpinion(decision: Decision, answers: JudgeAnswer[]) {
    if (!answers.length || this.control === 'user') return
    decision.answers.push(...answers)
    this.#deps.store.saveDecision(decision)
    const position = this.positions.find((open) => open.decisionId === decision.id)
    if (!position || manipulationRisk(answers) <= RULES.maxManipulated) return
    this.#sell(position, {
      sellFraction: 1,
      reason: 'agent',
      detail: `The second check found a risk of manipulation: ${answers[0]!.note}`,
    })
  }

  /** Real quoted costs when there are any, otherwise the assumed ones. */
  #costsOf(side: 'buy' | 'sell', roundTripPct: number | undefined): Settings {
    const fixedFeeUsd = NETWORK_FEE_USD + (side === 'buy' ? COIN_DEPOSIT_USD : 0)
    return roundTripPct === undefined
      ? this.settings
      : { ...this.settings, feePct: roundTripPct / 2, fixedFeeUsd }
  }
  /** Buys with the first suitable strategy. Returns why not, or null once bought. */
  #tryToBuy(scored: ScoredCandidate, decision: Decision, isPractice: boolean): string | null {
    const { candidate: coin, signals } = scored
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
    const byStrength = signals
      .filter((signal) => signal.enter)
      .toSorted((left, right) => right.strength - left.strength)
      .map((signal) => signal.strategy)
    const agreed = chosenStrategy(decision.answers)
    const finished = Map.groupBy(this.#deps.store.trades(), (trade) => trade.strategy)
    const isLosing = (strategy: StrategyId) => {
      const own = this.#record().find((entry) => entry.strategy === strategy)
      return own !== undefined && own.measured >= RULES.enoughCoins && (own.avgPct ?? 0) < 0
    }
    const mayPractice = (strategy: StrategyId) =>
      (finished.get(strategy)?.length ?? 0) < RULES.practiceTrades && !isLosing(strategy)
    const wanted = [...new Set([...(agreed ? [agreed] : []), ...byStrength])]
    const choices = isPractice ? wanted.filter(mayPractice) : wanted
    if (isPractice && wanted.length && !choices.length) return decision.reason
    const minConfidence = isPractice ? RULES.practiceConfidence : this.settings.minConfidence
    const verdicts = choices.map((strategy) => ({
      strategy,
      verdict: this.#deps.engine.risk({
        account: this.accounts.find((account) => account.strategy === strategy)!,
        strategy,
        candidate: coin,
        confidence: decision.confidence!,
        open: this.positions,
        settings: { ...this.#costsOf('buy', this.#quoted.get(coin.mint)), minConfidence },
      }),
    }))
    const chosen = verdicts.find(({ verdict }) => verdict.ok)
    if (!chosen) {
      for (const { verdict } of verdicts)
        this.say('risk', 'warn', `${coin.symbol}: ${verdict.detail}`, coin.mint)
      return verdicts[0]?.verdict.detail ?? 'No strategy wants to buy it now.'
    }
    const byRule = byStrength.includes(chosen.strategy)
    const pickedBy = !byRule ? 'agents' : chosen.strategy === agreed ? 'both' : 'rule'
    this.#buy(chosen.strategy, coin, chosen.verdict.sizeUsd, decision, { pickedBy, isPractice })
    return null
  }

  #reject(rejection: Rejection) {
    this.#deps.store.bench(rejection.mint, rejection.at + rejection.benchMinutes * MIN)
    this.#rejections.unshift(rejection)
    this.#review.turnedDownBy[rejection.check] =
      (this.#review.turnedDownBy[rejection.check] ?? 0) + 1
    this.#rejections.length = Math.min(this.#rejections.length, 150)
  }
  #buy(
    strategy: StrategyId,
    coin: Candidate,
    sizeUsd: number,
    decision: Decision,
    { pickedBy, isPractice }: { pickedBy: PickedBy; isPractice: boolean },
  ) {
    const { position: opened, fill } = this.#deps.engine.buy({
      strategy,
      candidate: coin,
      sizeUsd,
      confidence: decision.confidence,
      decisionId: decision.id,
      settings: this.#costsOf('buy', this.#quoted.get(coin.mint)),
      now: this.#now(),
      id: randomUUID(),
    })
    const roundTripPct = this.#quoted.get(coin.mint)
    const position: Position = {
      ...opened,
      pickedBy,
      entryMcapUsd: coin.mcapUsd,
      ...(coin.launchpadId === null ? {} : { launchpadId: coin.launchpadId }),
      ...(isPractice ? { isPractice } : {}),
      ...(roundTripPct === undefined ? {} : { roundTripPct }),
    }
    decision.action = 'buy'
    decision.strategies.push(strategy)
    this.positions.push(position)
    this.#bought.add(coin.mint)
    this.#review.bought++
    const checkedBy = new Set(decision.answers.map(({ provider }) => provider))
    // Real money is never spent on one model's word, or when linked wallets could not be checked.
    if (!isPractice && checkedBy.size > 1 && coin.bundledPct !== null)
      void this.#deps.live?.paperBought(position)
    this.#deps.store.savePosition(position)
    this.#saveCost(position, 'buy', fill)
    this.#account(strategy, (account) => ({
      ...account,
      cashUsd: account.cashUsd - position.costUsd,
    }))
    this.#revalue()
    this.say(
      'broker',
      'info',
      `${isPractice ? 'Practice' : 'Paper'} buy ${coin.symbol} for $${position.costUsd.toFixed(2)} (${strategy}). Price impact ${fill.impactPct.toFixed(2)}%.`,
      coin.mint,
    )
  }
  #sell(position: Position, exit: ExitDecision) {
    if (this.#now() - position.lastPriceAt >= STALE_MS && exit.reason !== 'stale-data') {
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
      this.#now(),
    )
    void this.#deps.live?.paperSold(position.id, exit.sellFraction, sale.trade !== null)
    this.#saveCost(position, 'sell', sale.fill)
    this.#account(position.strategy, (account) => ({
      ...account,
      cashUsd: account.cashUsd + sale.fill.netUsd,
    }))
    if (sale.trade) {
      this.positions = this.positions.filter((open) => open.id !== position.id)
      this.#deps.store.dropPosition(position.id)
      this.#deps.store.addTrade({
        ...sale.trade,
        ...(position.pickedBy ? { pickedBy: position.pickedBy } : {}),
        ...(position.entryMcapUsd ? { entryMcapUsd: position.entryMcapUsd } : {}),
        ...(position.isPractice ? { isPractice: true } : {}),
      })
      this.say(
        'broker',
        sale.trade.pnlUsd >= 0 ? 'good' : 'bad',
        `Closed ${position.symbol} (${position.strategy}): ${money(sale.trade.pnlUsd)}, ${sale.trade.pnlPct.toFixed(1)}%. ${exit.detail}`,
        position.mint,
      )
    } else {
      this.positions = this.positions.map((open) =>
        open.id === position.id ? sale.position : open,
      )
      this.#deps.store.savePosition(sale.position)
      this.say(
        'broker',
        'good',
        `Sold ${Math.round(exit.sellFraction * 100)}% of ${position.symbol} (${position.strategy}). ${exit.detail}`,
        position.mint,
      )
    }
    this.#revalue()
  }
  #saveCost({ id, roundTripPct }: Position, side: Fill['side'], { feeUsd, impactPct, at }: Fill) {
    const isEstimate = roundTripPct === undefined
    this.#deps.store.saveCost({ tradeId: id, at, side, feeUsd, impactPct, isEstimate })
  }
  #account(id: StrategyId, change: (account: Account) => Account) {
    this.accounts = this.accounts.map((account) =>
      account.strategy === id ? change(account) : account,
    )
    if (this.#hasGuessedBalances) return
    this.#deps.store.saveAccount(this.accounts.find((account) => account.strategy === id)!)
  }
  #revalue() {
    this.accounts = this.accounts.map((account) => ({
      ...account,
      equityUsd:
        account.cashUsd +
        this.positions
          .filter((position) => position.strategy === account.strategy)
          .reduce(
            (total, position) =>
              total +
              this.#deps.engine.liquidationValue(
                position,
                this.#costsOf('sell', position.roundTripPct),
              ),
            0,
          ),
    }))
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
      if (withPending) {
        for (const decision of this.#pending) mints.add(decision.mint)
        for (const mint of this.#deps.tryouts?.mints ?? []) mints.add(mint)
        this.#lastPendingPrice = now
      }
      if (mints.size) {
        if (this.positions.length) mints.add(HEARTBEAT)
        const ticks = await this.#deps.engine.fetchPrices([...mints]).catch(() => [] as PriceTick[])
        const askedForMs = ticks.length ? Math.min(ROUND_MS, now - this.#askedAt) : 0
        this.#askedAt = now
        const at = new Map(ticks.map((tick) => [tick.mint, tick]))
        for (const id of this.positions.map((position) => position.id)) {
          // Re-read: the user may have closed it while prices were loading.
          const position = this.positions.find((position) => position.id === id)
          if (!position) continue
          const tick = at.get(position.mint)
          const marked = tick
            ? this.#deps.engine.mark(position, tick)
            : withoutPrice(position, askedForMs)
          this.positions = this.positions.map((position) =>
            position.id === id ? marked : position,
          )
          this.#deps.store.savePosition(marked)
          const exit =
            this.#waitingSales.get(id) ?? this.#deps.engine.exit(marked, this.settings, this.#now())
          // Without a new price only a write-off is possible. Anything else waits for one.
          if (exit && (tick || exit.reason === 'stale-data')) this.#sell(marked, exit)
        }
        if (withPending) {
          this.#resolve(at)
          this.#deps.tryouts?.onPrices(ticks)
        }
      }
      this.#revalue()
      for (const account of this.accounts) {
        if (
          account.equityUsd >
          account.dayStartEquityUsd * (1 - this.settings.dailyLossLimitPct / 100)
        )
          continue
        for (const position of this.positions.filter(
          (position) => position.strategy === account.strategy,
        ))
          this.#sell(position, {
            sellFraction: 1,
            reason: 'daily-loss',
            detail: `${account.strategy} reached its ${this.settings.dailyLossLimitPct}% daily loss limit.`,
          })
      }
      if (this.running && !this.#hasGuessedBalances && now - this.#lastEquityAt > 5 * MIN) {
        this.#lastEquityAt = now
        for (const account of this.accounts)
          this.#deps.store.addEquity({
            at: now,
            strategy: account.strategy,
            equityUsd: account.equityUsd,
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
      const move = (at.get(decision.mint)?.priceUsd ?? NaN) / decision.priceUsd - 1
      const outcome = move >= 0.1 ? true : move <= -0.1 ? false : null
      if (outcome === null && now - decision.at < OUTCOME_WINDOW) return true
      Object.assign(decision, { outcome, resolvedAt: now })
      this.#deps.store.saveDecision(decision)
      return false
    })
  }

  /** The one feed: every coin within the limits, best first. */
  rank(coins: Candidate[]): RankedCoin[] {
    const known = {
      held: new Set(this.positions.map((position) => position.mint)),
      bought: this.#bought,
      benched: this.#deps.store.benched(this.#now()),
      shown: new Set(
        this.#ranked.flatMap(({ coin, status }) => (status === 'small' ? [] : [coin.mint])),
      ),
    }
    return rankCoins(
      coins,
      this.#searchSettings(),
      known,
      this.#now(),
      this.#feedPlan() ?? undefined,
    )
  }

  snapshot(): Omit<
    DeskSnapshot,
    'signIns' | 'marketFeed' | 'pickResults' | 'database' | 'launchpads' | 'terminal' | 'live'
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
      originRecord: this.#origins(),
      targetRecord: this.#deps.tryouts?.targets ?? [],
      pilotSteps: this.#pilot.steps,
      routing: usage.routing(this.settings, now),
      accounts: this.accounts,
      positions: this.positions,
      candidates: this.#candidates,
      rejections: this.#rejections,
      scannedTotal: this.#scanned,
      decisions: store.decisions(40).toReversed(),
      trades: store.trades(50).toReversed(),
      feed: this.#feed,
      strategies: engine.strategies,
      settings: this.settings,
      lastScanAt: this.#lastScan,
      nextScanAt: this.#nextScan,
    }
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
      now,
    })
    const projections = this.accounts.map((account) => projectBalance(account, trades, now))
    return { ...report, projections }
  }
  shutdown() {
    clearInterval(this.#priceTimer)
    if (this.positions.length) this.closeAll('shutdown', 'The app was closed.')
    if (this.running) this.stop()
  }
}

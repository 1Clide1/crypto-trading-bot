import { randomUUID } from 'node:crypto'
import type { Engine } from '../shared/engine.ts'
import type {
  AxiomStats,
  Account,
  Candidate,
  Decision,
  DeskMode,
  DeskReport,
  DeskSnapshot,
  ExitDecision,
  FeedEvent,
  PickedBy,
  Position,
  PriceTick,
  Rejection,
  ScoredCandidate,
  Settings,
  StrategyId,
  Tuning,
} from '../shared/types.ts'
import type { Store } from './store.ts'
import type { UsageTracker } from './agents/usage.ts'
import { agreedStrategy, combine } from './agents/judges.ts'
import { Pilot } from './agents/pilot.ts'
import type { PilotHands } from './agents/pilot.ts'
import type { SearchReview } from './agents/tuning.ts'
import { projectBalance } from './projection.ts'
import type { Judges } from './agents/judges.ts'
import type { AxiomWindow } from './browser/axiom.ts'
import { TERMINAL_TABS } from './terminal.ts'
import type { Terminal } from './terminal.ts'
import type { LiveBroker } from './live/broker.ts'

const MIN = 60_000
const REVIEW_EVERY = 15 * MIN
const emptyReview = (): SearchReview => ({
  scans: 0,
  coinsChecked: 0,
  passedFilters: 0,
  judged: 0,
  bought: 0,
  turnedDownBy: {},
})
/** How long a scan lets an agent finish what it is doing in the window. */
const PILOT_PATIENCE_MS = 15_000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** Sending a swap costs well under a cent; this rounds up. */
const NETWORK_FEE_USD = 0.005
/** Solana keeps about this much for every new coin a wallet holds. */
const COIN_DEPOSIT_USD = 0.125
const FRESH_PRICE_MS = 10_000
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
  axiom: Pick<
    AxiomWindow,
    | 'state'
    | 'detail'
    | 'url'
    | 'browserId'
    | 'showCoin'
    | 'readPulse'
    | 'showFeed'
    | 'control'
    | 'look'
    | 'switchTab'
    | 'scroll'
    | 'openCoin'
    | 'pointAtOrder'
    | 'openPool'
    | 'pointer'
  >
  /** The app's own screen, used whenever Axiom is not. */
  terminal: Pick<
    Terminal,
    'state' | 'look' | 'gesture' | 'showFeed' | 'showTab' | 'scroll' | 'showCoin'
  >
  coins: {
    byMint(mints: string[], signal?: AbortSignal): Promise<Candidate[]>
    byPool(pools: string[], signal?: AbortSignal): Promise<Candidate[]>
  }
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
  /** Replaced whenever the user takes back the filters, so a late review is recognised. */
  #tuningTurn = Symbol()
  #review: SearchReview = emptyReview()
  #reviewedAt = 0
  #piloting: Promise<void> | null = null
  #pilotedAt = 0
  #pilot: Pilot
  practice = false
  pausedUntil: number | null = null
  study: { mint: string; symbol: string } | null = null
  positions: Position[]
  accounts: Account[]
  /** Coins that were ever bought. They are never bought again, whatever the result. */
  #bought: Set<string>
  #quoted = new Map<string, number>()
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
  #routeDetail = ''
  #warned = new Set<string>()

  constructor(deps: DeskDeps) {
    this.#deps = deps
    this.#pilot = new Pilot({
      hands: () => (this.practice ? this.#terminalHands() : this.#axiomHands()),
      positions: () => this.positions,
      ask: (request) => this.#deps.judges.steer(request, this.settings),
      mayAct: () => this.#mayPilot(),
      onStep: () => this.#deps.onChange?.(),
    })
    this.#now = deps.now ?? Date.now
    this.settings = deps.store.settings()
    this.positions = deps.store.positions()
    const saved = deps.store.accounts()
    this.accounts = deps.engine.strategies.map(
      (strategy) =>
        saved.find((account) => account.strategy === strategy.id) ?? this.#newAccount(strategy.id),
    )
    this.#bought = new Set([...this.positions, ...deps.store.trades()].map((entry) => entry.mint))
    this.#pending = deps.store.decisions().filter((decision) => decision.resolvedAt === null)
    this.#day = midnight(this.#now())
    this.#priceTimer = setInterval(() => void this.priceTick(), 3000)
    if (this.positions.length)
      this.say(
        'desk',
        'warn',
        `Resumed ${this.positions.length} open paper position(s) from the last session.`,
      )
  }

  #newAccount(strategy: StrategyId): Account {
    const bank = this.settings.bankPerStrategyUsd
    return { strategy, startUsd: bank, cashUsd: bank, dayStartEquityUsd: bank, equityUsd: bank }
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

  start(practice: boolean) {
    if (this.running) return
    if (!practice && this.#deps.axiom.state !== 'signed-in')
      throw new Error('Sign in to Axiom first, or start in practice mode.')
    const route = this.#deps.usage.routing(this.settings)
    if (route.active.length === 0) throw new Error(route.detail)
    this.running = true
    this.stoppedByUser = false
    this.#reviewedAt = this.#now()
    this.#deps.judges.prepare(this.settings)
    this.practice = practice
    this.pausedUntil = null
    this.#abort = new AbortController()
    this.#deps.axiom.control = 'agents'
    this.say(
      'desk',
      'info',
      practice
        ? 'Started on live market data. Paper money only.'
        : 'Started. The desk is driving the Axiom window. Paper money only.',
    )
    this.#schedule(0)
  }
  /** Starts by itself once Axiom and a model are signed in, unless the user pressed Stop. */
  startIfReady(axiomTested: boolean) {
    const { axiom, usage } = this.#deps
    if (this.running || this.stoppedByUser || !this.settings.autoStart) return
    if (axiom.control === 'user' || usage.routing(this.settings).active.length === 0) return
    if (axiom.state === 'signed-in' && axiomTested) this.start(false)
    else if (axiom.state === 'closed' || axiom.state === 'error') this.start(true)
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
  /** The user takes the window. Anything the agents were in the middle of is dropped. */
  /** The browser commands an agent may give, each ending in a plain sentence it can learn from. */
  #terminalHands(): PilotHands {
    const { terminal } = this.#deps
    const TAKEN = 'The user took over'
    return {
      look: () => Promise.resolve(terminal.look()),
      openFeed: async () => {
        if (!(await terminal.gesture('feed'))) return TAKEN
        terminal.showFeed()
        return 'The feed is open'
      },
      switchTab: async (name) => {
        const tab = TERMINAL_TABS.find((known) => known === name)
        if (!tab) return 'Tab not found'
        if (!(await terminal.gesture(`tab:${tab}`))) return TAKEN
        await terminal.showTab(tab)
        return `Showing ${tab}`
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
  #axiomHands(): PilotHands {
    const { axiom } = this.#deps
    return {
      look: () => axiom.look(),
      openFeed: () => axiom.showFeed().then(() => 'The feed is open'),
      switchTab: async (tab) => ((await axiom.switchTab(tab)) ? `Showing ${tab}` : 'Tab not found'),
      scroll: (direction) => axiom.scroll(direction).then(() => 'Scrolled'),
      openCoin: async (pool) => {
        if (!(await axiom.openCoin(pool))) return 'It did not open'
        const { axiom: stats } = await axiom.showCoin(pool)
        const share = (name: string, value: number | null | undefined) =>
          value == null ? `${name} unknown` : `${name} ${value}%`
        const cap = stats?.mcapUsd
          ? `$${Math.round(stats.mcapUsd).toLocaleString('en-US')}`
          : 'unknown'
        return `Its page is open: market cap ${cap}, ${share('bundlers', stats?.bundlersPct)}, ${share('top 10', stats?.top10Pct)}`
      },
      considerBuying: () => this.#considerOpenCoin(this.#abort.signal),
      sell: async (positionId, reason) => {
        const position = this.positions.find((open) => open.id === positionId)
        if (position?.pairAddress) await axiom.pointAtOrder('sell', position.pairAddress)
        return this.#sellForAgent(positionId, reason)
      },
    }
  }
  /** Puts the coin on screen through the same filters, judges and limits as any other. */
  async #considerOpenCoin(signal: AbortSignal): Promise<string> {
    const { axiom, coins, engine, store, terminal } = this.#deps
    const pool = axiom.openPool
    const mint = terminal.state.coin?.details.mint
    const found = this.practice
      ? await coins.byMint(mint ? [mint] : [], signal)
      : await coins.byPool(pool ? [pool] : [], signal)
    const coin = found[0]
    if (!coin) return 'No market data for this coin yet'
    if (this.#bought.has(coin.mint)) return 'Already bought once'
    if (store.benched(this.#now()).has(coin.mint)) return 'It was turned down recently'
    const { survivors, rejections } = engine.funnel(
      [coin],
      this.#searchSettings(),
      new Set(),
      this.#now(),
    )
    const passed = survivors[0]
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
    const { axiom } = this.#deps
    return (
      this.running &&
      !this.study &&
      this.settings.agentPilot &&
      axiom.control === 'agents' &&
      (this.practice || axiom.state === 'signed-in') &&
      this.pausedUntil === null
    )
  }
  /** One agent command. Skipped while a scan is using the window. */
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

  takeOver() {
    if (this.#deps.axiom.control === 'user') return
    this.#deps.axiom.control = 'user'
    this.#abort.abort()
    if (this.#scanTimer) clearTimeout(this.#scanTimer)
    this.#nextScan = null
    this.#set(
      'handed-over',
      'You are in control. The agents have stopped. Open paper positions keep their stops.',
    )
    this.say('desk', 'warn', 'You took over. The agents stopped.')
  }
  /** Gives the window back. The agents start a fresh loop and keep nothing from before. */
  handBack() {
    if (this.#deps.axiom.control === 'agents') return
    this.#deps.axiom.control = 'agents'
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
    if (this.running && this.#deps.axiom.control === 'agents') this.#schedule(0)
  }
  /** The user's filters, with the agents' current adjustments on top. */
  #searchSettings(): Settings {
    return this.settings.agentTuning
      ? { ...this.settings, ...this.#tuning?.changes }
      : this.settings
  }
  resetTuning() {
    this.#tuning = null
    this.#tuningTurn = Symbol()
    this.#review = emptyReview()
    this.#reviewedAt = this.#now()
    this.say('desk', 'info', 'Search filters are back to your settings.')
  }
  async #reviewSearch(signal: AbortSignal) {
    const { judges } = this.#deps
    const due = this.#now() - this.#reviewedAt >= REVIEW_EVERY && this.#review.scans >= 5
    if (!this.settings.agentTuning || !due || !this.checkUsage()) return
    const turn = this.#tuningTurn
    const tuning = await judges.tune(this.settings, this.#searchSettings(), this.#review)
    this.#reviewedAt = this.#now()
    if (this.#interrupted(signal) || !tuning || turn !== this.#tuningTurn) return
    this.#review = emptyReview()
    const same = JSON.stringify(tuning.changes) === JSON.stringify(this.#tuning?.changes ?? {})
    if (same) return this.say(tuning.provider, 'info', `Kept the search filters. ${tuning.reason}`)
    this.#tuning = tuning
    this.say(tuning.provider, 'info', `Adjusted the search filters. ${tuning.reason}`)
  }
  updateSettings(settings: Settings) {
    this.#tuning = null
    this.#tuningTurn = Symbol()
    this.settings = settings
    this.#deps.store.saveSettings(settings)
    this.#deps.onChange?.()
  }
  resetPaper() {
    if (this.running || this.positions.length)
      throw new Error('Stop the desk and close open positions first.')
    this.#deps.store.resetPaper()
    this.#bought = new Set()
    this.#pending = []
    this.accounts = this.accounts.map((account) => this.#newAccount(account.strategy))
    this.say('desk', 'info', 'Paper results cleared.')
  }

  #schedule(ms: number) {
    if (!this.running || this.#deps.axiom.control === 'user') return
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
    if (this.running && this.#deps.axiom.control === 'agents') {
      const resets = all
        .filter((usage) => usage.configured && usage.resetsAt !== null)
        .map((usage) => usage.resetsAt!)
      this.pausedUntil = resets.length ? Math.min(...resets) : now + 10 * MIN
      this.#set('paused', `Out of model usage. Resumes ${clock(this.pausedUntil)}.`)
    }
    return false
  }

  async scan() {
    if (this.#scanning === this.#abort || !this.running || this.#deps.axiom.control === 'user')
      return
    this.#scanning = this.#abort
    await Promise.race([this.#piloting, sleep(PILOT_PATIENCE_MS)])
    if (this.#interrupted(this.#scanning.signal)) return
    const settings = this.#searchSettings()
    const { engine, store, axiom } = this.#deps
    const abort = this.#abort
    try {
      if (!this.checkUsage()) return
      if (!this.practice && axiom.state !== 'signed-in')
        return this.#set('paused', `Your turn: ${axiom.detail}`)
      const busy = new Set(this.positions.map((position) => position.strategy))
      if (engine.strategies.every((strategy) => busy.has(strategy.id)))
        return this.#set('holding', 'Every strategy has an open position.')
      this.#set('scanning', 'Reading the market.')
      this.#lastScan = this.#now()
      if (this.study) return await this.#studyCoin(abort.signal)
      const universe = await this.#market(abort.signal)
      this.#scanned += universe.length
      const funnel = engine.funnel(universe, settings, store.benched(this.#now()), this.#now())
      funnel.rejections.forEach((rejection) => this.#reject(rejection))
      if (this.#interrupted(abort.signal)) return
      const pool = funnel.survivors.filter(
        (scored) =>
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
      // Facts first, then every surviving coin is judged at the same time.
      const ready = (
        await Promise.all(pool.slice(0, 3).map((scored) => this.#inspect(scored, abort.signal)))
      ).filter((ready) => ready !== null)
      if (this.#interrupted(abort.signal)) return
      if (ready.length && this.checkUsage()) {
        this.#set(
          'judging',
          `Asking the judges about ${ready.map((scored) => scored.candidate.symbol).join(', ')}.`,
        )
        await Promise.all(ready.map((scored) => this.#decide(scored, abort.signal)))
      }
      if (!this.practice) await axiom.showFeed()
      await this.#reviewSearch(abort.signal)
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

  /** Coins on Axiom's Pulse page, the public trending lists, or both. */
  async #market(signal: AbortSignal): Promise<Candidate[]> {
    const { engine, axiom, coins } = this.#deps
    const usePulse = !this.practice && this.settings.coinSource !== 'trending'
    const pulse = usePulse
      ? await axiom
          .readPulse()
          .then((pools) => coins.byPool(pools, signal))
          .catch(() => [])
      : []
    if (usePulse && !pulse.length)
      this.say('browser', 'warn', 'No coins could be read from Pulse this time.')
    if (this.settings.coinSource === 'pulse' && !this.practice) return pulse
    const seen = new Set(pulse.map((coin) => coin.mint))
    return [
      ...pulse,
      ...(await engine.fetchUniverse(signal)).filter((coin) => !seen.has(coin.mint)),
    ]
  }

  /** Study mode skips the market filter, so every look at the coin teaches something. */
  async #studyCoin(signal: AbortSignal) {
    const { engine, coins } = this.#deps
    const coin = (await coins.byMint([this.study!.mint], signal))[0]
    if (!coin)
      return this.#set('scanning', `No fresh data for ${this.study!.symbol}. Trying again soon.`)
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

  /** Prefers what Axiom shows, unless it is so far from public data that it was probably misread. */
  #withAxiomFigures(coin: Candidate, stats: AxiomStats | null): Candidate {
    const prefer = (shown: number | null | undefined, known: number, name: string) => {
      if (shown == null || !(known > 0)) return known
      if (shown < known * 2 && shown > known / 2) return shown
      this.say(
        'browser',
        'warn',
        `${coin.symbol}: Axiom's ${name} looks misread. Using public data.`,
      )
      return known
    }
    return {
      ...coin,
      axiom: stats,
      bundlerPct: stats?.bundlersPct ?? null,
      mcapUsd: prefer(stats?.mcapUsd, coin.mcapUsd, 'market cap'),
      liquidityUsd: prefer(stats?.liquidityUsd, coin.liquidityUsd, 'liquidity'),
    }
  }

  /** Adds contract facts and Axiom's bundler share. null = a hard fact ruled it out. */
  async #inspect(scored: ScoredCandidate, signal: AbortSignal): Promise<ScoredCandidate | null> {
    const { engine, axiom } = this.#deps
    const facts = await engine.enrich(scored.candidate, signal)
    const stats =
      !this.practice && facts.pairAddress ? (await axiom.showCoin(facts.pairAddress)).axiom : null
    const coin = this.#withAxiomFigures(facts, stats)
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
    const [{ answers, failures }, costPct] = await Promise.all([
      judges.judge(before, settings),
      this.#deps.costPct?.(before.mint, sizeUsd) ?? null,
    ])
    if (costPct !== null) this.#quoted.set(before.mint, costPct)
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
    if (this.#interrupted(signal)) return
    const verdict = combine(answers, failures, settings.minConfidence)
    const drift = tick ? (tick.priceUsd / before.priceUsd - 1) * 100 : 0
    const { ok, reason } = !tick
      ? { ok: false, reason: 'No fresh price, so no trade.' }
      : Math.abs(drift) > 5
        ? { ok: false, reason: `Price moved ${drift.toFixed(1)}% while it was being checked.` }
        : verdict
    const coin: Candidate = tick
      ? {
          ...before,
          priceUsd: tick.priceUsd,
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
      const outcome = this.#tryToBuy({ ...scored, candidate: coin }, decision)
      if (outcome) decision.reason = outcome
    } else if (answers.length && !this.study)
      this.#reject({
        mint: coin.mint,
        symbol: coin.symbol,
        stage: 'judges',
        check: 'judges',
        detail: reason,
        benchMinutes: 20,
        at: this.#now(),
      })
    if (answers.length && tick) {
      store.saveDecision(decision)
      this.#review.judged++
      this.#pending.push(decision)
    }
  }

  /** Real quoted costs when there are any, otherwise the assumed ones. */
  #costsOf(side: 'buy' | 'sell', roundTripPct: number | undefined): Settings {
    const fixedFeeUsd = NETWORK_FEE_USD + (side === 'buy' ? COIN_DEPOSIT_USD : 0)
    return roundTripPct === undefined
      ? this.settings
      : { ...this.settings, feePct: roundTripPct / 2, fixedFeeUsd }
  }
  /** Buys with the first suitable strategy. Returns why not, or null once bought. */
  #tryToBuy(scored: ScoredCandidate, decision: Decision): string | null {
    const { candidate: coin, signals } = scored
    if (this.#bought.has(coin.mint)) return 'Already bought once, so it is not bought again.'
    const byStrength = signals
      .filter((signal) => signal.enter)
      .toSorted((left, right) => right.strength - left.strength)
      .map((signal) => signal.strategy)
    const agreed = agreedStrategy(decision.answers)
    const choices = [...new Set([...(agreed ? [agreed] : []), ...byStrength])]
    const verdicts = choices.map((strategy) => ({
      strategy,
      verdict: this.#deps.engine.risk({
        account: this.accounts.find((account) => account.strategy === strategy)!,
        strategy,
        candidate: coin,
        confidence: decision.confidence!,
        open: this.positions,
        settings: this.#costsOf('buy', this.#quoted.get(coin.mint)),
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
    this.#buy(chosen.strategy, coin, chosen.verdict.sizeUsd, decision, pickedBy)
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
    pickedBy: PickedBy,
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
      ...(roundTripPct === undefined ? {} : { roundTripPct }),
    }
    decision.action = 'buy'
    decision.strategies.push(strategy)
    this.positions.push(position)
    this.#bought.add(coin.mint)
    this.#review.bought++
    void this.#deps.live?.paperBought(position)
    this.#deps.store.savePosition(position)
    this.#account(strategy, (account) => ({
      ...account,
      cashUsd: account.cashUsd - position.costUsd,
    }))
    this.#revalue()
    if (coin.pairAddress && !this.practice) void this.#rehearseOrder(coin.symbol, coin.pairAddress)
    this.say(
      'broker',
      'info',
      `Paper buy ${coin.symbol} for $${position.costUsd.toFixed(2)} (${strategy}). Price impact ${fill.impactPct.toFixed(2)}%.`,
      coin.mint,
    )
  }
  /** Checks that the script could find Axiom's real button, without pressing it. */
  async #rehearseOrder(symbol: string, pool: string) {
    const label = await this.#deps.axiom.pointAtOrder('buy', pool).catch(() => null)
    this.say(
      'browser',
      label ? 'info' : 'warn',
      label
        ? `Found Axiom's "${label}" button for ${symbol}. Not pressed: this is paper money.`
        : `Could not find Axiom's buy button for ${symbol}.`,
    )
  }
  #sell(position: Position, exit: ExitDecision) {
    const sale = this.#deps.engine.sell(
      position,
      exit,
      this.#costsOf('sell', position.roundTripPct),
      this.#now(),
    )
    void this.#deps.live?.paperSold(position.id, exit.sellFraction, sale.trade !== null)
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
  #account(id: StrategyId, change: (account: Account) => Account) {
    this.accounts = this.accounts.map((account) =>
      account.strategy === id ? change(account) : account,
    )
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
        this.#deps.store.dropCallsBefore(this.#day)
        for (const account of this.accounts)
          this.#account(account.strategy, (account) => ({
            ...account,
            dayStartEquityUsd: account.equityUsd,
          }))
      }
      const withPending = now - this.#lastPendingPrice > 10_000
      const mints = new Set(this.positions.map((position) => position.mint))
      if (withPending) {
        for (const decision of this.#pending) mints.add(decision.mint)
        this.#lastPendingPrice = now
      }
      if (mints.size) {
        const ticks = await this.#deps.engine.fetchPrices([...mints]).catch(() => [] as PriceTick[])
        const at = new Map(ticks.map((tick) => [tick.mint, tick]))
        for (const id of this.positions.map((position) => position.id)) {
          // Re-read: the user may have closed it while prices were loading.
          const position = this.positions.find((position) => position.id === id)
          if (!position) continue
          const tick = at.get(position.mint)
          const marked = tick ? this.#deps.engine.mark(position, tick) : position
          this.positions = this.positions.map((position) =>
            position.id === id ? marked : position,
          )
          this.#deps.store.savePosition(marked)
          const exit = this.#deps.engine.exit(marked, this.settings, this.#now())
          if (exit) this.#sell(marked, exit)
        }
        if (withPending) this.#resolve(at)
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
      if (this.running && now - this.#lastEquityAt > 5 * MIN) {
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

  snapshot(): Omit<
    DeskSnapshot,
    'browsers' | 'attachPort' | 'connection' | 'signIns' | 'marketFeed' | 'terminal' | 'live'
  > {
    const now = this.#now()
    const { axiom, usage, store, engine } = this.#deps
    return {
      mode: this.#mode,
      modeDetail: this.#detail,
      running: this.running,
      practice: this.practice,
      control: axiom.control,
      study: this.study,
      pausedUntil: this.pausedUntil,
      axiom: {
        state: axiom.state,
        detail: axiom.detail,
        url: axiom.url,
        browserId: axiom.browserId,
      },
      usage: usage.all(this.settings, now),
      agents: this.#deps.judges.activity,
      tuning: this.#tuning,
      pilotSteps: this.#pilot.steps,
      pointer: axiom.pointer,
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

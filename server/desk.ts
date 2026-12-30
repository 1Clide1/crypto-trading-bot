import { randomUUID } from 'node:crypto'
import type { Engine } from '../shared/engine.ts'
import type {
  Account,
  Candidate,
  Decision,
  DeskMode,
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
} from '../shared/types.ts'
import type { Store } from './store.ts'
import type { UsageTracker } from './agents/usage.ts'
import { agreedStrategy, combine } from './agents/judges.ts'
import type { Judges } from './agents/judges.ts'
import type { AxiomWindow } from './browser/axiom.ts'

const MIN = 60_000
const OUTCOME_WINDOW = 60 * MIN
const money = (n: number) => `${n < 0 ? '-' : '+'}$${Math.abs(n).toFixed(2)}`
const midnight = (now: number) => {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
const clock = (t: number) =>
  new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })

export interface DeskDeps {
  engine: Engine
  store: Store
  usage: UsageTracker
  judges: Pick<Judges, 'judge'>
  axiom: Pick<
    AxiomWindow,
    'state' | 'detail' | 'url' | 'browserId' | 'showCoin' | 'readPulse' | 'control'
  >
  coins: {
    byMint(mints: string[], signal?: AbortSignal): Promise<Candidate[]>
    byPool(pools: string[], signal?: AbortSignal): Promise<Candidate[]>
  }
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
  practice = false
  pausedUntil: number | null = null
  study: { mint: string; symbol: string } | null = null
  positions: Position[]
  accounts: Account[]
  #d: DeskDeps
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

  constructor(d: DeskDeps) {
    this.#d = d
    this.#now = d.now ?? Date.now
    this.settings = d.store.settings()
    this.positions = d.store.positions()
    const saved = d.store.accounts()
    this.accounts = d.engine.strategies.map(
      (s) => saved.find((a) => a.strategy === s.id) ?? this.#newAccount(s.id),
    )
    this.#pending = d.store.decisions().filter((x) => x.resolvedAt === null)
    this.#day = midnight(this.#now())
    this.#priceTimer = setInterval(() => void this.priceTick(), 2000)
    if (this.positions.length)
      this.say(
        'desk',
        'warn',
        `Resumed ${this.positions.length} open paper position(s) from the last session.`,
      )
  }

  #newAccount(strategy: StrategyId): Account {
    const b = this.settings.bankPerStrategyUsd
    return { strategy, startUsd: b, cashUsd: b, dayStartEquityUsd: b, equityUsd: b }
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
    this.#d.onChange?.()
  }
  #set(mode: DeskMode, detail: string) {
    this.#mode = mode
    this.#detail = detail
    this.#d.onChange?.()
  }

  start(practice: boolean) {
    if (this.running) return
    if (!practice && this.#d.axiom.state !== 'signed-in')
      throw new Error('Sign in to Axiom first, or start in practice mode.')
    const route = this.#d.usage.routing(this.settings)
    if (route.active.length === 0) throw new Error(route.detail)
    this.running = true
    this.practice = practice
    this.pausedUntil = null
    this.#abort = new AbortController()
    this.#d.axiom.control = 'agents'
    this.say(
      'desk',
      'info',
      practice
        ? 'Started in practice mode on public market data. Bundler share is unknown without Axiom.'
        : 'Started. The desk is driving the Axiom window. Paper money only.',
    )
    this.#schedule(0)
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
    for (const p of [...this.positions]) this.#sell(p, { sellFraction: 1, reason, detail })
  }
  closeOne(id: string) {
    const p = this.positions.find((x) => x.id === id)
    if (p) this.#sell(p, { sellFraction: 1, reason: 'manual', detail: 'You closed it.' })
  }
  /** The user takes the window. Anything the agents were in the middle of is dropped. */
  takeOver() {
    if (this.#d.axiom.control === 'user') return
    this.#d.axiom.control = 'user'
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
    if (this.#d.axiom.control === 'agents') return
    this.#d.axiom.control = 'agents'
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
      const c = (await this.#d.coins.byMint([mint]))[0]
      if (!c)
        throw new Error('No market data for that address. Check that it is a Solana token address.')
      this.study = { mint: c.mint, symbol: c.symbol }
    }
    this.#candidates = []
    this.say(
      'desk',
      'info',
      this.study
        ? `Study mode: watching only ${this.study.symbol}.`
        : 'Study mode off. Watching the whole market.',
    )
    if (this.running && this.#d.axiom.control === 'agents') this.#schedule(0)
  }
  updateSettings(s: Settings) {
    this.settings = s
    this.#d.store.saveSettings(s)
    this.#d.onChange?.()
  }
  resetPaper() {
    if (this.running || this.positions.length)
      throw new Error('Stop the desk and close open positions first.')
    this.#d.store.resetPaper()
    this.#pending = []
    this.accounts = this.accounts.map((a) => this.#newAccount(a.strategy))
    this.say('desk', 'info', 'Paper results cleared.')
  }

  #schedule(ms: number) {
    if (!this.running || this.#d.axiom.control === 'user') return
    if (this.#scanTimer) clearTimeout(this.#scanTimer)
    this.#nextScan = this.#now() + ms
    const run = this.#abort
    this.#scanTimer = setTimeout(
      () =>
        void this.scan().finally(() => {
          if (run === this.#abort) this.#schedule(this.settings.scanSeconds * 1000)
        }),
      ms,
    )
  }

  /** Handles a model running low or out. Returns false when no model is left. */
  checkUsage(): boolean {
    const now = this.#now()
    const all = this.#d.usage.all(this.settings, now)
    for (const u of all) {
      const key = `${u.provider}:${u.level}:${u.resetsAt}`
      if ((u.level !== 'warn' && u.level !== 'stop') || this.#warned.has(key)) continue
      this.#warned.add(key)
      const who = u.provider === 'claude' ? 'Claude' : 'Grok'
      const used = u.usedPct === null ? '' : `${Math.round(u.usedPct)}%, `
      this.say(
        u.provider,
        u.level === 'stop' ? 'bad' : 'warn',
        `${who} usage: ${used}${u.windowLabel}. ${u.resetsAt ? `Resets ${clock(u.resetsAt)}.` : 'Reset time unknown.'}`,
      )
    }
    const r = this.#d.usage.routing(this.settings, now)
    if (this.#routeDetail && r.detail !== this.#routeDetail && this.running)
      this.say('desk', r.active.length === 2 ? 'info' : 'warn', r.detail)
    this.#routeDetail = r.detail
    if (r.active.length > 0) {
      if (this.pausedUntil !== null) {
        this.pausedUntil = null
        if (this.running) this.say('desk', 'good', `Usage is back. ${r.detail}`)
      }
      return true
    }
    if (this.positions.length)
      this.closeAll('usage-limit', 'No model has usage left, so the position was closed.')
    if (this.running && this.#d.axiom.control === 'agents') {
      const resets = all.filter((u) => u.configured && u.resetsAt !== null).map((u) => u.resetsAt!)
      this.pausedUntil = resets.length ? Math.min(...resets) : now + 10 * MIN
      this.#set('paused', `Out of model usage. Resumes ${clock(this.pausedUntil)}.`)
    }
    return false
  }

  async scan() {
    if (this.#scanning === this.#abort || !this.running || this.#d.axiom.control === 'user') return
    this.#scanning = this.#abort
    const s = this.settings
    const { engine, store, axiom } = this.#d
    const abort = this.#abort
    try {
      if (!this.checkUsage()) return
      if (!this.practice && axiom.state !== 'signed-in')
        return this.#set('paused', `Your turn: ${axiom.detail}`)
      const busy = new Set(this.positions.map((p) => p.strategy))
      if (engine.strategies.every((x) => busy.has(x.id)))
        return this.#set('holding', 'Every strategy has an open position.')
      this.#set('scanning', 'Reading the market.')
      this.#lastScan = this.#now()
      if (this.study) return await this.#studyCoin(abort.signal)
      const universe = await this.#market(abort.signal)
      this.#scanned += universe.length
      const held = new Set(this.positions.map((p) => p.mint))
      const f = engine.funnel(universe, s, store.benched(this.#now()), this.#now())
      f.rejections.forEach((r) => this.#reject(r))
      if (this.#interrupted(abort.signal)) return
      const pool = f.survivors.filter(
        (x) =>
          !held.has(x.candidate.mint) && x.signals.some((g) => g.enter && !busy.has(g.strategy)),
      )
      this.#candidates = f.survivors.slice(0, 12)
      this.say(
        'desk',
        'info',
        `Checked ${universe.length} coins. ${f.survivors.length} passed, ${pool.length} worth a closer look.`,
      )
      // Facts first, then every surviving coin is judged at the same time.
      const ready = (
        await Promise.all(pool.slice(0, 3).map((x) => this.#inspect(x, abort.signal)))
      ).filter((x) => x !== null)
      if (this.#interrupted(abort.signal)) return
      if (ready.length && this.checkUsage()) {
        this.#set(
          'judging',
          `Asking the judges about ${ready.map((x) => x.candidate.symbol).join(', ')}.`,
        )
        await Promise.all(ready.map((x) => this.#decide(x, abort.signal)))
      }
      if (!this.#interrupted(abort.signal) && this.pausedUntil === null)
        this.#set(
          this.positions.length ? 'holding' : 'scanning',
          this.positions.length
            ? `${this.positions.length} open. Checking prices every 2 seconds.`
            : 'Waiting for the next scan.',
        )
    } catch (e) {
      if (!this.#interrupted(abort.signal)) {
        this.say('desk', 'warn', `Scan failed: ${(e as Error).message}`)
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
    const { engine, axiom, coins } = this.#d
    const usePulse = !this.practice && this.settings.coinSource !== 'trending'
    const pulse = usePulse
      ? await axiom
          .readPulse()
          .then((p) => coins.byPool(p, signal))
          .catch(() => [])
      : []
    if (usePulse && !pulse.length)
      this.say('browser', 'warn', 'No coins could be read from Pulse this time.')
    if (this.settings.coinSource === 'pulse' && !this.practice) return pulse
    const seen = new Set(pulse.map((c) => c.mint))
    return [...pulse, ...(await engine.fetchUniverse(signal)).filter((c) => !seen.has(c.mint))]
  }

  /** Study mode skips the market filter, so every look at the coin teaches something. */
  async #studyCoin(signal: AbortSignal) {
    const { engine, coins } = this.#d
    const c = (await coins.byMint([this.study!.mint], signal))[0]
    if (!c)
      return this.#set('scanning', `No fresh data for ${this.study!.symbol}. Trying again soon.`)
    this.#scanned++
    const signals =
      engine.funnel(
        [c],
        { ...this.settings, minScore: 0, minMcapUsd: 0, maxMcapUsd: Infinity, minLiquidityUsd: 0 },
        new Set(),
        this.#now(),
      ).survivors[0]?.signals ?? []
    const x = await this.#inspect(
      { candidate: c, score: engine.score(c, this.settings), signals },
      signal,
    )
    if (!x)
      return this.#set(
        'scanning',
        `${c.symbol} failed a safety check. Studying it without trading.`,
      )
    this.#candidates = [x]
    this.#set('judging', `Asking the judges about ${c.symbol}.`)
    await this.#decide(x, signal)
    if (!this.#interrupted(signal))
      this.#set(this.positions.length ? 'holding' : 'scanning', `Watching ${c.symbol}.`)
  }

  /** Adds contract facts and Axiom's bundler share. null = a hard fact ruled it out. */
  async #inspect(x: ScoredCandidate, signal: AbortSignal): Promise<ScoredCandidate | null> {
    const { engine, axiom } = this.#d
    const facts = await engine.enrich(x.candidate, signal)
    const stats =
      !this.practice && facts.pairAddress ? (await axiom.showCoin(facts.pairAddress)).axiom : null
    const c: Candidate = { ...facts, axiom: stats, bundlerPct: stats?.bundlersPct ?? null }
    const updated = { ...x, candidate: c, score: engine.score(c, this.settings) }
    this.#candidates = this.#candidates.map((y) => (y.candidate.mint === c.mint ? updated : y))
    const fact = engine.factCheck(c, this.settings, this.#now())
    if (!fact) return updated
    this.#reject(fact)
    return null
  }

  async #decide(x: ScoredCandidate, signal: AbortSignal) {
    const s = this.settings
    const { engine, judges, store } = this.#d
    const before = x.candidate
    const { answers, failures } = await judges.judge(before, s)
    if (signal.aborted) return
    for (const a of answers)
      this.say(
        a.provider,
        'info',
        `${before.symbol}: ${Math.round(a.pUpFirst * 100)}% chance of +10% before -10%. ${a.note}`,
        before.mint,
      )
    for (const f of failures)
      this.say(f.provider, 'warn', `${before.symbol}: ${f.error}`, before.mint)
    // Judges take seconds, so decide on the price as it is now.
    const tick = (await engine.fetchPrices([before.mint], signal).catch(() => [] as PriceTick[]))[0]
    if (this.#interrupted(signal)) return
    const v = combine(answers, failures, s.minConfidence)
    const drift = tick ? (tick.priceUsd / before.priceUsd - 1) * 100 : 0
    const { ok, reason } = !tick
      ? { ok: false, reason: 'No fresh price, so no trade.' }
      : Math.abs(drift) > 5
        ? { ok: false, reason: `Price moved ${drift.toFixed(1)}% while it was being checked.` }
        : v
    const c: Candidate = tick
      ? {
          ...before,
          priceUsd: tick.priceUsd,
          liquidityUsd: tick.liquidityUsd ?? before.liquidityUsd,
        }
      : before
    const decision: Decision = {
      id: randomUUID(),
      at: this.#now(),
      mint: c.mint,
      symbol: c.symbol,
      priceUsd: c.priceUsd,
      score: x.score.total,
      answers,
      failures,
      confidence: v.confidence,
      action: 'skip',
      reason,
      strategies: [],
      outcome: null,
      resolvedAt: null,
    }
    if (ok) {
      const vetoes: string[] = []
      const rule = new Set(x.signals.filter((g) => g.enter).map((g) => g.strategy))
      const agents = agreedStrategy(answers)
      for (const strategy of new Set([...rule, ...(agents ? [agents] : [])])) {
        const pickedBy = !rule.has(strategy) ? 'agents' : agents === strategy ? 'both' : 'rule'
        const account = this.accounts.find((a) => a.strategy === strategy)!
        const r = engine.risk({
          account,
          strategy,
          candidate: c,
          confidence: v.confidence!,
          open: this.positions,
          settings: s,
        })
        if (r.ok) this.#buy(strategy, c, r.sizeUsd, decision, pickedBy)
        else {
          vetoes.push(r.detail)
          this.say('risk', 'warn', `${c.symbol}: ${r.detail}`, c.mint)
        }
      }
      if (!decision.strategies.length) decision.reason = vetoes[0] ?? 'No strategy took it.'
    } else if (answers.length && !this.study)
      this.#reject({
        mint: c.mint,
        symbol: c.symbol,
        stage: 'judges',
        check: 'judges',
        detail: reason,
        benchMinutes: 20,
        at: this.#now(),
      })
    if (answers.length && tick) {
      store.saveDecision(decision)
      this.#pending.push(decision)
    }
  }

  #reject(r: Rejection) {
    this.#d.store.bench(r.mint, r.at + r.benchMinutes * MIN)
    this.#rejections.unshift(r)
    this.#rejections.length = Math.min(this.#rejections.length, 150)
  }
  #buy(strategy: StrategyId, c: Candidate, sizeUsd: number, d: Decision, pickedBy: PickedBy) {
    const { position: opened, fill } = this.#d.engine.buy({
      strategy,
      candidate: c,
      sizeUsd,
      confidence: d.confidence,
      decisionId: d.id,
      settings: this.settings,
      now: this.#now(),
      id: randomUUID(),
    })
    const position: Position = { ...opened, pickedBy }
    d.action = 'buy'
    d.strategies.push(strategy)
    this.positions.push(position)
    this.#d.store.savePosition(position)
    this.#account(strategy, (a) => ({ ...a, cashUsd: a.cashUsd - position.costUsd }))
    this.#revalue()
    this.say(
      'broker',
      'info',
      `Paper buy ${c.symbol} for $${position.costUsd.toFixed(2)} (${strategy}). Price impact ${fill.impactPct.toFixed(2)}%.`,
      c.mint,
    )
  }
  #sell(p: Position, x: ExitDecision) {
    const r = this.#d.engine.sell(p, x, this.settings, this.#now())
    this.#account(p.strategy, (a) => ({ ...a, cashUsd: a.cashUsd + r.fill.netUsd }))
    if (r.trade) {
      this.positions = this.positions.filter((q) => q.id !== p.id)
      this.#d.store.dropPosition(p.id)
      this.#d.store.addTrade(p.pickedBy ? { ...r.trade, pickedBy: p.pickedBy } : r.trade)
      this.say(
        'broker',
        r.trade.pnlUsd >= 0 ? 'good' : 'bad',
        `Closed ${p.symbol} (${p.strategy}): ${money(r.trade.pnlUsd)}, ${r.trade.pnlPct.toFixed(1)}%. ${x.detail}`,
        p.mint,
      )
    } else {
      this.positions = this.positions.map((q) => (q.id === p.id ? r.position : q))
      this.#d.store.savePosition(r.position)
      this.say(
        'broker',
        'good',
        `Sold ${Math.round(x.sellFraction * 100)}% of ${p.symbol} (${p.strategy}). ${x.detail}`,
        p.mint,
      )
    }
    this.#revalue()
  }
  #account(id: StrategyId, f: (a: Account) => Account) {
    this.accounts = this.accounts.map((a) => (a.strategy === id ? f(a) : a))
    this.#d.store.saveAccount(this.accounts.find((a) => a.strategy === id)!)
  }
  #revalue() {
    this.accounts = this.accounts.map((a) => ({
      ...a,
      equityUsd:
        a.cashUsd +
        this.positions
          .filter((p) => p.strategy === a.strategy)
          .reduce((n, p) => n + this.#d.engine.liquidationValue(p, this.settings), 0),
    }))
  }

  async priceTick() {
    if (this.#pricing) return
    this.#pricing = true
    try {
      const now = this.#now()
      if (midnight(now) !== this.#day) {
        this.#day = midnight(now)
        for (const a of this.accounts)
          this.#account(a.strategy, (x) => ({ ...x, dayStartEquityUsd: x.equityUsd }))
      }
      const withPending = now - this.#lastPendingPrice > 10_000
      const mints = new Set(this.positions.map((p) => p.mint))
      if (withPending) {
        for (const d of this.#pending) mints.add(d.mint)
        this.#lastPendingPrice = now
      }
      if (mints.size) {
        const ticks = await this.#d.engine.fetchPrices([...mints]).catch(() => [] as PriceTick[])
        const at = new Map(ticks.map((t) => [t.mint, t]))
        for (const id of this.positions.map((p) => p.id)) {
          // Re-read: the user may have closed it while prices were loading.
          const p = this.positions.find((q) => q.id === id)
          if (!p) continue
          const t = at.get(p.mint)
          const marked = t ? this.#d.engine.mark(p, t) : p
          this.positions = this.positions.map((q) => (q.id === id ? marked : q))
          this.#d.store.savePosition(marked)
          const x = this.#d.engine.exit(marked, this.settings, this.#now())
          if (x) this.#sell(marked, x)
        }
        if (withPending) this.#resolve(at)
      }
      this.#revalue()
      for (const a of this.accounts) {
        if (a.equityUsd > a.dayStartEquityUsd * (1 - this.settings.dailyLossLimitPct / 100))
          continue
        for (const p of this.positions.filter((p) => p.strategy === a.strategy))
          this.#sell(p, {
            sellFraction: 1,
            reason: 'daily-loss',
            detail: `${a.strategy} reached its ${this.settings.dailyLossLimitPct}% daily loss limit.`,
          })
      }
      if (this.running && now - this.#lastEquityAt > MIN) {
        this.#lastEquityAt = now
        for (const a of this.accounts)
          this.#d.store.addEquity({ at: now, strategy: a.strategy, equityUsd: a.equityUsd })
      }
      this.checkUsage()
      this.#d.onChange?.()
    } catch (e) {
      this.say('desk', 'bad', `Price check failed: ${(e as Error).message}`)
    } finally {
      this.#pricing = false
    }
  }

  /** Marks each past decision right or wrong, bought or not, so the judges can be graded. */
  #resolve(at: Map<string, PriceTick>) {
    const now = this.#now()
    this.#pending = this.#pending.filter((d) => {
      const move = (at.get(d.mint)?.priceUsd ?? NaN) / d.priceUsd - 1
      const outcome = move >= 0.1 ? true : move <= -0.1 ? false : null
      if (outcome === null && now - d.at < OUTCOME_WINDOW) return true
      Object.assign(d, { outcome, resolvedAt: now })
      this.#d.store.saveDecision(d)
      return false
    })
  }

  snapshot(): Omit<DeskSnapshot, 'browsers' | 'attachPort'> {
    const now = this.#now()
    const { axiom, usage, store, engine } = this.#d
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
  analytics() {
    const { engine, store } = this.#d
    return engine.analytics({
      trades: store.trades(),
      decisions: store.decisions(),
      equity: store.equity(),
      settings: this.settings,
      now: this.#now(),
    })
  }
  shutdown() {
    clearInterval(this.#priceTimer)
    if (this.positions.length) this.closeAll('shutdown', 'The app was closed.')
    if (this.running) this.stop()
  }
}

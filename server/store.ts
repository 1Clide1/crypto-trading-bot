import { walletResults } from './db/wallets.ts'
import { deskHistory } from './db/deskHistory.ts'
import type { TrackedWallet, WalletTrade } from '../shared/wallets.ts'
import { randomUUID } from 'node:crypto'
import { MIN_MCAP_USD } from '../shared/coinRules.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type {
  CoinOrigin,
  DatabaseHealth,
  Decision,
  EquityPoint,
  ModelScore,
  BriefingScore,
  TrialScore,
  Improvement,
  TestResult,
  BundlerCheck,
  CoinListings,
  EarlyRiseRecord,
  FeedPick,
  Pool,
  Position,
  Settings,
  StrategyInfo,
  StrategySwitch,
  Trade,
  Tryout,
  ProviderId,
} from '../shared/types.ts'
import type { CoinEarnings, MarketMood } from '../shared/market.ts'
import { isLookReason } from '../shared/looks.ts'
import type { CoinLook, LookResult } from '../shared/looks.ts'
import type { Transaction } from 'kysely'
import type { Database } from './db/connect.ts'
import type { Tables } from './db/tables.ts'
import { readHistory, uptimePct } from './db/history.ts'
import { benchmarkReadAt, historiesNeeded } from './db/candles.ts'
import type { CandleRecord, HistoryNeed } from './db/candles.ts'
import { examResults, saveExam } from './db/exams.ts'
import type { ExamResult } from '../shared/exams.ts'
import { improvements } from './db/improvements.ts'
import { labInfos, modelIdeas, saveIdeas } from './db/labIdeas.ts'
import type { LabInfo, ModelIdea } from './agents/ideas.ts'
import { resultVersions, saveVersion } from './db/resultVersions.ts'
import type { VersionResults } from '../shared/resultVersions.ts'
import { testResults, testedAt } from './db/labResults.ts'
import { periodResults } from './db/periods.ts'
import * as modelWork from './db/modelWork.ts'
import type { BudgetUse, ModelRound, OwnStrategy, PromptChange } from './db/modelWork.ts'
import {
  coinCounts,
  historyProgress,
  lastRun,
  saveLimit,
  listCoins,
  testedCoins,
} from './db/backtests.ts'
import type { ListedCoin } from './db/backtests.ts'
import type { CoinCounts } from '../shared/types.ts'
import type { BacktestRun, HistoryProgress, TestedCoin } from '../shared/backtests.ts'
import type { PeriodResult } from '../shared/periods.ts'
import { briefingScore, modelPairs, modelScores, openQuestions, trialScores } from './db/models.ts'
import type { TrialQuestion } from './agents/judges.ts'
import { lookResults, settleLooks } from './db/looks.ts'
import { filled, newestTrade } from './db/checks.ts'
import type { Filled } from './db/checks.ts'
import { LocalQueue } from './db/localQueue.ts'
import type { Waiting } from './db/localQueue.ts'
import { RefusedRecord, SCHEMAS, WRITERS, idOf, versionOf } from './db/records.ts'
import type { Kind, Records, UsageCall } from './db/records.ts'
import type { LiveLedger } from './live/broker.ts'

export type { UsageCall } from './db/records.ts'

const BATCH = 200
const RETRY_MS = 5_000
/** Records others point to are saved first, when they wait together. */
const ORDER: Kind[] = [
  'restart',
  'switch',
  'earlyRise',
  'settings',
  'pool',
  'strategySwitch',
  'decision',
  'position',
  'trade',
  'cost',
]
const placeOf = (kind: string) => {
  const place = ORDER.indexOf(kind as Kind)
  return place === -1 ? ORDER.length : place
}
/** Kept in the local file too, because open trades need them with or without PostgreSQL. */
const LOCAL: Kind[] = ['settings', 'pool', 'strategySwitch', 'position', 'live']

/**
 * True only when the record itself is wrong: PostgreSQL's data and constraint errors, or our own
 * checks. After anything else, such as a restart, a full disk or a timeout, it is sent again.
 */
const isRefusal = (error: unknown) => {
  if (error instanceof RefusedRecord) return true
  const { code } = error as { code?: unknown }
  return typeof code === 'string' && /^(22|23)[0-9A-Z]{3}$|^P0001$/.test(code)
}
const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : 'Unknown problem').slice(0, 400)

type Kept = { [Name in Kind]: Map<string, Records[Name]> }
const emptyMemory = (): Kept => ({
  settings: new Map(),
  pool: new Map(),
  strategySwitch: new Map(),
  decision: new Map(),
  position: new Map(),
  trade: new Map(),
  equity: new Map(),
  call: new Map(),
  pick: new Map(),
  tryout: new Map(),
  live: new Map(),
  uptime: new Map(),
  switch: new Map(),
  cost: new Map(),
  origin: new Map(),
  earlyRise: new Map(),
  bundlerCheck: new Map(),
  listing: new Map(),
  look: new Map(),
  mood: new Map(),
  trial: new Map(),
  question: new Map(),
  earnings: new Map(),
  check: new Map(),
  wallet: new Map(),
  walletTrade: new Map(),
  candles: new Map(),
  price: new Map(),
  restart: new Map(),
})

interface StoreOptions {
  /** Buying waits until the database is connected. */
  database?: Database | null
  strategies?: StrategyInfo[]
  /** False only where records do not have to last, such as in tests. */
  needsDatabase?: boolean
}

/**
 * The only way to the app's records. Saving checks a record, writes it to a small local file and
 * returns at once; PostgreSQL gets it moments later. Reading comes from memory.
 */
export class Store {
  #local: LocalQueue
  #memory = emptyMemory()
  #database: Database | null
  #strategies: StrategyInfo[]
  /** Told when the database goes away or comes back, and when a record fails a check. */
  onChange: () => void = () => {}
  #isUp = false
  #needsDatabase: boolean
  #problem: string | null = null
  #issues = 0
  #saving: Promise<void> | null = null
  #timer: NodeJS.Timeout | null = null
  #isClosed = false

  /** Trades whose buy the database refused. Their sale is refused as well. */
  #refusedBuys: Set<string>
  #lastPoolNumber = 0
  #latestScans = new Map<string, BundlerCheck>()
  /** What changes in memory once everything that is saved together is safe. */
  #saved: (() => void)[] | null = null
  constructor(
    file = 'data/local.db',
    { database = null, strategies = [], needsDatabase = false }: StoreOptions = {},
  ) {
    this.#local = new LocalQueue(file)
    this.#database = database
    this.#strategies = strategies
    this.#needsDatabase = needsDatabase
    for (const kind of LOCAL)
      for (const record of this.#local.kept(kind)) this.#remember(kind, record)
    this.#refusedBuys = new Set(this.#local.kept('refusedBuy') as string[])
  }

  /** Loads the history. False when PostgreSQL cannot be reached; it keeps trying by itself. */
  async open(): Promise<boolean> {
    if (!this.#database) return false
    try {
      await this.#addStrategies(this.#database)
      await this.#sendWaiting(this.#database)
      const midnight = new Date().setHours(0, 0, 0, 0)
      const history = await readHistory(this.#database, midnight)
      // The local file is newer than the database for anything that is still open.
      const isFirstTime = !this.#memory.pool.size
      if (isFirstTime)
        for (const position of history.positions) this.#remember('position', position)
      this.#merge('pool', history.pools)
      this.#merge('strategySwitch', history.switches)
      this.#lastPoolNumber = Math.max(this.#lastPoolNumber, history.lastPoolNumber)
      if (!this.#memory.settings.size && history.settings)
        this.#remember('settings', history.settings)
      if (!this.#memory.live.size && history.live) this.#remember('live', history.live)
      this.#merge('trade', history.trades)
      this.#merge('equity', history.equity)
      this.#merge('decision', history.decisions)
      this.#merge('pick', history.picks)
      this.#merge('tryout', history.tryouts)
      this.#merge('call', history.calls)
      this.#merge('origin', history.origins)
      this.#mergeEarlyRises(history.earlyRises)
      for (const check of history.bundlerChecks) this.#keepLatest(check)
      this.#merge('listing', history.listings)
      this.#merge('mood', history.moods)
      this.#merge('earnings', history.earnings)
      this.#merge('wallet', history.wallets)
      this.#merge('walletTrade', history.walletTrades)
      this.#setHealth(true, null)
      return true
    } catch (error) {
      this.#setHealth(false, messageOf(error))
      this.#sendSoon(RETRY_MS)
      return false
    }
  }

  get health(): DatabaseHealth {
    return {
      isUp: this.#isUp,
      waiting: this.#local.length,
      issues: this.#issues,
      problem: this.#problem,
    }
  }
  /** False until the real balances are known. Until then nothing may be written over them. */
  get knowsBalances(): boolean {
    return !this.#database || this.#isUp || this.#memory.pool.size > 0
  }
  /** False while earlier records may exist that could not be read yet. */
  get hasReadHistory(): boolean {
    return !this.#database || this.#isUp
  }
  /** Buying needs the whole record: a coin is bought only once, and every trade must be saved. */
  get canBuy(): boolean {
    return this.#database ? this.#isUp : !this.#needsDatabase
  }

  #setHealth(isUp: boolean, problem: string | null) {
    const hasChanged = isUp !== this.#isUp || problem !== this.#problem
    this.#isUp = isUp
    this.#problem = problem
    if (hasChanged) this.onChange()
  }

  #remember(kind: Kind, record: unknown) {
    const checked = SCHEMAS[kind].safeParse(record)
    if (!checked.success) return
    const memory = this.#memory[kind] as Map<string, unknown>
    memory.set((idOf[kind] as (value: unknown) => string)(checked.data), checked.data)
  }
  /** Older records from the database go in front of anything saved since the start. */
  #merge<Name extends Kind>(kind: Name, records: Records[Name][]) {
    const memory = this.#memory[kind] as Map<string, Records[Name]>
    const recent = [...memory]
    memory.clear()
    for (const record of records) memory.set(idOf[kind](record), record)
    for (const [id, record] of recent) memory.set(id, record)
  }
  /** Whatever else is known, a coin that was once found to be a scam stays one. */
  #mergeEarlyRises(records: EarlyRiseRecord[]) {
    this.#merge('earlyRise', records)
    for (const record of records)
      if (record.verdict === 'jumped') this.#memory.earlyRise.set(record.mint, record)
  }

  #save<Name extends Kind>(kind: Name, record: Records[Name]) {
    const checked = SCHEMAS[kind].safeParse(record)
    if (!checked.success) {
      const reason = checked.error.issues
        .map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(': '))
        .join('; ')
      return this.#addIssue(kind, reason, record)
    }
    const id = idOf[kind](record)
    this.together(() => {
      this.#local.add(kind, id, record)
      if (LOCAL.includes(kind)) this.#local.keep(kind, id, record)
      this.#onceSaved(() => {
        const memory = this.#memory[kind] as Map<string, Records[Name]>
        memory.set(id, record)
      })
    })
    this.#sendSoon(0)
  }
  /**
   * Saves several records as one step. When the app dies in the middle, or one of them fails, it is
   * as if none was saved.
   */
  together(work: () => void) {
    if (this.#saved) return work()
    const saved: (() => void)[] = []
    this.#saved = saved
    try {
      this.#local.together(work)
    } finally {
      this.#saved = null
    }
    for (const change of saved) change()
  }
  #onceSaved(change: () => void) {
    if (this.#saved) this.#saved.push(change)
    else change()
  }

  /** Something that failed a check. It is written down with the reason, and never used. */
  #addIssue(source: string, reason: string, record: unknown) {
    this.#issues++
    this.#local.add('issue', randomUUID(), { at: Date.now(), source, reason, record })
    this.onChange()
    this.#sendSoon(0)
  }
  reportIssue(source: string, reason: string, record: unknown = null) {
    this.#addIssue(source, reason, record)
  }

  #sendSoon(ms: number) {
    if (!this.#database || this.#timer || this.#saving || this.#isClosed) return
    this.#timer = setTimeout(() => {
      this.#timer = null
      void this.#sendOnce()
    }, ms)
  }
  /** Only one sender at a time, so no record is written twice at once. */
  #sendOnce(): Promise<void> {
    this.#saving ??= this.#send().finally(() => {
      this.#saving = null
      if (!this.#isUp) this.#sendSoon(RETRY_MS)
      else if (this.#local.length) this.#sendSoon(0)
    })
    return this.#saving
  }
  async #send() {
    if (!this.#database) return
    // After a break the history has to be read again before anything is bought.
    if (!this.#isUp) {
      await this.open()
      return
    }
    try {
      await this.#sendWaiting(this.#database)
    } catch (error) {
      this.#setHealth(false, messageOf(error))
    }
  }
  async #sendWaiting(database: Database) {
    const batch = this.#local.next(BATCH)
    const restarts = batch.filter(({ kind }) => kind === 'restart').map(({ seq }) => seq)
    /** What was saved before a restart belongs to the balances from before it. */
    const eraOf = ({ seq }: Waiting) => restarts.filter((restart) => restart <= seq).length
    const inOrder = batch.toSorted(
      (left, right) =>
        eraOf(left) - eraOf(right) ||
        placeOf(left.kind) - placeOf(right.kind) ||
        left.seq - right.seq,
    )
    if (!(await this.#sendTogether(database, inOrder)))
      for (const waiting of inOrder) await this.#sendOne(database, waiting)
    // Records that were added meanwhile, such as the reason one was refused, go along too.
    if (batch.length) await this.#sendWaiting(database)
  }
  /** Much quicker than one by one. False when a record was refused; then none of them is saved. */
  async #sendTogether(database: Database, batch: Waiting[]): Promise<boolean> {
    try {
      await database.transaction().execute(async (trx) => {
        for (const waiting of batch) await this.#write(trx, waiting)
      })
    } catch (error) {
      if (isRefusal(error)) return false
      throw error
    }
    this.#local.together(() => {
      for (const waiting of batch) this.#local.done(waiting)
    })
    return true
  }
  async #write(trx: Transaction<Tables>, waiting: Waiting) {
    const record = JSON.parse(waiting.json) as unknown
    if (waiting.kind !== 'issue') {
      // Otherwise a buy that was never allowed would count as a finished trade.
      if (waiting.kind === 'trade' && this.#refusedBuys.has(waiting.id))
        throw new RefusedRecord('The database refused its buy.')
      const write = WRITERS[waiting.kind as Kind] as
        ((on: typeof trx, value: unknown) => Promise<void>) | undefined
      // Left by an earlier version.
      if (!write) throw new RefusedRecord('The app no longer keeps this kind of record.')
      return write(trx, record)
    }
    const issue = record as { at: number; source: string; reason: string; record: unknown }
    await trx
      .insertInto('data_issues')
      .values({
        id: waiting.id,
        at: new Date(issue.at),
        source: issue.source,
        reason: issue.reason.replaceAll('\0', ''),
        // PostgreSQL cannot store this one character in any form.
        record: JSON.stringify(issue.record ?? null).replaceAll('\\u0000', ''),
        resolved_at: null,
        resolution: null,
      })
      .onConflict((conflict) => conflict.column('id').doNothing())
      .execute()
  }
  async #sendOne(database: Database, waiting: Waiting) {
    try {
      await database.transaction().execute((trx) => this.#write(trx, waiting))
    } catch (error) {
      if (!isRefusal(error)) throw error
      const record = JSON.parse(waiting.json) as unknown
      this.#forget(waiting)
      if (waiting.kind === 'position') this.#refuseBuy(waiting.id)
      const reason = `The database refused it: ${messageOf(error)}`
      // A note about a problem that is itself refused is kept without the part that is.
      if (waiting.kind === 'issue') console.error('A data issue could not be saved.', reason)
      else this.#addIssue(waiting.kind, reason, record)
    }
    this.#local.done(waiting)
  }
  #refuseBuy(id: string) {
    if (this.#refusedBuys.has(id)) return
    this.#refusedBuys.add(id)
    this.#local.keep('refusedBuy', id, id)
  }
  /** A refused record must not be used either. Open trades stay, so their stops keep working. */
  #forget({ kind, id }: Waiting) {
    if (kind !== 'issue' && !LOCAL.includes(kind as Kind)) this.#memory[kind as Kind].delete(id)
  }

  async #addStrategies(database: Database) {
    if (!this.#strategies.length) return
    await database
      .insertInto('strategies')
      .values(this.#strategies.map(({ id, name }) => ({ id, name, style: 'day', evidence: null })))
      .onConflict((conflict) => conflict.doNothing())
      .execute()
    await database
      .insertInto('strategy_versions')
      .values(
        this.#strategies.map(({ id, summary, exit }) => ({
          id: versionOf(id),
          strategy_id: id,
          version: 1,
          settings: JSON.stringify({ exit }),
          parent_id: null,
          created_by: 'the app',
          reason: summary,
        })),
      )
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  }

  /** Resolves once nothing is waiting, or PostgreSQL turned out to be away. */
  async settle(): Promise<void> {
    if (!this.#database) return
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
    await this.#saving
    if (this.#local.length || !this.#isUp) await this.#sendOnce()
  }

  #list<Name extends Kind>(kind: Name, limit?: number): Records[Name][] {
    const all = [...(this.#memory[kind] as Map<string, Records[Name]>).values()]
    return limit === undefined ? all : all.slice(-limit)
  }

  settings(): Settings {
    const saved = this.#list('settings')[0]
    // Before the app could choose, any other size than the usual one was the user's own choice.
    const isOwnChoice =
      saved !== undefined &&
      (saved as Partial<Settings>).claudeJudgeAuto === undefined &&
      saved.claudeJudgeModel !== DEFAULT_SETTINGS.claudeJudgeModel
    return {
      ...DEFAULT_SETTINGS,
      ...(isOwnChoice ? { claudeJudgeAuto: false } : {}),
      // Whoever has settings from before there was a tour knows the app already.
      hasSeenGuide: saved !== undefined,
      ...saved,
      geminiModel:
        saved?.geminiModel && saved.geminiModel !== 'gemini-2.5-flash'
          ? saved.geminiModel
          : DEFAULT_SETTINGS.geminiModel,
      // A model that was added since is off until the user turns it on.
      providers: {
        ...DEFAULT_SETTINGS.providers,
        openai: false,
        gemini: false,
        ...saved?.providers,
      },
    }
  }
  saveSettings(settings: Settings) {
    this.#save('settings', settings)
  }
  /** Every pool since the user last started again, oldest first. */
  pools(): Pool[] {
    return this.#list('pool').toSorted((left, right) => left.number - right.number)
  }
  savePool(pool: Pool) {
    this.#lastPoolNumber = Math.max(this.#lastPoolNumber, pool.number)
    this.#save('pool', pool)
  }
  /** Never one that was used before, also not by a pool that was cleared. */
  get nextPoolNumber(): number {
    return Math.max(this.#lastPoolNumber, ...this.pools().map(({ number }) => number)) + 1
  }
  strategySwitches(): StrategySwitch[] {
    return this.#list('strategySwitch').toSorted((left, right) => left.at - right.at)
  }
  saveStrategySwitch(change: StrategySwitch) {
    this.#save('strategySwitch', change)
  }
  positions(): Position[] {
    return this.#list('position')
  }
  savePosition(position: Position) {
    // The database will never take it, but its stop still has to work.
    if (this.#refusedBuys.has(position.id)) {
      this.#remember('position', position)
      return this.#local.keep('position', position.id, position)
    }
    this.#save('position', position)
  }
  /** The trade is closed. What it became is saved with `addTrade`. */
  dropPosition(id: string) {
    this.#local.drop('position', id)
    this.#onceSaved(() => this.#memory.position.delete(id))
  }
  trades(limit?: number): Trade[] {
    return this.#list('trade', limit)
  }
  addTrade(trade: Trade) {
    this.#save('trade', trade)
  }
  earlyRises(): ReadonlyMap<string, EarlyRiseRecord> {
    return this.#memory.earlyRise
  }
  saveEarlyRise(record: EarlyRiseRecord) {
    if (this.#memory.earlyRise.get(record.mint)?.verdict === 'jumped') return
    this.#save('earlyRise', record)
  }
  listings(): ReadonlyMap<string, CoinListings> {
    return this.#memory.listing
  }
  saveListings(found: CoinListings) {
    this.#save('listing', found)
  }
  /** Of the last days, oldest first. */
  moods(): MarketMood[] {
    return this.#list('mood')
  }
  saveMood(mood: MarketMood) {
    this.#save('mood', mood)
  }
  wallets(): ReadonlyMap<string, TrackedWallet> {
    return this.#memory.wallet
  }
  saveWallet(wallet: TrackedWallet) {
    this.#save('wallet', wallet)
  }
  walletTrades(): WalletTrade[] {
    return this.#list('walletTrade')
  }
  saveWalletTrade(trade: WalletTrade) {
    this.#save('walletTrade', trade)
  }
  async walletResults(): Promise<Map<string, { graded: number; up: number }>> {
    return this.#database ? walletResults(this.#database) : new Map()
  }
  async deskHistory() {
    return this.#database
      ? deskHistory(this.#database, this.pools()[0]?.startedAt ?? Date.now())
      : null
  }
  earnings(): ReadonlyMap<string, CoinEarnings> {
    return this.#memory.earnings
  }
  /** null: the database is away. */
  async filled(): Promise<Filled | null> {
    return this.#database ? filled(this.#database) : null
  }
  async newestTrade(): Promise<Awaited<ReturnType<typeof newestTrade>>> {
    return this.#database ? newestTrade(this.#database) : null
  }
  saveCheck(check: Records['check']) {
    this.#save('check', check)
  }
  saveEarnings(earnings: CoinEarnings) {
    this.#save('earnings', earnings)
  }
  /** Only kept in the database, which works out what became of the coin. */
  saveLook(look: CoinLook) {
    this.#save('look', look)
    this.#memory.look.clear()
  }
  /** Only kept in the database. The newest are put where the agents cannot see them. */
  saveCandles(candles: CandleRecord) {
    this.#save('candles', candles)
    this.#memory.candles.clear()
  }
  async historiesNeeded(
    readBefore: number,
    waiting: string[] = [],
    side: 'kept' | 'filtered' = 'kept',
  ): Promise<HistoryNeed[]> {
    return this.#database
      ? historiesNeeded(this.#database, readBefore, waiting, undefined, side)
      : []
  }
  async benchmarkReadAt(benchmark: 'BTC' | 'SOL'): Promise<number | null> {
    return this.#database ? benchmarkReadAt(this.#database, benchmark) : null
  }
  async looksSince(since: number): Promise<Pick<CoinLook, 'mint' | 'reason' | 'at'>[]> {
    if (!this.#database) return []
    const rows = await this.#database
      .selectFrom('coin_looks')
      .select(['mint', 'reason', 'at'])
      .where('at', '>=', new Date(since))
      .orderBy('at')
      .execute()
    return rows.flatMap(({ mint, reason, at }) =>
      isLookReason(reason) ? [{ mint, reason, at: at.getTime() }] : [],
    )
  }
  async settleLooks(now: number): Promise<LookResult[]> {
    if (!this.#database) return []
    await settleLooks(this.#database, now)
    return lookResults(this.#database)
  }
  /** The latest scan of each coin. */
  bundlerChecks(): ReadonlyMap<string, BundlerCheck> {
    return this.#latestScans
  }
  saveBundlerCheck(check: BundlerCheck) {
    this.#save('bundlerCheck', check)
    this.#memory.bundlerCheck.clear()
    this.#keepLatest(check)
  }
  #keepLatest(check: BundlerCheck) {
    const known = this.#latestScans.get(check.mint)
    if (!known || known.at <= check.at) this.#latestScans.set(check.mint, check)
  }
  origins(): ReadonlyMap<string, CoinOrigin> {
    return this.#memory.origin
  }
  saveOrigin(origin: CoinOrigin) {
    this.#save('origin', origin)
  }
  /** One coin at one minute. Only kept in the database. */
  savePrice(price: Records['price']) {
    this.#save('price', price)
    this.#memory.price.clear()
  }
  /** Coins that were in the feed, with the last time they were. */
  async coinsSeenSince(since: number): Promise<Map<string, number>> {
    if (!this.#database) return new Map()
    const rows = await this.#database
      .selectFrom('prices')
      .select(({ fn }) => ['mint', fn.max('at').as('last_at')])
      .where('at', '>=', new Date(since))
      .where('in_feed', '=', true)
      .groupBy('mint')
      .execute()
    // Coins kept out for rising too fast are followed too, to see whether that rule helps.
    const keptOut = await this.#database
      .selectFrom('coins')
      .select(['mint', 'early_checked_at'])
      .where('early_rise', '=', 'jumped')
      .where('early_checked_at', '>=', new Date(since))
      .execute()
    return new Map([
      ...rows.map(({ mint, last_at }) => [mint, last_at.getTime()] as const),
      ...keptOut.map((row) => [row.mint, row.early_checked_at!.getTime()] as const),
    ])
  }
  /**
   * Coins from launchpads that are on and were worth $1M lately. The launchpads with the fewest
   * coins come first, so one that makes many cannot push the others out.
   */
  async coinsWorthFollowing(since: number): Promise<string[]> {
    if (!this.#database) return []
    const latest = this.#database
      .selectFrom('prices')
      .distinctOn('prices.mint')
      .innerJoin('coins', 'coins.mint', 'prices.mint')
      .innerJoin('launchpads', 'launchpads.id', 'coins.launchpad_id')
      .select(['prices.mint', 'prices.mcap_usd', 'coins.launchpad_id'])
      .where('prices.at', '>=', new Date(since))
      .where('launchpads.access', '<>', 'off')
      .where('coins.early_rise', 'is distinct from', 'jumped')
      .orderBy('prices.mint')
      .orderBy('prices.at', 'desc')
    const rows = await this.#database
      .selectFrom(latest.as('latest'))
      .selectAll()
      .where('mcap_usd', '>=', String(MIN_MCAP_USD))
      .orderBy('mcap_usd', 'desc')
      .execute()
    const ownPlace = new Map<string, number>()
    return rows
      .map(({ mint, launchpad_id }) => {
        const place = ownPlace.get(launchpad_id!) ?? 0
        ownPlace.set(launchpad_id!, place + 1)
        return { mint, place }
      })
      .toSorted((left, right) => left.place - right.place)
      .map(({ mint }) => mint)
  }
  /** Only kept in the database, which checks every buy against the switch at that moment. */
  saveSwitch(change: Records['switch']) {
    this.#save('switch', change)
    this.#memory.switch.clear()
  }
  /** What one buy or sale cost. Only kept in the database. */
  saveCost(cost: Records['cost']) {
    this.#save('cost', cost)
    this.#memory.cost.clear()
  }
  decisions(limit?: number): Decision[] {
    return this.#list('decision', limit)
  }
  saveDecision(decision: Decision) {
    this.#save('decision', decision)
  }
  equity(since = 0): EquityPoint[] {
    return this.#list('equity').filter((point) => point.at >= since)
  }
  addEquity(point: EquityPoint) {
    this.#save('equity', point)
  }
  addCall(call: UsageCall) {
    this.#save('call', { id: randomUUID(), ...call })
  }
  calls(since: number): UsageCall[] {
    return this.#list('call').filter((call) => call.at >= since)
  }
  /** Only kept in the database. */
  saveTrial(trial: Records['trial']) {
    this.#save('trial', trial)
    this.#memory.trial.clear()
  }
  saveQuestion(question: Records['question']) {
    this.#save('question', question)
    this.#memory.question.clear()
  }
  async openQuestions(model: string, most: number): Promise<TrialQuestion[]> {
    return this.#database ? openQuestions(this.#database, model, most) : []
  }
  async trialScores(): Promise<TrialScore[]> {
    return this.#database ? trialScores(this.#database) : []
  }
  async briefingScore(): Promise<BriefingScore | null> {
    return this.#database ? briefingScore(this.#database) : null
  }
  async modelPairs(): Promise<Awaited<ReturnType<typeof modelPairs>>> {
    return this.#database ? modelPairs(this.#database) : { pairs: [], prices: [] }
  }
  async strategiesTestedAt(): Promise<number | null> {
    return this.#database ? testedAt(this.#database) : null
  }
  async saveVersion(results: VersionResults): Promise<void> {
    if (this.#database) await saveVersion(this.#database, results)
  }
  async resultVersions(): Promise<VersionResults[]> {
    return this.#database ? resultVersions(this.#database) : []
  }
  async saveExam(provider: ProviderId, result: ExamResult): Promise<void> {
    if (this.#database) await saveExam(this.#database, provider, result)
  }
  async examResults(): Promise<ExamResult[]> {
    return this.#database ? examResults(this.#database) : []
  }
  async improvements(): Promise<Improvement[]> {
    return this.#database ? improvements(this.#database) : []
  }
  async labInfos(): Promise<LabInfo[]> {
    return this.#database ? labInfos(this.#database) : []
  }
  /** The newest ideas of a model, and when it was asked. null: never. */
  async modelIdeas(): Promise<{ at: number; ideas: ModelIdea[] } | null> {
    return this.#database ? modelIdeas(this.#database) : null
  }
  async saveIdeas(own: ModelIdea[], now: number): Promise<void> {
    if (this.#database) await saveIdeas(this.#database, own, now)
  }
  async testResults(): Promise<TestResult[]> {
    return this.#database ? testResults(this.#database) : []
  }
  async listForTests(coins: ListedCoin[]): Promise<void> {
    if (this.#database) await listCoins(this.#database, coins, Date.now())
  }
  async historyProgress(): Promise<HistoryProgress | null> {
    return this.#database ? historyProgress(this.#database) : null
  }
  async saveLimit(host: string, at: number, askAgainAt: number): Promise<void> {
    if (this.#database) await saveLimit(this.#database, host, at, askAgainAt)
  }
  async saveModelRound(record: ModelRound): Promise<void> {
    if (this.#database) await modelWork.saveModelRound(this.#database, record)
  }
  async modelRounds(): Promise<ModelRound[]> {
    return this.#database ? modelWork.modelRounds(this.#database) : []
  }
  async saveOwnStrategy(record: OwnStrategy): Promise<void> {
    if (this.#database) await modelWork.saveOwnStrategy(this.#database, record)
  }
  async ownStrategies(): Promise<OwnStrategy[]> {
    return this.#database ? modelWork.ownStrategies(this.#database) : []
  }
  async saveBudgetUse(record: BudgetUse): Promise<void> {
    if (this.#database) await modelWork.saveBudgetUse(this.#database, record)
  }
  async budgetUse(): Promise<BudgetUse[]> {
    return this.#database ? modelWork.budgetUse(this.#database) : []
  }
  async savePromptChange(record: PromptChange): Promise<void> {
    if (this.#database) await modelWork.savePromptChange(this.#database, record)
  }
  async promptChanges(): Promise<PromptChange[]> {
    return this.#database ? modelWork.promptChanges(this.#database) : []
  }
  async coinCounts(): Promise<CoinCounts | null> {
    return this.#database ? coinCounts(this.#database) : null
  }
  async backtestRun(): Promise<BacktestRun | null> {
    return this.#database ? lastRun(this.#database) : null
  }
  async testedCoins(): Promise<TestedCoin[]> {
    return this.#database ? testedCoins(this.#database) : []
  }
  async periodResults(): Promise<PeriodResult[]> {
    return this.#database ? periodResults(this.#database) : []
  }
  async modelScores(): Promise<ModelScore[]> {
    return this.#database ? modelScores(this.#database) : []
  }
  picks(): FeedPick[] {
    return this.#list('pick')
  }
  savePick(pick: FeedPick) {
    this.#save('pick', pick)
  }
  tryouts(): Tryout[] {
    return this.#list('tryout')
  }
  saveTryout(tryout: Tryout) {
    this.#save('tryout', tryout)
  }
  bench(mint: string, until: number) {
    this.#local.bench(mint, until)
  }
  benched(now: number): Set<string> {
    return this.#local.benched(now)
  }
  /** Only today's calls are needed in memory. The database keeps them all. */
  forgetCallsBefore(time: number) {
    for (const [id, call] of this.#memory.call) if (call.at < time) this.#memory.call.delete(id)
  }
  /** The wallet key is never stored. */
  liveLedger(): LiveLedger {
    return this.#list('live')[0] ?? { address: null, buying: null, holdings: [], trades: [] }
  }
  saveLiveLedger(ledger: LiveLedger) {
    this.#save('live', ledger)
  }
  /** Written every minute, so time the app was off can be seen afterwards. */
  async uptimePct(from: number, to: number): Promise<number | null> {
    return this.#database ? uptimePct(this.#database, from, to) : null
  }
  saveUptime(startedAt: number, lastSeenAt: number, endReason: string | null = null) {
    this.#save('uptime', { startedAt, lastSeenAt, endReason })
  }
  /** Starts with new balances. Every trade and everything learned stays in the database. */
  startAgain(at = Date.now()) {
    this.#lastPoolNumber = this.nextPoolNumber - 1
    this.#save('restart', { at, lastPool: this.#lastPoolNumber })
    for (const kind of ['pool', 'strategySwitch', 'position', 'trade', 'equity'] as const) {
      this.#memory[kind].clear()
      this.#local.drop(kind)
    }
    this.#local.clearBench()
  }
  async close() {
    if (this.#isClosed) return
    await this.settle()
    this.#isClosed = true
    await this.#saving
    if (this.#timer) clearTimeout(this.#timer)
    this.#local.close()
    await this.#database?.destroy()
  }
}

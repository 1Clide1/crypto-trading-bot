import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from 'kysely'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MIGRATIONS, databaseConfig, migrate, openDatabase } from '../server/db/connect.ts'
import type { Database } from '../server/db/connect.ts'
import { readHistory } from '../server/db/history.ts'
import { backUp, failedShare, recheckBalances, testRestore } from '../server/db/care.ts'
import { TEST_DATABASE } from '../server/db/setup.ts'
import { engine } from '../server/engine/index.ts'
import { Store } from '../server/store.ts'
import { pool } from './engine/helpers.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Decision, FeedPick, Pool, Position, Trade, Tryout } from '../shared/types.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const MIN = 60_000
const config = databaseConfig()

const account = (over: Partial<Pool> = {}): Pool =>
  pool({ cashUsd: 90.5, equityUsd: 100.25, peakUsd: 101, ...over })
const expected = {
  ...{ targetPct: 8, targetFirstPct: 40, lowPct: -7, middlePct: -1.2, highPct: 14.5 },
  ...{ basedOn: 33, alike: 'from pump.fun' },
}
const position = (over: Partial<Position> = {}): Position => ({
  id: 'p1',
  strategy: 'scalp',
  mint: 'CoinA',
  symbol: 'A',
  entryMcapUsd: 5e6,
  icon: null,
  pairAddress: 'pool',
  openedAt: NOON,
  entryPrice: 0.0035747384166109693,
  costUsd: 10,
  tokens: 2783.123456789,
  tokensRemaining: 1391.5617283945,
  realizedUsd: 5.4,
  feesUsd: 0.11,
  peakPrice: 0.004,
  lowPrice: 0.0033,
  lastPrice: 0.0036,
  lastPriceAt: NOON + MIN,
  takeProfitsHit: 1,
  liquidityUsd: 163_722.46,
  confidence: 0.5,
  decisionId: 'd1',
  launchpadId: 'pump-fun',
  pool: 1,
  projection: expected,
  ...over,
})
const trade = (over: Partial<Trade> = {}): Trade => ({
  id: 'p1',
  strategy: 'scalp',
  mint: 'CoinA',
  symbol: 'A',
  openedAt: NOON,
  closedAt: NOON + 5 * MIN,
  costUsd: 10,
  proceedsUsd: 10.6,
  pnlUsd: 0.6,
  pnlPct: 6,
  feesUsd: 0.2,
  exitReason: 'trail',
  confidence: 0.5,
  pool: 1,
  ...over,
})
const decision = (over: Partial<Decision> = {}): Decision => ({
  id: 'd1',
  at: NOON,
  mint: 'CoinA',
  symbol: 'A',
  priceUsd: 0.0036,
  score: 71.5,
  answers: [
    {
      provider: 'claude',
      seat: 'Momentum',
      model: 'haiku',
      pUpFirst: 0.52,
      pMoveAlreadySpent: 0.3,
      pManipulated: 0.1,
      bestStrategy: 'none',
      note: 'Broad buying.',
      latencyMs: 2300,
      tokens: 900,
      briefing: 'The pool trades pullback.',
    },
  ],
  failures: [{ provider: 'grok', seat: 'Safety', error: 'no answer', latencyMs: 11_000 }],
  confidence: 0.52,
  action: 'buy',
  reason: 'Practice',
  strategies: ['scalp'],
  outcome: null,
  resolvedAt: null,
  question: { targetPct: 12, stopPct: 8, minutes: 90 },
  ...over,
})
const pick: FeedPick = {
  mint: 'CoinB',
  group: 'top',
  at: NOON,
  priceUsd: 1e-9,
  outcome: 'known',
  changePct: -12.5,
}
const tryout = (over: Partial<Tryout> = {}): Tryout => ({
  id: 't1',
  strategy: 'runner',
  mint: 'CoinC',
  at: NOON,
  priceUsd: 2,
  status: 'done',
  position: null,
  resultPct: -3.25,
  upFirst: 'neither',
  ...over,
})

describe.skipIf(!config)('the database', () => {
  const folder = mkdtempSync(join(tmpdir(), 'desk-'))
  const files = { count: 0 }
  const newFile = () => join(folder, `${files.count++}.db`)
  const open: Store[] = []
  const world = {} as { db: Database }
  const newStore = async (file = newFile(), database = connect()) => {
    const store = new Store(file, { database, strategies: engine.strategies })
    open.push(store)
    await store.open()
    return store
  }
  const connect = (port = config!.port) => openDatabase({ ...config!, port }, 'test', TEST_DATABASE)

  /** Several test runs can be going at once, and they share this database. They take turns. */
  const turn = new pg.Client({
    ...config?.test,
    host: config?.host,
    port: config?.port,
    database: TEST_DATABASE,
  })
  const TURN = 20_261_230
  beforeAll(async () => {
    await turn.connect()
    await turn.query('select pg_advisory_lock($1)', [TURN])
    world.db = connect()
    await sql`drop schema if exists public cascade`.execute(world.db)
    await sql`create schema public`.execute(world.db)
    await sql`drop schema if exists blind cascade`.execute(world.db)
    expect(await migrate(world.db)).toEqual([
      '0001_records',
      '0002_launchpad_rules',
      '0003_prices_in_feed',
      '0004_early_rise',
      '0005_one_pool',
      '0006_bundler_groups',
      '0007_exchange_listings',
      '0008_listings_gone',
      '0009_coin_looks',
      '0010_candle_reading',
      '0011_model_costs',
      '0012_market_watch',
      '0013_model_trials',
      '0014_future_tests',
      '0015_local_models',
      '0016_model_exam',
      '0017_user_trades',
      '0018_near_fits',
      '0019_by_hand_and_gaps',
      '0020_own_question',
      '0021_picks',
      '0022_agent_exams',
      '0023_way_of_selling',
      '0024_backtests',
      '0025_source_limits',
      '0030_model_work',
    ])
  }, 170_000)
  beforeEach(async () => {
    await sql`truncate launchpads, coins, strategies, pools, usage_calls, uptime, data_issues, settings, live_ledgers cascade`.execute(
      world.db,
    )
  })
  afterEach(async () => {
    await Promise.all(open.splice(0).map((store) => store.close()))
  })
  afterAll(async () => {
    await world.db.destroy()
    await turn.end()
    rmSync(folder, { recursive: true, force: true })
  })
  const issues = async () => await world.db.selectFrom('data_issues').selectAll().execute()

  it('applies each migration once', async () => {
    expect(await migrate(world.db)).toEqual([])
  })

  it('gives back exactly what was saved, also from an empty computer', async () => {
    const store = await newStore()
    store.savePool(account())
    store.saveDecision(decision())
    store.savePosition(position())
    store.savePick(pick)
    store.saveTryout(tryout())
    store.saveTryout(tryout({ id: 't2', bundledPct: null, launchpad: null, peakPct: 0 }))
    const chosen = { provider: 'local' as const, model: 'Qwen', priority: 41.5, among: 25 }
    store.saveTryout(tryout({ id: 't3', pick: chosen }))
    store.addEquity({ at: NOON, pool: 1, equityUsd: 99.123456789 })
    await store.settle()
    expect(store.health).toMatchObject({ isUp: true, waiting: 0, issues: 0 })
    const elsewhere = await newStore()
    expect(elsewhere.pools()).toEqual([account()])
    expect(elsewhere.positions()).toEqual([position()])
    expect(elsewhere.decisions()).toEqual([decision()])
    expect(elsewhere.picks()).toEqual([pick])
    expect(elsewhere.tryouts()).toEqual(store.tryouts())
    expect(elsewhere.equity()[0]!.equityUsd).toBe(99.123456789)
  })

  it('keeps what a trade was expected to bring, and writes what it brought next to it', async () => {
    const store = await newStore()
    store.savePool(account())
    store.saveDecision(decision())
    store.savePosition(position())
    store.dropPosition('p1')
    store.addTrade(trade({ projection: expected }))
    await store.settle()
    const rows = await world.db.selectFrom('projections').selectAll().execute()
    expect(rows).toMatchObject([{ id: 'p1', kind: 'trade', decision_id: 'd1', based_on: 33 }])
    expect([rows[0]!.target_first, rows[0]!.middle, rows[0]!.actual].map(Number)).toEqual([
      ...[0.4, -1.2, 6],
    ])
    expect((await newStore()).trades()).toMatchObject([{ projection: expected, pnlPct: 6 }])
    expect(store.health.issues).toBe(0)
  })

  it('closes a trade once, and a late copy cannot reopen it', async () => {
    const store = await newStore()
    store.savePool(account())
    store.savePosition(position())
    await store.settle()
    store.dropPosition('p1')
    store.addTrade(trade())
    await store.settle()
    store.savePosition(position({ lastPrice: 9 }))
    await store.settle()
    const rows = await world.db.selectFrom('trades').selectAll().execute()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ last_price: '0.0036', tokens_left: '0' })
    expect(rows[0]).toMatchObject({ status: 'closed', worst_price: '0.0033', pnl_usd: '0.6' })
  })

  it('never uses or saves a record that fails the first check, and writes down why', async () => {
    const store = await newStore()
    store.savePool(account())
    store.addTrade(trade({ pnlUsd: 22_892 }))
    store.addTrade(trade({ id: 'p2', closedAt: NOON - 1 }))
    store.savePick({ ...pick, priceUsd: Number.NaN })
    store.saveTryout(tryout({ resultPct: -140 }))
    await store.settle()
    expect([store.trades(), store.picks(), store.tryouts()]).toEqual([[], [], []])
    expect(store.health.issues).toBe(4)
    const reasons = (await issues()).map(({ reason }) => reason).join()
    expect(reasons).toMatch(/profit is not what came back/)
    expect(reasons).toMatch(/closed before it opened/)
    expect(await world.db.selectFrom('trades').selectAll().execute()).toEqual([])
  })

  it('stops using a record that only the database refuses', async () => {
    const store = await newStore()
    // There is no balance this trade could belong to.
    store.savePool(account())
    await sql`alter table feed_picks add constraint test_refusal check (change_pct <> -12.5)`.execute(
      world.db,
    )
    store.savePick(pick)
    expect(store.picks()).toHaveLength(1)
    await store.settle()
    await sql`alter table feed_picks drop constraint test_refusal`.execute(world.db)
    expect(store.picks()).toEqual([])
    expect(store.health).toMatchObject({ isUp: true, issues: 1 })
    expect((await issues())[0]!.reason).toMatch(/database refused it.*test_refusal/)
  })

  it('keeps a good record when the database fails for a moment', async () => {
    const store = await newStore()
    store.savePool(account())
    await store.settle()
    // Every fault that is not about the record itself: a restart, a deadlock, a full disk, a timeout.
    const FAULTS = ['57P01', '40P01', '53100', '57014', '08006']
    const failWith = (code: string) =>
      sql
        .raw(
          `create or replace function fault() returns trigger language plpgsql as
           $$ begin raise exception 'fault' using errcode = '${code}'; end $$`,
        )
        .execute(world.db)
    try {
      for (const [index, code] of FAULTS.entries()) {
        await failWith(code)
        await sql`create or replace trigger fault before insert on feed_picks
          for each row execute function fault()`.execute(world.db)
        const faulty = await newStore()
        faulty.savePick({ ...pick, at: NOON + index })
        await faulty.settle()
        expect(faulty.picks()).toHaveLength(1)
        expect(faulty.health).toMatchObject({ waiting: 1, issues: 0, isUp: false })
      }
    } finally {
      await sql`drop function fault cascade`.execute(world.db)
    }
    await Promise.all(open.map((faulty) => faulty.settle()))
    expect(await world.db.selectFrom('feed_picks').selectAll().execute()).toHaveLength(5)
    expect(await issues()).toEqual([])
  })

  it('comes back by itself, also when nothing is waiting to be saved', async () => {
    const first = await newStore()
    first.savePool(account({ cashUsd: 40 }))
    await first.settle()
    await sql.raw(`alter table pools rename to pools_away`).execute(world.db)
    const late = await newStore()
    expect(late.canBuy).toBe(false)
    await sql.raw(`alter table pools_away rename to pools`).execute(world.db)
    await vi.waitFor(() => expect(late.canBuy).toBe(true), { timeout: 8_000 })
    expect(late.pools()[0]!.cashUsd).toBe(40)
  }, 15_000)

  it('never writes new balances over real ones it could not read', async () => {
    const first = await newStore()
    first.savePool(account({ cashUsd: 40, equityUsd: 40 }))
    first.saveSettings({ ...DEFAULT_SETTINGS, minScore: 71 })
    first.saveLiveLedger({ address: 'wallet', buying: null, holdings: [], trades: [] })
    await first.settle()
    const away = new Store(newFile(), { database: connect(1), strategies: engine.strategies })
    await away.open()
    expect(away.knowsBalances).toBe(false)
    await away.close()
    const back = await newStore()
    expect(back.knowsBalances).toBe(true)
    expect(back.pools()[0]!.cashUsd).toBe(40)
    expect(back.settings().minScore).toBe(71)
    expect(back.liveLedger().address).toBe('wallet')
  })

  it('saves what each buy and sale cost', async () => {
    const store = await newStore()
    store.savePool(account())
    store.savePosition(position())
    const cost = { tradeId: 'p1', at: NOON, feeUsd: 0.1, impactPct: 0.2, isEstimate: false }
    store.saveCost({ ...cost, side: 'buy' })
    store.saveCost({ ...cost, side: 'sell', at: NOON + MIN })
    await store.settle()
    expect(await world.db.selectFrom('trade_costs').selectAll().execute()).toHaveLength(2)
    expect(store.health.issues).toBe(0)
  })

  it('buys nothing when it was started without any database', () => {
    const store = new Store(newFile(), { needsDatabase: true })
    open.push(store)
    expect(store.canBuy).toBe(false)
  })

  it('sets one bad record aside and saves everything behind it', async () => {
    const store = await newStore()
    store.savePool(account())
    // There is no pool 7, so its value belongs to nothing.
    store.addEquity({ at: NOON, pool: 7, equityUsd: 100 })
    store.savePick(pick)
    store.saveTryout(tryout())
    await store.settle()
    expect(store.health).toMatchObject({ isUp: true, waiting: 0, issues: 1 })
    expect((await issues())[0]!.reason).toMatch(/There is no such pool/)
    const history = await readHistory(world.db, 0)
    expect([history.picks.length, history.tryouts.length, history.equity.length]).toEqual([1, 1, 0])
  })

  it('refuses impossible records by itself, even when the app does not', async () => {
    const store = await newStore()
    store.savePool(account())
    store.saveDecision(decision())
    await store.settle()
    const refuses = async (statement: string, why: RegExp) => {
      await expect(sql.raw(statement).execute(world.db)).rejects.toThrow(why)
    }
    // A coin that may be bought, so only the impossible part is refused.
    store.savePosition(position())
    await store.settle()
    const columns =
      'id, pool_id, strategy_version_id, mint, status, opened_at, cost_usd, fees_usd, entry_mcap_usd'
    const pool = '(select max(id) from pools)'
    await refuses(
      `insert into trades (${columns}) values ('x', ${pool}, 'scalp@1', 'CoinA', 'open', now(), 5, 0, 5e6)`,
      /check constraint/,
    )
    await refuses(
      `insert into trades (${columns}, closed_at, proceeds_usd, pnl_usd, pnl_pct, exit_reason)
       values ('x', ${pool}, 'scalp@1', 'CoinA', 'closed', now(), 5, 0, 5e6, now(), 5, 100, 0, 'stop')`,
      /check constraint/,
    )
    await refuses(
      `insert into trades (${columns}) values ('x', 999, 'scalp@1', 'CoinA', 'open', now(), 5, 0, 5e6)`,
      /constraint/,
    )
    await refuses(
      `insert into decisions (id, at, mint, price_usd, score, action, reason, strategies)
       values ('x', now(), 'Nobody', 1, 50, 'buy', '', '{}')`,
      /foreign key/,
    )
    await refuses(
      `insert into prices (mint, at, source, price_usd) values ('CoinA', now(), 's', 0)`,
      /check constraint/,
    )
    await refuses(
      `insert into bundler_checks (id, mint, at, source, held_pct) values ('x', 'CoinA', now(), 's', 318)`,
      /check constraint/,
    )
    await refuses(`update decisions set confidence = 7`, /check constraint/)
    const facts = 'start_usd, cash_usd, day_start_usd, value_usd'
    const about = 'number, active_version_id, strategy_since, strategy_start_usd, peak_usd'
    await refuses(
      `insert into pools (kind, ${facts}, ${about})
       values ('pool', 100, 100, 100, 100, 2, 'scalp@1', now(), 100, 100)`,
      /one_open_pool/,
    )
    await refuses(
      `insert into pools (kind, ${facts}) values ('pool', 100, 100, 100, 100)`,
      /check constraint/,
    )
  })

  it('keeps working without the database: nothing is bought, and nothing is lost', async () => {
    const file = newFile()
    const away = new Store(file, { database: connect(1), strategies: engine.strategies })
    expect(await away.open()).toBe(false)
    expect(away.canBuy).toBe(false)
    away.savePool(account())
    away.saveDecision(decision())
    away.savePosition(position())
    away.savePosition(position({ lastPrice: 0.0031 }))
    expect(away.positions()[0]!.lastPrice).toBe(0.0031)
    expect(away.health).toMatchObject({ isUp: false, waiting: 3 })
    await away.close()

    // The app restarts while the database is still away: the open trade is there.
    const restarted = new Store(file)
    expect(restarted.positions()).toEqual([position({ lastPrice: 0.0031 })])
    await restarted.close()

    const back = await newStore(file)
    expect(back.canBuy).toBe(true)
    expect(back.health).toMatchObject({ isUp: true, waiting: 0, issues: 0 })
    expect((await readHistory(world.db, 0)).positions).toEqual([position({ lastPrice: 0.0031 })])
    expect(back.decisions()).toEqual([decision()])
  })

  it('writes down a refused record even when it holds a character nothing can store', async () => {
    const store = await newStore()
    store.savePool(account())
    store.saveDecision(decision({ reason: 'bad \0 text' }))
    await store.settle()
    expect(store.health).toMatchObject({ waiting: 0, issues: 1 })
    expect(store.decisions()).toEqual([])
    expect((await issues())[0]).toMatchObject({
      source: 'decision',
      record: { reason: 'bad  text' },
    })
  })

  it('starts again with new balances and keeps everything it learned', async () => {
    const store = await newStore()
    store.savePool(account())
    store.addTrade(trade())
    store.saveTryout(tryout())
    store.saveDecision(decision())
    store.startAgain(NOON + MIN)
    expect(store.nextPoolNumber).toBe(2)
    const fresh = pool({ number: 2, startedAt: NOON + MIN })
    store.savePool(fresh)
    await store.settle()
    const elsewhere = await newStore()
    expect(elsewhere.pools()).toEqual([fresh])
    expect(elsewhere.nextPoolNumber).toBe(3)
    expect(elsewhere.trades()).toEqual([])
    expect(elsewhere.tryouts()).toHaveLength(1)
    expect(elsewhere.decisions()).toHaveLength(1)
    expect(await world.db.selectFrom('trades').selectAll().execute()).toHaveLength(1)
    expect(await world.db.selectFrom('pools').selectAll().execute()).toHaveLength(2)
  })

  it('adds every balance up again from its trades', async () => {
    const store = await newStore()
    // 100 to start, 0.6 earned, 10 put in the open trade and 5.4 of it already back.
    store.savePool(account({ cashUsd: 96 }))
    store.addTrade(trade({ id: 'closed', mint: 'CoinB', symbol: 'B' }))
    store.savePosition(position())
    await store.settle()
    expect(await recheckBalances(world.db)).toEqual([])
    store.savePool(account({ cashUsd: 22_988.94 }))
    await store.settle()
    expect(await recheckBalances(world.db)).toMatchObject([
      { name: 'pool', cashUsd: 22_988.94, expectedUsd: 96 },
    ])
  })

  it('knows what share of a day failed, and says unknown for an empty day', async () => {
    const store = await newStore()
    const day = new Date(Date.UTC(2026, 11, 30))
    expect(await failedShare(world.db, day)).toBeNull()
    for (const index of Array(98).keys()) store.savePick({ ...pick, at: NOON + index })
    await store.settle()
    expect(await failedShare(world.db, day)).toBe(0)
    await sql`insert into data_issues (id, at, source, reason)
      select n::text, ${new Date(NOON)}, 'prices', 'test' from generate_series(1, 2) n`.execute(
      world.db,
    )
    expect(await failedShare(world.db, day)).toBeCloseTo(0.02)
  })

  it('records when the app was running', async () => {
    const store = await newStore()
    store.saveUptime(NOON, NOON)
    store.saveUptime(NOON, NOON + 5 * MIN, 'closed')
    await store.settle()
    const rows = await world.db.selectFrom('uptime').selectAll().execute()
    expect(rows).toMatchObject([{ last_seen_at: new Date(NOON + 5 * MIN), end_reason: 'closed' }])
  })

  it('saves a backup that really restores, and keeps the last two weeks', async () => {
    const store = await newStore()
    store.savePool(account())
    store.addTrade(trade())
    store.savePick(pick)
    await store.settle()
    // The backup runs as the owner of the database, which here is the test login.
    const own = { ...config!, app: config!.test }
    const days = Array.from({ length: 16 }, (_, index) => new Date(NOON - index * 24 * 60 * MIN))
    const backups = join(folder, 'backups')
    const [newest] = await Promise.all(
      days.slice(0, 1).map((day) => backUp(own, TEST_DATABASE, backups, day)),
    )
    for (const day of days.slice(1))
      writeFileSync(join(backups, `desk-${day.toISOString().slice(0, 10)}.dump`), '')
    await backUp(own, TEST_DATABASE, backups, days[0])
    expect(readdirSync(backups)).toHaveLength(14)
    expect(await testRestore(config!, newest!)).toMatchObject({
      'public.trades': 1,
      'public.feed_picks': 1,
      'public.pools': 1,
      'blind.candles': 0,
    })
    // Cut off half-way, a backup must not look like one.
    const tomorrow = new Date(NOON + 24 * 60 * MIN)
    const unfinished = join(backups, `desk-${tomorrow.toISOString().slice(0, 10)}.dump`)
    const early: boolean[] = []
    const watch = setInterval(() => early.push(existsSync(unfinished)), 2)
    await backUp(own, TEST_DATABASE, backups, tomorrow)
    clearInterval(watch)
    expect(early.length).toBeGreaterThan(5)
    expect(early).not.toContain(true)
    expect(existsSync(unfinished)).toBe(true)
    expect(readdirSync(backups).filter((name) => name.endsWith('.part'))).toEqual([])
    writeFileSync(join(backups, 'broken.dump'), 'not a backup')
    await expect(testRestore(config!, join(backups, 'broken.dump'))).rejects.toThrow(/pg_restore/)
  }, 60_000)

  it('lets the agents read results, but not write, and not see blind tests or the wallet', async () => {
    const agents = openDatabase(config!, 'agents', TEST_DATABASE)
    const ask = (statement: string) => sql.raw(statement).execute(agents)
    try {
      await expect(ask('select * from trades')).resolves.toBeDefined()
      for (const hidden of ['live_ledgers', 'settings', 'usage_calls', 'data_issues', 'backtests'])
        await expect(ask(`select * from ${hidden}`)).rejects.toThrow(/permission denied/)
      await expect(ask('select * from blind.candles')).rejects.toThrow(/permission denied/)
      await expect(ask(`update launchpads set access = 'full'`)).rejects.toThrow(
        /permission denied|read-only/,
      )
      await expect(ask(`start transaction read write; delete from trades`)).rejects.toThrow(
        /permission denied/,
      )
    } finally {
      await agents.destroy()
    }
  })

  it('archives the four old balances, and refuses while one still has an open trade', async () => {
    await sql.raw('drop schema public cascade; create schema public').execute(world.db)
    await sql`drop schema if exists blind cascade`.execute(world.db)
    const before = Object.entries(MIGRATIONS).filter(([name]) => name < '0005')
    await migrate(world.db, Object.fromEntries(before))
    await sql
      .raw(
        `insert into strategies (id, name, style) values ('scalp', 'Scalp', 'day');
         insert into strategy_versions (id, strategy_id, version, settings, created_by)
           values ('scalp@1', 'scalp', 1, '{}', 'test');
         insert into pools (kind, strategy_id, start_usd, cash_usd, day_start_usd, value_usd)
           values ('bank', 'scalp', 100, 98, 98, 98);
         insert into launchpads (id, name, access) values ('pump-fun', 'pump.fun', 'full');
         insert into coins (mint, launchpad_id) values ('Old', 'pump-fun');
         insert into trades (id, pool_id, strategy_version_id, mint, status, opened_at, cost_usd,
             fees_usd, entry_mcap_usd, entry_price, tokens, tokens_left, last_price)
           values ('old', 1, 'scalp@1', 'Old', 'open', now(), 5, 0, 5e6, 1, 1, 1, 1)`,
      )
      .execute(world.db)
    await expect(migrate(world.db)).rejects.toThrow(/still open/)
    await sql
      .raw(
        `update trades set status = 'closed', closed_at = now(), proceeds_usd = 3, pnl_usd = -2,
           pnl_pct = -40, exit_reason = 'stop'`,
      )
      .execute(world.db)
    await migrate(world.db)
    expect(await world.db.selectFrom('pools').select(['status', 'end_reason']).execute()).toEqual([
      { status: 'closed', end_reason: 'archived' },
    ])
    expect(await world.db.selectFrom('trades').select('id').execute()).toHaveLength(1)
    const store = await newStore()
    expect([store.pools(), store.trades(), store.nextPoolNumber]).toEqual([[], [], 1])
  })
  it('keeps every pool that ran empty, with its trades and why the strategy changed', async () => {
    const store = await newStore()
    const first = account({ cashUsd: 12, equityUsd: 12 })
    store.savePool(first)
    store.addTrade(trade())
    store.savePool({ ...first, endedAt: NOON + MIN })
    const second = pool({ number: store.nextPoolNumber, strategy: 'runner' })
    store.savePool(second)
    const change = { id: 's', pool: 2, at: NOON + MIN, from: 'scalp', to: 'runner' } as const
    store.saveStrategySwitch({
      ...change,
      ...{ trigger: 'refill', reason: 'It was empty.', chosenBy: 'code', poolUsd: 100 },
    })
    await store.settle()
    // A late copy of the old pool does not open it again.
    const late = await newStore()
    late.savePool({ ...first, endedAt: null })
    await late.settle()
    expect(late.health.issues).toBe(0)
    const elsewhere = await newStore()
    expect(elsewhere.pools()).toEqual([{ ...first, endedAt: NOON + MIN }, second])
    expect(elsewhere.trades()).toEqual([trade()])
    expect(elsewhere.strategySwitches()).toMatchObject([change])
    expect(await recheckBalances(world.db)).toEqual([])
  })
})

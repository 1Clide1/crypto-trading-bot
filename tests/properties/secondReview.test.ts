import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PriceGuard, priceGuard } from '../../server/engine/priceGuard.ts'
import { DeskWorld } from './deskWorld.ts'
import { restartWithAnOpenTrade, stopThatSells, testsThatDecide } from '../../server/rehearsal.ts'
import { broken, SystemCheck, tooEarly, working } from '../../server/systemCheck.ts'
import { liveParts } from '../../server/liveParts.ts'
import type { LiveDeps } from '../../server/liveParts.ts'
import { LiveMarketFeed } from '../../server/marketFeed.ts'
import { BundlerScans } from '../../server/bundlerScans.ts'
import { WalletWatch } from '../../server/walletWatch.ts'
import { PriceLog } from '../../server/priceLog.ts'
import { NO_LOCAL } from '../../shared/localModels.ts'
import { nextJudge } from '../../shared/modelAdvice.ts'
import { candidate, pool } from '../engine/helpers.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'
import { Store } from '../../server/store.ts'
import { finishRun } from '../../server/db/labResults.ts'
import { engine } from '../../server/engine/index.ts'
import { SCHEMAS, WRITERS } from '../../server/db/records.ts'

const HOUR = 60 * 60_000
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] }))
afterEach(() => void vi.useRealTimers())

async function holding(world = new DeskWorld()) {
  await world.offerOne()
  if (world.desk.positions.length !== 1) throw new Error('The test needs an open trade.')
  return world
}

/** Each one failed before its fix. */
describe('findings of the second review', () => {
  it('a trade that loses everything is still recorded', async () => {
    const world = await holding()
    world.prices.set('CoinA', 0.000_000_1)
    await world.tick()
    expect(world.desk.positions).toHaveLength(0)
    expect(world.store.trades()).toHaveLength(1)
    expect(world.store.health.issues).toBe(0)
  })
  it('one reading of no liquidity does not sell anything while the price is the same', async () => {
    const world = await holding()
    world.liquidityUsd = 0
    await world.tick()
    expect(world.desk.positions).toHaveLength(1)
  })
  it('the time the app was off does not count towards writing a coin off', async () => {
    const world = await holding()
    world.crash(25 * HOUR)
    world.prices.set('CoinA', null)
    await world.tick()
    expect(world.desk.positions).toHaveLength(1)
  })
  it('close everything sells the real coin, also when the paper price is missing', async () => {
    const world = new DeskWorld()
    const paperSold = vi.fn(() => Promise.resolve())
    world.live = { paperBought: () => Promise.resolve(), paperSold }
    world.crash()
    await holding(world)
    world.prices.set('CoinA', null)
    await world.tick(61_000)
    world.desk.kill()
    expect(paperSold).toHaveBeenCalled()
  })
  it('one wrong low price read by two callers at once does not confirm a fall', () => {
    const guard = new PriceGuard()
    const at = (priceUsd: number) => ({ mint: 'coin', priceUsd, liquidityUsd: null, at: 0 })
    guard.accept(at(1), 0)
    expect(guard.accept(at(0.001), 5_000, at(1))).toBe(false)
    expect(guard.accept(at(0.001), 5_100, at(1))).toBe(false)
  })
})

const minute = 60_000
const empty = {
  candles: 0,
  candleCoins: 0,
  priceMinutes: null,
  walletTrades: 0,
  bundlerChecks: 0,
  tests: 0,
  candleMinutes: null,
  testMinutes: null,
  candlesDue: 0,
  coinsWaiting: 0,
}
const setup = () => {
  const world = new DeskWorld()
  const sign = { waiting: false, url: null, error: null, check: { ok: true, detail: 'Ready' } }
  const shown: ReturnType<LiveDeps['snapshot']> = {
    ...world.desk.snapshot(),
    marketFeed: { at: null, coins: [], error: null },
    signIns: { claude: sign, grok: sign, openai: sign, gemini: sign, local: sign },
    local: NO_LOCAL,
    database: world.store.health,
  }
  const deps: LiveDeps = {
    now: () => world.now,
    awakeSince: () => world.now - 3 * HOUR,
    isFeedNeeded: () => true,
    prices: async () => [],
    briefing: () => null,
    trackedWallets: () => 0,
    walletsAnsweredAt: () => null,
    analytics: () => world.desk.analytics(),
    snapshot: () => ({ ...shown, usage: world.usage.all(world.desk.settings, world.now) }),
    store: { filled: async () => empty, newestTrade: async () => null },
  }
  const part = (name: string) =>
    liveParts(deps, () => shown.trades).find((row) => row.part === name)!
  const status = async (name: string) => {
    const result = await part(name).look()
    return typeof result === 'string' ? 'working' : result.status
  }
  return { world, shown, deps, part, status }
}

describe('0.15.0 rehearsal isolation', () => {
  it('retires both price clocks after simulating a restart', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    await stopThatSells()
    await vi.advanceTimersByTimeAsync(30000)
    expect(vi.getTimerCount()).toBe(0)
    await restartWithAnOpenTrade()
    await vi.advanceTimersByTimeAsync(30000)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('does not seed the running price guard', async () => {
    const tick = { mint: 'Rehearsal1', at: 0, priceUsd: 1, liquidityUsd: null }
    priceGuard.clear()
    try {
      await stopThatSells()
      expect(priceGuard.isPlausible(tick)).toBe(false)
      await restartWithAnOpenTrade()
      expect(priceGuard.isPlausible(tick)).toBe(false)
    } finally {
      priceGuard.clear()
    }
  })
  it.fails('lets an already queued price check run during the backtest', async () => {
    const world = await holding()
    world.prices.set('CoinA', 0.9)
    const due = new Promise<void>((resolve) => setImmediate(() => resolve())).then(() =>
      world.desk.priceTick(),
    )
    const start = performance.now()
    testsThatDecide()
    const elapsed = Math.round(performance.now() - start)
    const open = world.desk.positions.length
    await due
    expect(world.store.trades()[0]?.exitReason).toBe('stop')
    expect(open, `The backtest kept the stop waiting for ${elapsed} ms`).toBe(0)
  })
})

describe('0.15.0 system checks', () => {
  it('does not declare recovery without an answer', async () => {
    const announce = vi.fn<(good: boolean, text: string) => void>()
    const step = { result: broken('gone') }
    const check = new SystemCheck({
      live: () => [{ part: 'Claude', look: () => step.result }],
      rehearsed: [],
      save: () => {},
      onChange: () => {},
      announce,
    })
    await check.run()
    expect(announce).toHaveBeenCalledWith(false, expect.stringContaining('Claude'))
    step.result = tooEarly('switched off')
    await check.run()
    const early = announce.mock.calls.length
    step.result = working('answered')
    await check.run()
    expect(early).toBe(1)
    expect(announce).toHaveBeenCalledTimes(2)
  })
  it('rechecks missing results during an eight-hour day after the grace period', async () => {
    const { world, deps, part, status } = setup()
    const name = 'Tests of the strategies'
    const check = new SystemCheck({
      live: () => [part(name)],
      now: deps.now,
      rehearsed: [],
      save: () => {},
      onChange: () => {},
      announce: () => {},
    })
    deps.awakeSince = () => check.awakeSince
    for (const day of [1, 2]) {
      if (day === 2) world.now += 16 * HOUR
      await check.work()
      for (const elapsed of Array.from({ length: 480 }, (_, index) => index + 1)) {
        world.now += minute
        await check.work()
        if (elapsed === 3) expect(check.state.parts[0]?.status).toBe('not-enough-data')
      }
    }
    expect(await status(name)).toBe('not-working')
    expect(check.state.parts[0]?.status).toBe('not-working')
  })
  it('does not reuse an old login failure after a successful judge answer', async () => {
    const { world, shown, status } = setup()
    shown.signIns.claude.check = { ok: false, detail: 'timeout' }
    world.usage.record(
      'claude',
      { job: 'test', tokens: 0, latencyMs: 45000, error: 'timeout' },
      world.now,
    )
    expect(await status('Claude')).toBe('not-working')
    world.now += minute
    world.usage.record('claude', { job: 'judge', tokens: 30, latencyMs: 700 }, world.now)
    expect(await status('Claude')).toBe('working')
  })
  it('does not treat the end of a cooldown as a successful answer', async () => {
    const { world, status } = setup()
    for (const delay of [1, 2, 3])
      world.usage.record(
        'claude',
        { tokens: 0, latencyMs: 45000, error: 'timeout', job: 'judge' },
        world.now + delay,
      )
    world.now += minute
    expect(await status('Claude')).toBe('not-working')
    world.now += 10 * minute
    expect(await status('Claude')).not.toBe('working')
  })
  it('distinguishes a delayed fallback from live prices', async () => {
    const { world, deps, status } = setup()
    const at = { time: world.now }
    deps.prices = async ([mint]) => [{ mint: mint!, priceUsd: 1, at: at.time, liquidityUsd: null }]
    expect(await status('Live prices')).toBe('working')
    at.time -= 30000
    expect(await status('Live prices')).not.toBe('working')
  })
  it('scans small coins without counting them toward readiness for larger coins', async () => {
    const { world, shown, status } = setup()
    const holdings = vi.fn(async () => ({ groups: [], heldPct: 0 }))
    const scans = new BundlerScans({
      store: world.store,
      settings: () => world.desk.settings,
      holdings,
    })
    const feed = new LiveMarketFeed({
      coins: async () => scans.fill([candidate({ mcapUsd: 500000, fetchedAt: Date.now() })]),
      rank: (coins) => world.desk.rank(coins),
      prices: async () => new Map(),
      isNeeded: () => true,
      aboutCostPct: () => null,
      onRanked: () => {},
      onChange: () => {},
    })
    const scanner = 'The linked-wallet scanner'
    expect(await status(scanner)).toBe('not-enough-data')
    await feed.refresh()
    await scans.work()
    shown.marketFeed = feed.current
    expect(shown.marketFeed.coins.map((coin) => coin.status)).toEqual(['small'])
    expect(holdings).toHaveBeenCalledTimes(1)
    expect(await status(scanner)).toBe('not-enough-data')
  })

  it('distinguishes a healthy empty feed from a failed request', async () => {
    const { world, shown, status } = setup()
    const feed = new LiveMarketFeed({
      coins: async () => [candidate({ mcapUsd: 10000 })],
      rank: (coins) => world.desk.rank(coins),
      prices: async () => new Map(),
      isNeeded: () => true,
      aboutCostPct: () => null,
      onRanked: () => {},
      onChange: () => {},
    })
    shown.marketFeed.error = 'source down'
    expect(await status('The feed')).toBe('not-working')
    await feed.refresh()
    shown.marketFeed = feed.current
    expect(shown.marketFeed).toMatchObject({ error: null, coins: [] })
    expect(shown.marketFeed.at).not.toBeNull()
    expect(await status('The feed')).not.toBe('not-working')
  })
  it('an answer about a candidate cannot cover a silent tracked wallet', async () => {
    const { world, status, deps } = setup()
    for (const state of ['on', 'candidate'] as const) {
      world.store.saveWallet({
        address: state.padEnd(32, '!'),
        label: state,
        sources: ['user'],
        status: state,
        note: '',
        trades30d: 0,
        split: {},
        addedAt: world.now,
        readTo: 0,
      })
    }
    const reply = { candidate: false }
    const watch = new WalletWatch({
      store: world.store,
      settings: () => world.desk.settings,
      now: deps.now,
      solUsd: () => null,
      launchpadsOf: async () => new Map(),
      read: async (questions) =>
        questions.map(({ params }) =>
          reply.candidate && params[0] === 'candidate'.padEnd(32, '!') ? [] : null,
        ),
    })
    deps.trackedWallets = () =>
      [...world.store.wallets().values()].filter((row) => row.status === 'on').length
    deps.walletsAnsweredAt = () => watch.answeredAt
    const name = 'The wallet tracker'
    await watch.work()
    expect(await status(name)).toBe('not-working')
    reply.candidate = true
    world.now += minute
    await watch.work()
    // Answers about a candidate are left out where they are counted.
    expect(watch.answeredAt).toBeNull()
    expect(await status(name)).not.toBe('working')
  })
})

describe('0.15.0 automatic judging', () => {
  it.fails('rare large errors can balance frequent small wins', () => {
    // All outcomes down. Forty common cases for each rare one, sampled independently.
    const common = 0.15 ** 2 - 0.05 ** 2
    const rare = 0.1 ** 2 - 0.9 ** 2
    expect(40 * common + rare).toBeCloseTo(0)
    const pair = {
      cheaper: 'claude-haiku-5',
      dearer: 'claude-sonnet-5',
      shared: 50,
      cheaperError: 0.15 ** 2,
      dearerError: 0.05 ** 2,
      spread: 0,
    }
    expect(nextJudge('haiku', [{ ...pair, shared: 49 }])).toBe('haiku')
    const chance = (40 / 41) ** 50
    expect(chance).toBeGreaterThan(0.29)
    expect(nextJudge('haiku', [pair])).toBe('haiku')
  })
  it.fails('does not go back and forth across the same margin on tiny differences', () => {
    const errors = Array.from({ length: 50 }, () => 0.01001)
    const choose = (current: string) => {
      const shared = errors.length
      const mean = errors.reduce((sum, value) => sum + value, 0) / shared
      const squares = errors.reduce((sum, value) => sum + (value - mean) ** 2, 0)
      return nextJudge(current, [
        {
          cheaper: 'claude-haiku-5',
          dearer: 'claude-sonnet-5',
          ...{ cheaperMs: 1_000, dearerMs: 1_000 },
          shared,
          cheaperError: 0.2 + mean,
          dearerError: 0.2,
          spread: Math.sqrt(squares / (shared - 1)),
        },
      ])
    }
    const first = choose('haiku')
    expect(choose(first)).toBe(first)
    errors.push(0.009, 0.009, 0.009, 0.009)
    const second = choose(first)
    errors.push(0.011, 0.011, 0.011, 0.011)
    const third = choose(second)
    expect(first === third && first !== second).toBe(false)
  })
})

describe('0.15.0 stored evidence', () => {
  const postgres = new MemoryDatabase()
  const store = new Store(':memory:', {
    database: postgres.connect().database,
    strategies: engine.strategies,
  })
  beforeAll(async () => {
    await postgres.start()
    expect(await store.open()).toBe(true)
  }, 60000)
  afterAll(async () => {
    await store.close()
    await postgres.stop()
  })
  it('saving an old cached list again cannot make stale prices fresh', async () => {
    const { deps, status, world } = setup()
    const now = Date.now()
    const coin = candidate({ mint: 'Cached', fetchedAt: now - 3 * HOUR })
    const log = new PriceLog({
      store,
      settings: () => world.desk.settings,
      now: () => now,
      coins: async () => [coin],
      lookUp: async () => [],
    })
    deps.store = store
    const name = 'The price history'
    expect(await status(name)).toBe('not-enough-data')
    await log.work()
    await store.settle()
    expect(await status(name)).not.toBe('working')
  })
  it('a cheaper judge must also be as fast', async () => {
    await postgres.run(`
      insert into coins (mint) select 'Trial' || num from generate_series(1,50) num;
      insert into coin_looks (mint, at, reason, price_usd, outcome)
        select mint, now(), 'trial', 1, 'up' from coins where mint like 'Trial%';
      insert into model_trials (mint, at, provider, model, p_up_first, latency_ms, cost_usd)
        select mint, at, 'claude', model, 0.7, 1000, cost from coin_looks
        cross join (values ('claude-haiku-5',0.001), ('claude-sonnet-5',0.01)) sizes(model,cost)
        where reason = 'trial'`)
    const judge = async () => nextJudge('sonnet', (await store.modelPairs()).pairs)
    expect(await judge()).toBe('haiku')
    await postgres.run("update model_trials set latency_ms = 44000 where model = 'claude-haiku-5'")
    const slow = (await store.trialScores()).find((row) => row.model === 'claude-haiku-5')
    expect(slow).toMatchObject({ graded: 50, usualMs: 44000 })
    expect(await judge()).toBe('sonnet')
  })
  it('a fresh benchmark cannot stand in for a stale coin history', async () => {
    const { deps, status } = setup()
    deps.store = store
    const name = 'Candles for the tests'
    await postgres.run(`
      insert into coins (mint) values ('OldCoin');
      insert into candle_series (mint,minutes,source,read_at)
        values ('OldCoin',5,'geckoterminal',now() - interval '21 days')`)
    expect(await status(name)).toBe('not-working')
    await postgres.run(`
      insert into candle_series (benchmark,minutes,source,read_at)
        values ('BTC',5,'coinbase',now())`)
    expect(await status(name)).toBe('not-working')
  })
  it('a lab interrupted after the first stage is not a finished run', async () => {
    const { deps, status } = setup()
    deps.store = store
    const name = 'Tests of the strategies'
    expect(await status(name)).toBe('not-working')
    await postgres.run(`
      insert into backtests (id, at, strategy_version_id, stage, trades, details)
        select 'partial', now() - interval '4 hours', id, 'backtest-1', 0, '{}'
        from strategy_versions limit 1`)
    expect((await store.filled())?.tests).toBe(1)
    expect(await status(name)).not.toBe('working')
    await finishRun(postgres.connect().database, Date.now())
    expect(await status(name)).toBe('working')
  })
  const name = 'One real trade, from the database to Analytics'
  const tradeAt = async (id: string) => {
    const { world, deps, shown, status } = setup()
    const at = world.now
    await postgres.run('truncate trades cascade')
    deps.store = store
    store.savePool(pool())
    const trade = {
      id,
      strategy: 'scalp' as const,
      mint: id,
      symbol: id,
      pool: 1,
      confidence: 0.5,
      openedAt: at,
      closedAt: at + minute,
      costUsd: 10,
      proceedsUsd: 10.6,
      pnlUsd: 0.6,
      pnlPct: 6,
      feesUsd: 0.2,
      exitReason: 'trail' as const,
    }
    store.addTrade(trade)
    world.store.addTrade(trade)
    shown.trades = [trade]
    for (const side of ['buy', 'sell'] as const)
      store.saveCost({
        tradeId: id,
        at: side === 'buy' ? at : at + minute,
        side,
        feeUsd: 0.1,
        impactPct: 0.1,
        isEstimate: false,
      })
    await store.settle()
    expect(await store.newestTrade()).toMatchObject({ id, hasCosts: true })
    expect(await status(name)).toBe('working')
    return { status, deps, world }
  }
  it('two sales cannot replace a missing buy cost', async () => {
    const { status } = await tradeAt('Clip')
    await postgres.run("update trade_costs set side = 'sell' where trade_id = 'Clip'")
    expect(await postgres.count("trade_costs where trade_id = 'Clip' and side = 'buy'")).toBe(0)
    expect(await status(name)).toBe('not-working')
  })
  it('an eligible trade must appear in Analytics', async () => {
    const { status, deps, world } = await tradeAt('Count')
    const report = world.desk.analytics()
    expect(report.strategies.find((row) => row.strategy === 'scalp')?.trades).toBe(1)
    deps.analytics = () => ({ ...report, strategies: [] })
    expect(await status(name)).toBe('not-working')
  })
  it('archived banks stay out of the current history', async () => {
    await tradeAt('Archive')
    await postgres.run(`
      insert into pools (kind,strategy_id,start_usd,cash_usd,day_start_usd,value_usd,status,ended_at,end_reason)
      values ('bank','scalp',100,100,100,100,'closed',now(),'archived');
      update trades set pool_id = (select id from pools where kind = 'bank') where id = 'Archive'`)
    const reopened = new Store(':memory:', { database: postgres.connect().database })
    expect(await reopened.open()).toBe(true)
    expect(reopened.trades().some((row) => row.id === 'Archive')).toBe(false)
    await reopened.close()
    expect((await store.newestTrade())?.id).not.toBe('Archive')
  })
  it('counts parallel race calls with the same timing and token count', async () => {
    const { database } = postgres.connect()
    const at = Date.now()
    const write = async (tokensIn: number, latencyMs: number) => {
      const call = SCHEMAS.call.parse({
        at,
        provider: 'claude',
        model: 'haiku',
        job: 'test',
        tokens: 100,
        tokensIn,
        tokensOut: 100 - tokensIn,
        latencyMs,
        ok: true,
        costUsd: 0.001,
      })
      await database.transaction().execute((trx) => WRITERS.call(trx, call))
    }
    await write(90, 500)
    await write(91, 501)
    expect(await postgres.count('usage_calls')).toBe(2)
    await write(92, 500)
    expect(await postgres.count('usage_calls')).toBe(3)
  })
  it('preserves a modern manual choice and a pre-upgrade non-default', async () => {
    for (const value of [
      '{"claudeJudgeModel":"sonnet","claudeJudgeAuto":false}',
      '{"claudeJudgeModel":"opus"}',
    ]) {
      await postgres.run(`insert into settings(id,value,changed_at) values ('main','${value}', now())
        on conflict(id) do update set value = excluded.value`)
      const reopened = new Store(':memory:', { database: postgres.connect().database })
      expect(await reopened.open()).toBe(true)
      expect(reopened.settings().claudeJudgeAuto).toBe(false)
      await reopened.close()
    }
  })
})

describe('0.15.0 validation', () => {
  it('checks the active strategy in the pool line of the briefing', async () => {
    const { deps, shown, status } = setup()
    const name = 'What models read first'
    expect(shown.pool.strategy).toBe('scalp')
    deps.briefing = () => 'The pool trades runner: none finished.'
    expect(await status(name)).toBe('not-working')
    deps.briefing = () =>
      'The pool trades runner: none finished.\nscalp, all coins it wanted: none.'
    expect(await status(name)).toBe('not-working')
  })
})

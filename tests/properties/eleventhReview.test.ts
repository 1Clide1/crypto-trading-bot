import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { UsageTracker } from '../../server/agents/usage.ts'
import { Desk } from '../../server/desk.ts'
import { engine as real } from '../../server/engine/index.ts'
import { failureRate, whySwitch } from '../../server/engine/pool.ts'
import { whyNotPaths } from '../../server/local/paths.ts'
import { Store } from '../../server/store.ts'
import { Terminal } from '../../server/terminal.ts'
import { WalletWatch } from '../../server/walletWatch.ts'
import { LOCAL_GRADED, judgeLocal } from '../../shared/localModels.ts'
import type { JudgeAnswer, ProviderId, Trade } from '../../shared/types.ts'
import type { TrackedWallet } from '../../shared/wallets.ts'
import { candidate, win } from '../engine/helpers.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'

const NOON = Date.UTC(2026, 11, 31, 12)
const MIN = 60_000
const desks: Desk[] = []
afterEach(() => desks.splice(0).forEach((desk) => desk.shutdown()))

const answer = (provider: ProviderId): JudgeAnswer => ({
  ...{ provider, seat: 'Momentum', model: provider, pUpFirst: 0.95, pMoveAlreadySpent: 0 },
  ...{ pManipulated: 0, bestStrategy: 'scalp', note: 'good', latencyMs: 1, tokens: 1 },
})
const setup = () => {
  const market = { now: NOON, price: 1, whileChecking: () => {} }
  const coin = candidate({
    ...{ mint: 'M', symbol: 'M', priceUsd: 1, launchpadId: 'pump-fun', bundledPct: 1 },
    m5: win({ priceChangePct: 6, buyVolumeUsd: 9_000, sellVolumeUsd: 1_000 }),
    h1: win({ priceChangePct: 9 }),
  })
  const store = new Store(':memory:')
  const usage = new UsageTracker(store)
  usage.setConfigured('claude', true)
  usage.setConfigured('grok', true)
  const steer = vi.fn<() => Promise<{ provider: ProviderId; value: unknown } | null>>(
    async () => null,
  )
  const live = { paperBought: vi.fn(async () => {}), paperSold: vi.fn(async () => {}) }
  const terminal = new Terminal({
    ...{ rows: () => [], coin: async () => coin, bars: async () => [], onChange: () => {} },
    ...{ mayAct: () => desk.control === 'agents', gestureMs: 0 },
  })
  const desk: Desk = new Desk({
    engine: {
      ...real,
      enrich: async (known) => {
        market.whileChecking()
        return known
      },
      factCheck: () => null,
      fetchUniverse: async () => [coin],
      fetchPrices: async (mints) =>
        mints.map((mint) => ({
          ...{ mint, priceUsd: market.price, liquidityUsd: 5e5, at: market.now },
        })),
    },
    ...{ store, usage, terminal, live },
    coins: { byMint: async () => [coin] },
    judges: {
      judge: async () => ({ answers: [answer('claude'), answer('grok')], failures: [] }),
      ...{ tune: async () => null, prepare: () => {}, chooseStrategy: async () => null },
      ...{ steer, activity: [] },
    },
    costPct: async () => 1,
    now: () => market.now,
    isProven: () => true,
  })
  // The models may sell early only while they decide.
  desk.settings = { ...desk.settings, trader: 'ai' }
  desks.push(desk)
  return { desk, store, market, live, steer }
}

describe('a trade by hand', () => {
  it('is bought at the price of now, or not at all', async () => {
    const { desk, market } = setup()
    desk.takeOver()
    // The safety report takes seconds, and the coin doubles meanwhile.
    market.whileChecking = () => (market.price = 2)
    await desk.buyAsUser('M').catch(() => {})
    for (const { entryPrice } of desk.positions) expect(entryPrice).toBeGreaterThan(1.9)
  })
  it('is refused when the price ran away, and bought when it hardly moved', async () => {
    const { desk, market } = setup()
    desk.takeOver()
    market.whileChecking = () => (market.price = 1.06)
    await expect(desk.buyAsUser('M')).rejects.toThrow('Price moved 6.0%')
    expect(desk.positions).toEqual([])
    market.whileChecking = () => (market.price = 1.04)
    await desk.buyAsUser('M')
    expect(desk.positions[0]!.entryPrice).toBeGreaterThan(1.039)
  })
  it('never makes the strategy lose its place', () => {
    const { desk } = setup()
    const { pool } = desk
    const lost = {
      ...{ id: 'mine', mint: 'M', symbol: 'M', strategy: pool.strategy, pickedBy: 'user' },
      ...{ openedAt: NOON, closedAt: NOON + MIN, costUsd: 25, proceedsUsd: 0, pnlUsd: -25 },
      ...{ pnlPct: -100, pool: pool.number, feesUsd: 0 },
    } as Trade
    const after = { ...pool, equityUsd: pool.strategyStartUsd - 25 }
    const info = real.strategies.find(({ id }) => id === pool.strategy)!
    expect(whySwitch(after, [lost], info, 1)).toBeNull()
  })
})

describe('settings with places on this computer', () => {
  const [engine, folders] = ['D:\\ai\\llama-server.exe', ['D:\\models']]
  const before = { localEngine: engine, localFolders: folders }
  it('can be saved while a drive is unplugged, as long as the places stay the same', () => {
    expect(whyNotPaths(before, before, () => false)).toBeNull()
    expect(whyNotPaths(before, { ...before, localFolders: [] }, () => false)).toBeNull()
  })
  it('still refuses a new place that is not there, or another program', () => {
    const more = { ...before, localFolders: [...folders, 'E:\\more'] }
    expect(whyNotPaths(before, more, () => false)).toMatch(/not there/)
    expect(whyNotPaths(before, more, () => true)).toBeNull()
    const other = { ...before, localEngine: 'D:\\ai\\other.exe' }
    expect(whyNotPaths(before, other, () => true)).toMatch(/llama-server/)
  })
})

describe('a local model next to the cloud', () => {
  const compared = (shared: number) =>
    judgeLocal({
      ...{ model: 'small', asked: 60, failed: 0, usualMs: 900, slowMs: 900, costUsd: 0 },
      ...{ graded: 60, error: 0.4, shared, sharedError: 0.4, rivalError: 0.1 },
    }).verdict
  it('is refused only on enough questions that both answered', () => {
    expect(compared(LOCAL_GRADED - 1)).not.toBe('refused')
    expect(compared(LOCAL_GRADED)).toBe('refused')
  })
})

describe('a coin that only nearly met the rules', () => {
  it('is measured apart from coins that met them all', () => {
    const { desk } = setup()
    const { pool } = desk
    const near = Array.from({ length: 10 }, (_, index) => ({
      ...{ id: `near${index}`, mint: `M${index}`, strategy: pool.strategy, pickedBy: 'rule' },
      ...{ fitPct: 88, isPractice: true, pool: pool.number, pnlUsd: -1, pnlPct: -8 },
      ...{ openedAt: pool.strategySince + index, closedAt: pool.strategySince + index + MIN },
    })) as Trade[]
    expect(failureRate(pool, near)).toEqual({ pct: null, trades: 0 })
  })
})

describe('an open trade by hand', () => {
  it('does not make the strategy lose its place either, but its own losses do', () => {
    const { desk } = setup()
    const { pool } = desk
    const info = real.strategies.find(({ id }) => id === pool.strategy)!
    const after = { ...pool, equityUsd: pool.strategyStartUsd - 25 }
    expect(whySwitch(after, [], info, 1, -25)).toBeNull()
    expect(whySwitch(after, [], info, 1, -10)).toMatchObject({ trigger: 'drop' })
    // Nor does a win by hand hide that the strategy loses.
    const same = { ...pool, equityUsd: pool.strategyStartUsd }
    expect(whySwitch(same, [], info, 1, 25)).toMatchObject({ trigger: 'drop' })
  })
})

describe('real money', () => {
  const sellAs = async (provider: ProviderId) => {
    const { desk, store, live, steer, market } = setup()
    desk.start()
    await desk.scan()
    expect(live.paperBought).toHaveBeenCalledTimes(1)
    const value = { action: 'sell', target: '1', reason: 'It stopped rising' }
    steer.mockResolvedValue({ provider, value })
    market.now += 2_000
    await desk.pilotTurn()
    return { sold: live.paperSold.mock.calls.length, why: store.trades()[0]?.exitReason }
  }
  it('is sold early when Claude says so', async () => {
    expect(await sellAs('claude')).toEqual({ sold: 1, why: 'agent' })
  })
  it('is never sold early on the word of a local model', async () => {
    expect((await sellAs('local')).sold).toBe(0)
  })
})

describe('with a database', () => {
  const postgres = new MemoryDatabase()
  beforeAll(async () => {
    await postgres.start()
  }, 60_000)
  beforeEach(() => postgres.empty())
  afterAll(() => postgres.stop())

  it('a local model is compared with the cloud on the same questions', async () => {
    const store = new Store(':memory:', { database: postgres.connect().database })
    await store.open()
    // Ten questions for both, equally well answered. Fifty hard ones only the local model had.
    await postgres.run(`
      insert into coins (mint) select 'Q' || number from generate_series(1, 60) number;
      insert into coin_looks (mint, at, reason, price_usd, outcome)
        select 'Q' || number, '2026-12-30', 'trial', 1, 'up' from generate_series(1, 60) number;
      insert into model_trials (mint, at, provider, model, p_up_first, latency_ms)
        select 'Q' || number, '2026-12-30', 'local', 'small', case when number <= 10 then 0.8 else 0.4 end, 900
        from generate_series(1, 60) number;
      insert into model_trials (mint, at, provider, model, p_up_first, latency_ms)
        select 'Q' || number, '2026-12-30', 'claude', 'claude-sonnet-9', 0.8, 900
        from generate_series(1, 10) number`)
    const small = (await store.trialScores()).find(({ model }) => model === 'small')
    await store.close()
    expect(judgeLocal(small).verdict).not.toBe('refused')
  })
  it('a look at a wallet that failed is not taken for a quiet wallet', async () => {
    const store = new Store(':memory:', { database: postgres.connect().database })
    await store.open()
    const address = 'A'.repeat(40)
    const wallet: TrackedWallet = {
      ...{ address, label: 'one', sources: ['user'], status: 'on', note: '' },
      ...{ trades30d: 0, split: {}, addedAt: NOON - MIN, readTo: 0 },
    }
    store.saveWallet(wallet)
    const clock = { now: NOON }
    const watch = new WalletWatch({
      ...{ store, settings: () => ({ launchpads: {} }), solUsd: () => 100 },
      launchpadsOf: async () => new Map(),
      // Solana answers, but not this question.
      read: async (questions) => questions.map(() => null),
      now: () => clock.now,
    })
    for (const turn of Array(12).keys()) {
      await watch.work()
      clock.now = NOON + (turn + 1) * 20_000
    }
    const { readTo } = store.wallets().get(address)!
    await store.close()
    // Read up to now would mean that what it signed until then is never asked for again.
    expect(readTo).toBe(0)
  })
})

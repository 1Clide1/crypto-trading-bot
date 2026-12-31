import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { UsageTracker } from '../server/agents/usage.ts'
import { Desk } from '../server/desk.ts'
import { engine as real } from '../server/engine/index.ts'
import { failureRate, summariesOf } from '../server/engine/pool.ts'
import { projectBalance } from '../server/projection.ts'
import { MOST_SAVED, SavedCoins } from '../server/savedCoins.ts'
import { Store } from '../server/store.ts'
import { Terminal } from '../server/terminal.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Bar, Candidate, Rejection, SavedCoin } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const NOON = Date.UTC(2026, 11, 31, 12)
const open: Desk[] = []
afterEach(() => open.splice(0).forEach((desk) => desk.shutdown()))

const setup = (over: Partial<Candidate> = {}, costPct: number | null = 1) => {
  const market = { now: NOON, price: 1, fact: null as Rejection | null }
  const coin = candidate({ mint: 'M', priceUsd: 1, launchpadId: 'pump-fun', ...over })
  const store = new Store(':memory:')
  const usage = new UsageTracker(store)
  const paperBought = vi.fn(async () => {})
  const terminal = new Terminal({
    ...{ rows: () => [], coin: async () => coin, bars: async () => [], onChange: () => {} },
    ...{ mayAct: () => desk.control === 'agents', gestureMs: 0 },
  })
  const desk: Desk = new Desk({
    engine: {
      ...real,
      enrich: async (known) => known,
      factCheck: () => market.fact,
      fetchPrices: async (mints) =>
        mints.map((mint) => ({
          ...{ mint, priceUsd: market.price, liquidityUsd: 5e5, at: market.now },
        })),
    },
    ...{ store, usage, terminal },
    coins: { byMint: async ([mint]) => (mint === 'M' ? [coin] : []) },
    judges: {
      ...{ judge: vi.fn(), tune: vi.fn(), steer: vi.fn(), prepare: vi.fn() },
      ...{ chooseStrategy: vi.fn(), activity: [] },
    },
    costPct: async () => costPct,
    live: { paperBought, paperSold: vi.fn(async () => {}) },
    now: () => market.now,
    isProven: () => true,
  })
  open.push(desk)
  return { desk, store, market, paperBought }
}

describe('trading by hand', () => {
  it('works without any model, only for paper, and only after taking over', async () => {
    const { desk, store, paperBought } = setup()
    await expect(desk.buyAsUser('M')).rejects.toThrow('Take over first')
    desk.takeOver()
    await desk.buyAsUser('M')
    expect(desk.positions).toMatchObject([{ mint: 'M', pickedBy: 'user', isPractice: true }])
    expect(desk.pool.cashUsd + desk.positions[0]!.costUsd).toBeCloseTo(desk.pool.startUsd, 6)
    expect(paperBought).not.toHaveBeenCalled()
    desk.closeOne(desk.positions[0]!.id)
    expect(store.trades()).toMatchObject([{ pickedBy: 'user', exitReason: 'manual' }])
    // Bought once is bought once, whoever chose it.
    await expect(desk.buyAsUser('M')).rejects.toThrow('Already bought once')
  })

  it.each([
    ['a launchpad that is off', { launchpadId: 'no-such-launchpad' }, 1, /Not bought/],
    ['a coin that is too small', { mcapUsd: 500_000 }, 1, /Not bought/],
    ['a cost nobody knows', {}, null, /costs to trade is unknown/],
    ['a cost over the limit', {}, 9, /more than the/],
  ])('is refused for %s', async (_what, over, costPct, why) => {
    const { desk } = setup(over, costPct)
    desk.takeOver()
    await expect(desk.buyAsUser('M')).rejects.toThrow(why)
    expect(desk.positions).toEqual([])
  })

  it('is held to the price the user saw', async () => {
    const { desk } = setup()
    desk.takeOver()
    await expect(desk.buyAsUser('M', 0.98)).rejects.toThrow('2.04% higher than the one you saw')
    expect(desk.positions).toEqual([])
    // Cheaper than expected is no problem.
    await desk.buyAsUser('M', 1.2)
    expect(desk.positions).toHaveLength(1)
  })
  it('is refused when the buy itself would push the price up too far', async () => {
    const { desk } = setup()
    desk.takeOver()
    desk.updateSettings({ ...desk.settings, maxSlippagePct: 0.001 })
    await expect(desk.buyAsUser('M', 1)).rejects.toThrow(/Slippage would be 0\.\d+%/)
    expect(desk.positions).toEqual([])
  })

  it('counts the rise since then and the push of the buy together', async () => {
    const { desk } = setup()
    desk.takeOver()
    // Each of the two alone stays under the limit of 1%.
    await expect(desk.buyAsUser('M', 1 / 1.00999)).rejects.toThrow(/Slippage would be 1\.0\d%/)
    expect(desk.positions).toEqual([])
    await desk.buyAsUser('M', 1 / 1.005)
    expect(desk.positions).toHaveLength(1)
  })

  it('is refused by the safety report, and without a price', async () => {
    const { desk, market } = setup()
    desk.takeOver()
    await expect(desk.buyAsUser('other')).rejects.toThrow('no fresh price')
    market.fact = {
      ...{ mint: 'M', symbol: 'M', stage: 'facts', check: 'mint', at: NOON, benchMinutes: 1 },
      detail: 'more coins can be made',
    }
    await expect(desk.buyAsUser('M')).rejects.toThrow('more coins can be made')
  })

  it('never buys more at once than the limit, and the stop sells without a model', async () => {
    const { desk, store, market } = setup()
    desk.takeOver()
    await desk.buyAsUser('M')
    const { costUsd } = desk.positions[0]!
    expect(costUsd).toBeLessThanOrEqual(desk.pool.startUsd * (DEFAULT_SETTINGS.maxCoinPct / 100))
    market.now += 3_000
    market.price = 0.7
    await desk.priceTick()
    expect(store.trades()).toMatchObject([{ exitReason: 'stop' }])
  })

  it('the activity keeps the name of the local model that was in use then', () => {
    const { desk } = setup()
    desk.updateSettings({ ...desk.settings, localModel: 'Qwen3.5-4B-Q4_K_M' })
    desk.say('local', 'info', 'first')
    desk.updateSettings({ ...desk.settings, localModel: 'gemma-3-12b-it' })
    desk.say('local', 'info', 'second')
    desk.say('claude', 'info', 'third')
    const named = desk.snapshot().feed.map(({ text, model }) => [text, model])
    expect(named).toContainEqual(['first', 'Qwen3.5-4B-Q4_K_M'])
    expect(named).toContainEqual(['second', 'gemma-3-12b-it'])
    expect(named).toContainEqual(['third', undefined])
  })

  it('says nothing about the strategy', async () => {
    const { desk, store, market } = setup()
    desk.takeOver()
    await desk.buyAsUser('M')
    market.now += 3_000
    market.price = 0.7
    await desk.priceTick()
    const trades = store.trades()
    expect(trades).toHaveLength(1)
    expect(failureRate(desk.pool, trades)).toEqual({ pct: null, trades: 0 })
    expect(projectBalance(desk.pool, trades, market.now).trades).toBe(0)
    expect(desk.analytics().strategies.every(({ trades: count }) => count === 0)).toBe(true)
    // It did cost the pool, so the pool says who did it.
    expect(summariesOf([desk.pool], trades)[0]!.byStrategy).toMatchObject([{ strategy: 'you' }])
  })
})

describe('saved coins', () => {
  const setup = () => {
    const settings = { savedCoins: [] as SavedCoin[] }
    const byMint = vi.fn(async (mints: string[]) =>
      mints.includes('A') ? [candidate({ mint: 'A', priceUsd: 2 })] : [],
    )
    const clock = { now: NOON }
    const saved = new SavedCoins({
      ...{ settings: () => settings, byMint, isNeeded: () => true, onChange: () => {} },
      ...{ save: (coins) => (settings.savedCoins = coins), now: () => clock.now },
    })
    return { saved, byMint, clock }
  }
  const coin = (mint: string): SavedCoin => ({ mint, symbol: mint, name: mint })
  it('keeps each once, with a price as soon as there is one, until it is removed', async () => {
    const { saved, byMint } = setup()
    for (const mint of ['A', 'gone', 'A']) saved.set(coin(mint), true)
    await saved.work()
    await saved.work()
    expect(byMint).toHaveBeenCalledTimes(1)
    expect(saved.rows.map(({ mint, priceUsd }) => [mint, priceUsd])).toEqual([
      ['gone', null],
      ['A', 2],
    ])
    saved.set(coin('A'), false)
    expect([saved.has('A'), saved.has('gone')]).toEqual([false, true])
  })
  it('has a limit, and says so', () => {
    const { saved } = setup()
    for (const index of Array(MOST_SAVED).keys()) saved.set(coin(`coin ${index}`), true)
    expect(() => saved.set(coin('one more'), true)).toThrow('Remove one first')
  })
})

describe('settings', () => {
  const postgres = new MemoryDatabase()
  beforeAll(async () => {
    await postgres.start()
  }, 60_000)
  afterAll(() => postgres.stop())
  it('are all there again after a restart, with the saved coins', async () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      savedCoins: [{ mint: 'M', symbol: 'COIN', name: 'A coin' }],
      ...{ localFolders: ['D:\\Models'], localModel: 'small', localModelAuto: false },
    }
    const store = new Store(':memory:', { database: postgres.connect().database })
    await store.open()
    store.saveSettings(settings)
    await store.settle()
    expect(store.health.issues).toBe(0)
    await store.close()
    const again = new Store(':memory:', { database: postgres.connect().database })
    await again.open()
    expect(again.settings()).toEqual(settings)
    await again.close()
  })
})

describe('how far back a chart goes', () => {
  it('starts with a day, changes when asked, and ignores an answer that came too late', async () => {
    const waiting = new Map<string, (bars: Bar[]) => void>()
    const terminal = new Terminal({
      ...{ rows: () => [], coin: async () => candidate({ mint: 'A' }), onChange: () => {} },
      mayAct: () => true,
      bars: (_mint, _pool, range) =>
        range === 'day' ? Promise.resolve([]) : new Promise((done) => waiting.set(range, done)),
    })
    await terminal.showCoin('A')
    expect(terminal.state.coin!.range).toBe('day')
    const [month, year] = [terminal.showRange('month'), terminal.showRange('year')]
    const bar = (close: number): Bar => ({ time: NOON, open: 1, high: 9, low: 1, close })
    waiting.get('year')!([bar(2)])
    waiting.get('month')!([bar(3)])
    await Promise.all([month, year])
    expect(terminal.state.coin).toMatchObject({ range: 'year', bars: [{ close: 2 }] })
  })
})

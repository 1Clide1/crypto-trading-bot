import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { engine } from '../../server/engine/index.ts'
import { confirmOrigin } from '../../server/engine/origin.ts'
import { launchpadRows } from '../../server/launchpadRows.ts'
import { LiveMarketFeed } from '../../server/marketFeed.ts'
import { Origins } from '../../server/origins.ts'
import { Store } from '../../server/store.ts'
import { Tryouts } from '../../server/tryouts.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { RankedCoin, Trade } from '../../shared/types.ts'
import { candidate, pool, position } from '../engine/helpers.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'
import { DeskWorld, answer } from './deskWorld.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const HOUR = 60 * 60_000
const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
}, 60_000)
beforeEach(() => postgres.empty())
const opened: Store[] = []
afterAll(async () => {
  for (const store of opened) await store.close()
  await postgres.stop()
})

const openStore = async (isAway = false) => {
  const { database, trouble } = postgres.connect()
  trouble.isAway = isAway
  const store = new Store(':memory:', { database, strategies: engine.strategies })
  opened.push(store)
  await store.open()
  return { store, trouble }
}
const bought = (id: string, launchpadId: string) => {
  const times = { openedAt: NOON, lastPriceAt: NOON }
  return position({ id, mint: id, symbol: id, launchpadId, entryMcapUsd: 5e6, pool: 1, ...times })
}
const listed = (coin = candidate()): RankedCoin => ({
  coin,
  wantedBy: ['scalp'],
  status: 'ready',
  isTest: false,
  fitPct: 100,
  priority: 80,
  why: '',
})

describe('findings of the third review', () => {
  it('the transfer fee is read for a coin that has a label too', async () => {
    const readFees = vi.fn(async (mints: string[]) => new Map(mints.map((mint) => [mint, 300])))
    const origins = new Origins({ store: new Store(':memory:'), readFees })
    const coin = candidate({ launchpad: 'stonkfun', launchpadId: 'stonkfun' })
    origins.fill([coin])
    await origins.work()
    expect(origins.fill([coin])[0]!.transferFeePct).toBe(3)
  })
  it('a coin whose transfer fee is unknown is not bought as if it had none', async () => {
    const world = new DeskWorld()
    world.facts = { launchpad: 'stonkfun', launchpadId: 'stonkfun', transferFeePct: null }
    await world.offerOne()
    expect(world.desk.positions).toEqual([])
  })
  it('a coin that falls under $1M while the agents decide is not bought', async () => {
    const world = new DeskWorld()
    world.facts = { mcapUsd: 1_010_000, priceUsd: 1 }
    world.listed = ['CoinA']
    world.desk.start()
    await world.scan()
    world.prices.set('CoinA', 0.96)
    await world.reply([answer('claude', 0.9), answer('grok', 0.9)])
    expect(world.desk.positions).toEqual([])
  })
  it('the database accepts a coin whose label Jupiter corrected', async () => {
    const { store } = await openStore()
    store.savePool(pool())
    store.savePrice({
      ...{ mint: 'coin', symbol: 'coin', at: NOON - 1000, launchpadId: 'met-dbc' },
      ...{ priceUsd: 1, mcapUsd: 5e6, liquidityUsd: 1e5, m5Pct: 1, h1Pct: 1, h24Pct: 1 },
      ...{ buys: 1, sells: 1, buyVolumeUsd: 1, sellVolumeUsd: 1, holders: 5, topHoldersPct: 1 },
    })
    await store.settle()
    store.savePosition(bought('coin', 'bags'))
    await store.settle()
    expect(await postgres.count('trades')).toBe(1)
  })
  it('a buy the database refused does not come in later as a finished trade', async () => {
    const { store } = await openStore()
    store.savePool(pool())
    const held = bought('bad', 'heaven')
    store.savePosition(held)
    await store.settle()
    const { id, strategy, mint, symbol, openedAt, costUsd, confidence } = held
    const finished: Trade = {
      ...{ id, strategy, mint, symbol, openedAt, costUsd, confidence },
      ...{ closedAt: NOON + HOUR, proceedsUsd: costUsd + 1, pnlUsd: 1, pnlPct: 1 },
      ...{ feesUsd: 0.1, exitReason: 'trail', entryMcapUsd: 5e6, pool: 1 },
    }
    store.dropPosition(id)
    store.addTrade(finished)
    await store.settle()
    expect(await postgres.count('trades')).toBe(0)
  })
  it('a new launchpad does not reset settings that could not be read yet', async () => {
    const launchpads = { ...DEFAULT_SETTINGS.launchpads, 'pump-fun': 'off' as const }
    const first = await openStore()
    first.store.savePool(pool())
    first.store.saveSettings({ ...DEFAULT_SETTINGS, launchpads })
    await first.store.settle()
    const { store, trouble } = await openStore(true)
    const world = new DeskWorld()
    world.store = store
    world.crash()
    expect(() => world.desk.setLaunchpad('new:brand.new', 'off')).toThrow(/still being read/)
    trouble.isAway = false
    await store.settle()
    world.desk.readHistory()
    expect(world.desk.settings.launchpads['pump-fun']).toBe('off')
  })
  it('starting again does not reset settings that could not be read yet', async () => {
    const chosen = { ...DEFAULT_SETTINGS, hardStopPct: 7, trialStartedAt: NOON }
    const first = await openStore()
    first.store.savePool(pool())
    first.store.saveSettings(chosen)
    await first.store.settle()
    const { store, trouble } = await openStore(true)
    const world = new DeskWorld()
    world.store = store
    world.crash()
    try {
      world.desk.resetPaper()
    } catch {
      // Refusing it while nothing was read yet is right as well.
    }
    trouble.isAway = false
    await store.settle()
    world.desk.readHistory()
    const again = await openStore()
    expect(again.store.settings().hardStopPct).toBe(7)
  })
  it('the Launchpads tab shows the results of its coins', () => {
    const clock = { now: NOON }
    const tryouts = new Tryouts({
      engine,
      store: new Store(':memory:'),
      settings: () => DEFAULT_SETTINGS,
      bundledPct: async () => null,
      now: () => clock.now,
    })
    tryouts.note([listed()])
    clock.now += 10_000
    const { mint } = candidate()
    tryouts.onPrices([{ mint, priceUsd: 0.5, liquidityUsd: null, at: clock.now }])
    const rows = launchpadRows([], tryouts.origins.launchpads, DEFAULT_SETTINGS)
    expect(rows.find(({ id }) => id === 'pump-fun')!.measured).toBe(1)
  })
  it('Solana being busy is not taken for an answer about a coin', async () => {
    const busy = () => Promise.reject(new Error('code 429'))
    const mint = '613pZo1z3DRD2iByu31DLTN6oHCr9SdjbgSrM6Z3NmB2'
    const confirm = vi.fn(() => confirmOrigin(mint, null, busy, busy))
    const clock = { now: NOON }
    const store = new Store(':memory:')
    const readFees = async () => new Map<string, number>()
    const origins = new Origins({ store, confirm, readFees, now: () => clock.now })
    const coin = candidate({ mint, launchpad: null, launchpadId: null })
    for (const later of [0, 3 * HOUR]) {
      clock.now = NOON + later
      origins.fill([coin])
      // The fees of all coins go first, in one question.
      await origins.work()
      clock.now += 12_000
      await origins.work().catch(() => undefined)
    }
    expect(confirm).toHaveBeenCalledTimes(2)
  })
  it('a launchpad that is switched off leaves the screen, also between two prices', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOON })
    try {
      const state = { isOff: false, rounds: 0 }
      const feed = new LiveMarketFeed({
        coins: async () => [candidate()],
        // With a trade open, new prices for the screen are asked for less often.
        prices: async () => (state.rounds++ ? null : new Map()),
        rank: (coins) => (state.isOff ? [] : coins.map((coin) => listed(coin))),
        aboutCostPct: () => 1,
        onRanked: () => undefined,
        isNeeded: () => true,
        onChange: () => undefined,
      })
      await feed.refresh()
      state.isOff = true
      vi.setSystemTime(NOON + 9_000)
      await feed.refresh()
      expect(feed.current.coins).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

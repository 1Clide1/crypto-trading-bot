import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EarlyRises } from '../../server/earlyRises.ts'
import { earlyPeakUsd } from '../../server/engine/earlyRise.ts'
import { engine } from '../../server/engine/index.ts'
import { rankCoins } from '../../server/engine/priority.ts'
import { Store } from '../../server/store.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { Candidate } from '../../shared/types.ts'
import { candidate } from '../engine/helpers.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'
import { DeskWorld } from './deskWorld.ts'

const MINUTE = 60_000
const NOON = Date.UTC(2026, 11, 30, 12)
const BORN = NOON - 600 * MINUTE
const postgres = new MemoryDatabase()
const opened: Store[] = []
beforeAll(async () => {
  await postgres.start()
}, 60_000)
afterAll(async () => {
  for (const store of opened) await store.close()
  await postgres.stop()
})
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] }))
afterEach(() => void vi.useRealTimers())

const openStore = async (isAway = false) => {
  const { database, trouble } = postgres.connect()
  trouble.isAway = isAway
  const store = new Store(':memory:', { database, strategies: engine.strategies })
  opened.push(store)
  await store.open()
  return { store, trouble }
}
/** Ten hours old, and not checked yet. */
const coinAt = (over: Partial<Candidate> = {}) =>
  candidate({ fetchedAt: NOON, ageMinutes: 600, earlyRise: 'unchecked', priceUsd: 1, ...over })
/** Five-minute candles, each with one price. */
const candles = (rows: [minute: number, price: number][]) => () =>
  Promise.resolve({
    data: {
      attributes: {
        ohlcv_list: rows.map(([minute, price]) => [
          (BORN + minute * MINUTE) / 1000,
          ...[price, price, price, price],
          1,
        ]),
      },
    },
  })

/** Marked `fails` until each is fixed. Then remove `.fails`, and it guards the fix. */
describe('findings of the fourth review', () => {
  it.fails('a coin remembered as a scam stays one, also when the database is late', async () => {
    const coin = coinAt()
    const first = await openStore()
    first.store.saveEarlyRise({
      ...{ mint: coin.mint, symbol: coin.symbol, bornAt: BORN, verdict: 'jumped' },
      ...{ peakUsd: 2e6, checkedAt: NOON },
    })
    await first.store.settle()
    const { store, trouble } = await openStore(true)
    const rises = new EarlyRises({ store, now: () => NOON, peakUsd: async () => 900_000 })
    rises.fill([coin])
    await rises.work()
    trouble.isAway = false
    await store.settle()
    await store.settle()
    const elsewhere = await openStore()
    expect(elsewhere.store.earlyRises().get(coin.mint)!.verdict).toBe('jumped')
    expect(rises.fill([coin])[0]!.earlyRise).toBe('jumped')
  })
  it.fails('one wrong price in a list does not clear a scam for good', async () => {
    const read = candles([
      [0, 0.1],
      [30, 0.5],
      [60, 0.2],
    ])
    const clock = { now: NOON }
    const store = new Store(':memory:')
    const peakUsd = (coin: Candidate) => earlyPeakUsd(coin, read)
    const rises = new EarlyRises({ store, now: () => clock.now, peakUsd })
    // It was worth $2.5M after half an hour. The first list has ten times its price.
    for (const priceUsd of [10, 1, 1]) {
      rises.fill([coinAt({ mcapUsd: 5e6, priceUsd })])
      await rises.work()
      clock.now += 11 * MINUTE
    }
    expect(store.earlyRises().get(candidate().mint)?.verdict).toBe('jumped')
  })
  it.fails('missing first candles are unknown, not a coin that stayed small', async () => {
    const read = candles([
      [180, 0.1],
      [240, 0.9],
    ])
    expect(await earlyPeakUsd(coinAt({ mcapUsd: 5e6 }), read)).toBeNull()
  })
  it.fails('a coin that is called never bought is not bought', async () => {
    const facts = { mcapUsd: 1_020_000 }
    const nothing = new Set<string>()
    const known = { held: nothing, bought: nothing, benched: nothing, shown: nothing }
    const [row] = rankCoins([candidate(facts)], DEFAULT_SETTINGS, known, NOON)
    const world = new DeskWorld()
    world.facts = facts
    await world.offerOne()
    const isBought = world.desk.positions.length > 0
    expect(isBought && row!.why.includes('never bought')).toBe(false)
  })
})

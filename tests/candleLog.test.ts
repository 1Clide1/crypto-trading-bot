import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CandleLog, KEPT_SIZES } from '../server/candleLog.ts'
import type { CandleRecord } from '../server/db/candles.ts'
import { checkSeries } from '../server/engine/candles.ts'
import type { BarSize, CandleBar, HistoryOpts, SizeHistory } from '../server/engine/candles.ts'
import { Store } from '../server/store.ts'
import type { LaunchpadAccess } from '../shared/types.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const NOW = Date.now()
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const isUp = { isUp: true, waiting: 0, issues: 0, problem: null }
const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
}, 60_000)
beforeEach(async () => {
  await postgres.empty()
  await postgres.run('truncate candle_series, blind.blocks cascade')
})
afterAll(() => postgres.stop())

const bar = (at: number): CandleBar => ({ t: at, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 })
const history = (size: BarSize, bars: CandleBar[]): SizeHistory => ({
  ...{ size, bars, from: null, to: null, wantedFrom: 0, reachedWantedFrom: true },
  ...{ stoppedBecause: 'done', pagesRead: 1, poolsUsed: [], check: checkSeries(bars, size, NOW) },
})
const found = (bars: CandleBar[], detail?: string) => ({
  sizes: {
    ...{ '1m': history('1m', []), '5m': history('5m', bars), '15m': history('15m', []) },
    ...{ '1h': history('1h', []), '1d': history('1d', []) },
  },
  problems: detail ? [{ where: 'test', detail }] : [],
})
type Read = (mint: string, opts: HistoryOpts) => Promise<ReturnType<typeof found>>
const none = () => Promise.resolve(found([]))

const turns = async (log: CandleLog, left: number): Promise<void> => {
  if (!left) return
  await log.work()
  await turns(log, left - 1)
}

describe('reading candles', () => {
  const setup = (coin: Read) => {
    const clock = { now: NOW }
    const saved: CandleRecord[] = []
    const need = vi.fn<Store['coinsNeedingCandles']>(async () => [
      { mint: 'Failed', symbol: 'F', readAt: null },
      { mint: 'Known', symbol: 'K', readAt: NOW - 8 * DAY },
    ])
    const log = new CandleLog({
      store: {
        saveCandles: (record) => void saved.push(record),
        coinsNeedingCandles: need,
        health: isUp,
      },
      coin,
      benchmark: none,
      now: () => clock.now,
    })
    return { clock, saved, log }
  }
  it('starts with what coins are compared with, then reads one coin after another', async () => {
    const coin = vi.fn<Read>(none)
    const { saved, log } = setup(coin)
    await turns(log, 5)
    expect(saved.slice(0, 2 * KEPT_SIZES.length).map(({ benchmark }) => benchmark)).toEqual([
      ...['BTC', 'BTC', 'BTC', 'SOL', 'SOL', 'SOL'],
    ])
    expect(coin.mock.calls.map(([mint]) => mint)).toEqual(['Failed', 'Known'])
    // Six months the first time. Later only what came after, and the day it ended in.
    const looksBack = coin.mock.calls.map(([, { lookbackMs }]) => lookbackMs! / DAY)
    expect(looksBack).toEqual([183, 9])
  })
  it('keeps what it got from a broken reading, but does not call it read', async () => {
    const start = NOW - DAY
    const { clock, saved, log } = setup(async () => found([bar(start)], 'HTTP 500'))
    await turns(log, 3)
    const own = saved.filter(({ mint }) => mint === 'Failed')
    expect(own.map(({ bars, read }) => [bars.length, read])).toEqual([[1, null]])
    await log.work()
    await log.work()
    // Both had trouble, so neither is asked again at once.
    expect(saved.filter(({ mint }) => mint).length).toBe(2)
    clock.now += 7 * HOUR
    await log.work()
    expect(saved.filter(({ mint }) => mint === 'Failed')).toHaveLength(2)
  })
  it('leaves out the candle that is not finished, because it would never be corrected', async () => {
    const { saved, log } = setup(async () => found([bar(NOW - 5 * 60_000), bar(NOW - 60_000)]))
    await turns(log, 3)
    const [first] = saved.filter(({ mint }) => mint)
    expect(first!.bars.map(({ at }) => at)).toEqual([NOW - 5 * 60_000])
    expect(first!.read?.note).toContain('done')
  })
  it('stops when the app does', async () => {
    const coin = vi.fn(none)
    const { log } = setup(coin)
    log.stop()
    await log.work()
    expect(coin).not.toHaveBeenCalled()
  })
})

describe('candles in the database', () => {
  const open = async () => {
    const { database } = postgres.connect()
    const store = new Store(':memory:', { database })
    await store.open()
    return { database, store }
  }
  const candle = (at: number, high = 2) => ({
    ...{ at, open: 1, high, low: 0.5, close: 1.5, volumeUsd: 10 },
  })
  const series = { mint: 'CoinA', benchmark: null, minutes: 5, source: 'test' }

  it('hides the newest fifth, and goes on hiding everything after it', async () => {
    const { store } = await open()
    const [old, recent] = [NOW - 60 * DAY, NOW - DAY]
    store.saveCandles({ ...series, bars: [candle(old), candle(recent)], read: null })
    await store.settle()
    // Read again: nothing is doubled, and nothing is replaced.
    store.saveCandles({
      ...{ ...series, bars: [candle(old, 9), candle(recent, 9)] },
      read: { at: NOW, note: 'done' },
    })
    await store.settle()
    expect(await postgres.count('candles')).toBe(1)
    expect(await postgres.count('blind.candles')).toBe(1)
    expect(await postgres.count('candles where high = 2')).toBe(1)
    expect(await postgres.count('candle_series where read_at is not null')).toBe(1)
    // After a block is used, only what came after it stays hidden.
    await postgres.run('update blind.blocks set opened_at = now()')
    const later = Date.now() + HOUR
    store.saveCandles({
      ...{ ...series, bars: [candle(recent + 5 * 60_000), candle(later)], read: null },
    })
    await store.settle()
    expect(await postgres.count('candles')).toBe(2)
    expect(await postgres.count(`blind.candles where at > now()`)).toBe(1)
    expect(store.health.issues).toBe(0)
    await store.close()
  })
  it('refuses a candle that ends outside its own range', async () => {
    const { store } = await open()
    store.saveCandles({ ...series, bars: [candle(NOW - DAY, 1.2)], read: null })
    await store.settle()
    expect(store.health.issues).toBe(1)
    expect(await postgres.count('candle_series')).toBe(0)
    await store.close()
  })
  it('asks for coins that fell, never for a launchpad that is off or a coin always too small', async () => {
    const { database, store } = await open()
    const add = async (mint: string, launchpad: LaunchpadAccess, mcapUsd: number, day: number) => {
      await postgres.run(`
        insert into launchpads (id, name, access) values ('${launchpad}', '${launchpad}', '${launchpad}')
          on conflict do nothing;
        insert into coins (mint, launchpad_id, first_seen_at)
          values ('${mint}', '${launchpad}', '2026-12-0${day}');
        insert into prices (mint, at, source, price_usd, mcap_usd)
          values ('${mint}', '2026-12-10', 'test', 1, ${mcapUsd}), ('${mint}', '2026-12-11', 'test', 1, 5000)`)
    }
    await add('Newer', 'full', 2e6, 5)
    await add('Fell', 'full', 2e6, 3)
    await add('Off', 'off', 2e6, 1)
    await add('Small', 'full', 9e5, 1)
    await add('Read', 'test', 2e6, 1)
    store.saveCandles({ ...series, mint: 'Read', bars: [], read: { at: NOW - 9 * DAY, note: '' } })
    await store.settle()
    const asked = await store.coinsNeedingCandles(NOW - 7 * DAY, 10)
    expect(asked.map(({ mint }) => mint)).toEqual(['Fell', 'Newer', 'Read'])
    expect(asked[2]!.readAt).toBe(NOW - 9 * DAY)
    expect(await store.coinsNeedingCandles(NOW - 10 * DAY, 10)).toHaveLength(2)
    await database.destroy()
  })
})

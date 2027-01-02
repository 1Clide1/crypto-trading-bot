import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CandleLog, PAGE } from '../server/candleLog.ts'
import type { BarSize, PoolRef } from '../server/engine/candles.ts'
import { Store } from '../server/store.ts'
import type { LaunchpadAccess } from '../shared/types.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const NOW = Date.now()
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
}, 60_000)
beforeEach(async () => {
  await postgres.empty()
  await postgres.run('truncate candle_series, blind.blocks cascade')
})
afterAll(() => postgres.stop())

const pool: PoolRef = {
  ...{ pool: 'Pool', mint: 'Coin', dex: null, liquidityUsd: 1, createdAt: null },
  ...{ baseMint: 'Coin', quoteMint: null },
}
const turns = async (log: CandleLog, left: number): Promise<void> => {
  if (!left) return
  await log.work().catch(() => {})
  await turns(log, left - 1)
}

describe('reading candles', () => {
  const MINUTES: Partial<Record<BarSize, number>> = { '5m': 5, '1h': 60, '1d': 1440 }
  /** A coin that was made some days ago, on a source that gives full pages. */
  const setup = async (ageDays: number) => {
    const { database } = postgres.connect()
    const store = new Store(':memory:', { database })
    await store.open()
    await postgres.run(`
      insert into launchpads (id, name, access) values ('pad', 'pad', 'full');
      insert into coins (mint, launchpad_id) values ('Coin', 'pad');
      insert into prices (mint, at, source, price_usd, mcap_usd)
        values ('Coin', now(), 'jupiter', 1, 2000000)`)
    const clock = { now: NOW }
    const asked: string[] = []
    const problem: { next: Error | null } = { next: null }
    const born = NOW - ageDays * DAY
    const page = vi.fn(async (_pool: PoolRef, size: BarSize, before: number) => {
      asked.push(size)
      const { next } = problem
      problem.next = null
      if (next) throw next
      const step = MINUTES[size]! * 60_000
      const last = Math.ceil(Math.min(before, clock.now) / step) - 1
      return Array.from({ length: PAGE }, (_, back) => (last - back) * step)
        .filter((at) => at >= born && at < before)
        .map((at) => [at / 1_000, 1, 2, 0.5, 1.5, 10])
    })
    const nothing = { sizes: {} as never, problems: [{ where: 'test', detail: 'off' }] }
    const start = () =>
      new CandleLog({
        store,
        pool: async () => pool,
        page,
        benchmark: async () => {
          throw new Error(nothing.problems[0]!.detail)
        },
        now: () => clock.now,
      })
    const total = async (minutes: number) =>
      (await postgres.count(
        `candles join candle_series on id = series_id where minutes = ${minutes}`,
      )) +
      (await postgres.count(
        `blind.candles join candle_series on id = series_id where minutes = ${minutes}`,
      ))
    return { store, clock, asked, problem, page, start, total }
  }

  it('reads page by page to the start, and goes on where it was after a restart', async () => {
    const { store, asked, start, total, page } = await setup(10)
    const log = start()
    // Two for the comparisons, one for the pool, then days, hours and the first five minutes.
    await turns(log, 6)
    expect(asked).toEqual(['1d', '1h', '5m'])
    expect(await total(5)).toBe(PAGE - 1)
    log.stop()
    await turns(start(), 6)
    expect(asked).toEqual(['1d', '1h', '5m', '5m', '5m'])
    // Every five minutes of ten days, without the one that is not finished.
    const wanted = Math.floor(NOW / 300_000) - Math.ceil((NOW - 10 * DAY) / 300_000)
    expect(await total(5)).toBe(wanted)
    expect(page).toHaveBeenCalledTimes(5)
    expect(await postgres.count('candle_series where read_at is not null')).toBe(3)
    expect(store.health.issues).toBe(0)
    await store.close()
  })
  it('later reads only what is new, and leaves no hole', async () => {
    const { store, clock, asked, start, total } = await setup(10)
    const log = start()
    await turns(log, 10)
    asked.length = 0
    clock.now += 8 * DAY
    await turns(log, 12)
    // Eight days of five minutes are three pages. The others need one.
    expect(asked.toSorted()).toEqual(['1d', '1h', '5m', '5m', '5m'])
    const wanted = Math.floor(clock.now / 300_000) - Math.ceil((NOW - 10 * DAY) / 300_000)
    expect(await total(5)).toBe(wanted)
    await store.close()
  })
  it('leaves a coin alone for a while after a problem, and does not call it read', async () => {
    const { store, clock, asked, problem, start } = await setup(1)
    const log = start()
    await turns(log, 3)
    problem.next = new Error('HTTP 500 from the source')
    await turns(log, 5)
    expect(asked).toEqual(['1d'])
    expect(await postgres.count('candle_series where read_at is not null')).toBe(0)
    clock.now += 11 * 60_000
    await turns(log, 6)
    expect(asked).toEqual(['1d', '1d', '1h', '5m'])
    await store.close()
  })
  it('knows up to when a history was read, also when that took hours', async () => {
    const { store, clock, start } = await setup(6)
    const log = start()
    await turns(log, 6)
    clock.now += 5 * 60 * 60_000
    await turns(log, 6)
    // The newest candles were asked for at the start. What came after them nobody has looked at.
    expect(await postgres.count(`candle_series where minutes = 5 and read_at is not null`)).toBe(1)
    expect(
      await postgres.count(
        `candle_series where minutes = 5 and read_at > '${new Date(NOW).toISOString()}'`,
      ),
    ).toBe(0)
    await store.close()
  })
  it('goes on with the same coin when the source was only busy', async () => {
    const { store, asked, problem, start } = await setup(1)
    const log = start()
    await turns(log, 3)
    problem.next = new Error('HTTP 429 from the source')
    // No time passes: asking slower is the work of whoever asks the source.
    await turns(log, 6)
    expect(asked).toEqual(['1d', '1d', '1h', '5m'])
    await store.close()
  })
  it('stops when the app does', async () => {
    const { store, page, start } = await setup(1)
    const log = start()
    log.stop()
    await turns(log, 5)
    expect(page).not.toHaveBeenCalled()
    await store.close()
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
  const series = { mint: 'CoinA', benchmark: null, minutes: 5, source: 'geckoterminal' } as const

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
    store.saveCandles({
      ...series,
      mint: 'Read',
      minutes: 60,
      bars: [],
      read: { at: NOW - 9 * DAY, note: '' },
    })
    await store.settle()
    const asked = await store.historiesNeeded(NOW - 7 * DAY)
    // Days before hours before minutes, so every coin soon has some history.
    expect(asked.map(({ mint, minutes }) => `${mint} ${minutes}`)).toEqual([
      ...['Read 1440', 'Fell 1440', 'Newer 1440', 'Fell 60', 'Newer 60'],
      ...['Read 5', 'Fell 5', 'Newer 5', 'Read 60'],
    ])
    expect(asked.at(-1)!.readAt).toBe(NOW - 9 * DAY)
    // The others are read as well, apart, or nobody could tell whether the filter is right.
    const others = await store.historiesNeeded(NOW - 7 * DAY, [], 'filtered')
    expect(new Set(others.map(({ mint }) => mint))).toEqual(
      new Set(['Newer', 'Fell', 'Off', 'Small', 'Read']),
    )
    expect(await store.historiesNeeded(NOW - 10 * DAY)).toHaveLength(8)
    await database.destroy()
  })
})

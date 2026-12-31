import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CandleLog, PAGE } from '../../server/candleLog.ts'
import { BAR_MS, benchmarkHistory } from '../../server/engine/candles.ts'
import type { BarSize, PoolRef } from '../../server/engine/candles.ts'
import { Store } from '../../server/store.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'

const MIN = 60_000
const DAY = 24 * 60 * MIN
const STEP = BAR_MS['5m']
/** One minute before a five-minute candle ends. */
const START = Math.floor(Date.now() / STEP) * STEP + 4 * MIN
const postgres = new MemoryDatabase()
const opened = new Set<Store>()
beforeAll(async () => {
  await postgres.start()
}, 60_000)
beforeEach(() => postgres.empty())
afterEach(async () => {
  for (const store of opened) await store.close()
  opened.clear()
})
afterAll(() => postgres.stop())

const open = async () => {
  const { database } = postgres.connect()
  const store = new Store(':memory:', { database })
  opened.add(store)
  await store.open()
  return store
}
const POOL: PoolRef = {
  ...{ pool: 'Pool', mint: 'Coin', dex: null, liquidityUsd: 1, createdAt: null },
  ...{ baseMint: 'Coin', quoteMint: null },
}
/** A candle that still changes closes at 1, a finished one at 1.5. */
const closeAt = (at: number, size: BarSize, now: number) => (at + BAR_MS[size] <= now ? 1.5 : 1)
const unfinished = async () =>
  (await postgres.count('candles where close = 1')) +
  (await postgres.count('blind.candles where close = 1'))
const saved = async () =>
  (await postgres.count('candles')) + (await postgres.count('blind.candles'))

describe('a candle that is not finished is never saved', () => {
  it.fails(
    'when a history is brought up to date over several turns',
    async () => {
      const store = await open()
      await postgres.run(`
      insert into launchpads (id, name, access) values ('pad', 'Pad', 'full') on conflict do nothing;
      insert into coins (mint, launchpad_id) values ('Coin', 'pad');
      insert into prices (mint, at, source, price_usd, mcap_usd)
        values ('Coin', now(), 'jupiter', 1, 2000000)`)
      const clock = { now: START }
      const born = START - 2 * DAY
      const log = new CandleLog({
        store,
        now: () => clock.now,
        benchmark: () => Promise.reject(new Error('off')),
        pool: async () => POOL,
        page: async (_pool, size, before) => {
          const last = Math.ceil(Math.min(before, clock.now) / BAR_MS[size]) - 1
          return Array.from({ length: PAGE }, (_, back) => (last - back) * BAR_MS[size])
            .filter((at) => at >= born && at < before)
            .map((at) => [at / 1_000, 1, 2, 0.5, closeAt(at, size, clock.now), 10])
        },
      })
      const work = async (turns: number) => {
        const from = clock.now
        for (const turn of Array.from({ length: turns }, (_, index) => index + 1)) {
          await log.work().catch(() => {})
          clock.now = from + turn * MIN
        }
      }
      await work(20)
      expect(await unfinished()).toBe(0)
      expect(await saved()).toBeGreaterThan(500)
      clock.now = START + 8 * DAY
      await work(20)
      expect(await saved()).toBeGreaterThan(2_500)
      expect(await unfinished()).toBe(0)
    },
    60_000,
  )
  it.fails('when reading Bitcoin takes a few minutes', async () => {
    const store = await open()
    const clock = { now: START }
    const { sizes } = await benchmarkHistory('BTC', { sizes: [], now: START })
    const log = new CandleLog({
      store,
      now: () => clock.now,
      pool: async () => null,
      benchmark: async () => {
        const askedAt = clock.now
        clock.now += 2 * MIN
        const bars = [2, 1, 0].map((back) => {
          const at = Math.floor(START / STEP) * STEP - back * STEP
          return { ...{ t: at, o: 1, h: 2, l: 0.5, v: 1 }, c: closeAt(at, '5m', askedAt) }
        })
        return { sizes: { ...sizes, '5m': { ...sizes['5m'], bars } }, problems: [] }
      },
    })
    await log.work()
    await store.settle()
    expect(await saved()).toBeGreaterThanOrEqual(2)
    expect(await unfinished()).toBe(0)
  })
})

describe('the scores of the models', () => {
  const add = (calls: number) =>
    postgres.run(`insert into usage_calls (id, at, provider, tokens, latency_ms, is_ok, model, job)
      select 'call' || number, now() - make_interval(secs => number), 'claude', 1, 1, true,
        'claude-sonnet-9', 'judge' from generate_series(1, ${calls}) number`)
  it.fails(
    'take about as much longer as there are more questions',
    async () => {
      const store = await open()
      const timed = async (calls: number) => {
        await postgres.run('truncate usage_calls')
        await add(calls)
        const startedAt = performance.now()
        await store.modelScores()
        return performance.now() - startedAt
      }
      await timed(500)
      const [few, many] = [await timed(500), await timed(2_000)]
      // Four times the calls: about four times the work, or sixteen when each looks at all others.
      expect(many / few).toBeLessThan(8)
    },
    30_000,
  )
})

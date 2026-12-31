import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Judges } from '../../server/agents/judges.ts'
import type { AskFn } from '../../server/agents/judges.ts'
import { UsageTracker } from '../../server/agents/usage.ts'
import { CandleLog } from '../../server/candleLog.ts'
import { benchmarkHistory } from '../../server/engine/candles.ts'
import { MarketWatch } from '../../server/marketWatch.ts'
import { Store } from '../../server/store.ts'
import { upShareOf } from '../../shared/looks.ts'
import { paysHolders } from '../../shared/market.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import { candidate } from '../engine/helpers.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
}, 60_000)
const opened = new Set<Store>()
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
/** Coins followed from noon, with a price every five minutes until the app is closed. */
const follow = (name: string, coins: number, priceUsd: number, closedAfterMinutes: number) =>
  postgres.run(`
    insert into coins (mint) select '${name}' || number from generate_series(1, ${coins}) number;
    insert into coin_looks (mint, at, reason, price_usd)
      select '${name}' || number, '${new Date(NOON).toISOString()}', 'judges', 100
      from generate_series(1, ${coins}) number;
    insert into prices (mint, at, source, price_usd)
      select '${name}' || number,
        '${new Date(NOON).toISOString()}'::timestamptz + make_interval(mins => minute),
        'jupiter', ${priceUsd}
      from generate_series(1, ${coins}) number, generate_series(5, ${closedAfterMinutes}, 5) minute`)

const VALUE = {
  ...{ p_up_first: 0.7, p_move_already_spent: 0, p_manipulated: 0 },
  ...{ best_strategy: 'none', note: '' },
}
/** Only Claude is on, and has plenty of usage left. */
const onlyClaude = (store: Store, claude: AskFn) => {
  const usage = new UsageTracker(store)
  usage.setConfigured('claude', true)
  usage.reportWindows('claude', [
    { label: 'weekly limit', usedPct: 10, resetsAt: Date.now() + DAY },
  ])
  return {
    usage,
    judges: new Judges(usage, { claude, grok: () => Promise.reject(new Error('off')) }),
  }
}

describe('what became of coins', () => {
  it('gives the same share when the app is open for the whole four hours', async () => {
    const store = await open()
    await follow('Riser', 20, 112, 240)
    await follow('Still', 180, 100, 240)
    const [result] = await store.settleLooks(NOON + 5 * HOUR)
    expect(upShareOf(result)).toBe(10)
  })
  it.fails('does not count only the fast coins when the app closes early', async () => {
    const store = await open()
    await follow('Riser', 20, 112, 60)
    await follow('Still', 180, 100, 60)
    const [result] = await store.settleLooks(NOON + 5 * HOUR)
    expect(upShareOf(result)).toBeNull()
  })
})

describe('comparing models', () => {
  it.fails('never takes the model that trades away', async () => {
    const store = new Store(':memory:')
    const { usage, judges } = onlyClaude(store, () => Promise.reject(new Error('no answer')))
    await judges.steer('What now?', DEFAULT_SETTINGS)
    expect(usage.routing(DEFAULT_SETTINGS).active).toEqual(['claude'])
    await judges.compare(candidate(), DEFAULT_SETTINGS)
    expect(usage.routing(DEFAULT_SETTINGS).active).toEqual(['claude'])
  })
  it.fails('counts a failure for the model that failed', async () => {
    const store = await open()
    const asked = { count: 0 }
    const { judges } = onlyClaude(store, async () => {
      asked.count++
      if (asked.count === 4) throw new Error('no answer within 45s')
      return { value: VALUE, model: 'claude-sonnet-9', tokens: asked.count }
    })
    const settings = { ...DEFAULT_SETTINGS, agentsPerProvider: 1 }
    for (const mint of ['A', 'B', 'C', 'D']) await judges.judge(candidate({ mint }), settings)
    await store.settle()
    const scores = await store.modelScores()
    expect(scores.map(({ model, calls, failed }) => [model, calls, failed])).toEqual([
      ['claude-sonnet-9', 4, 1],
    ])
  })
})

describe('projects that give back', () => {
  it.fails('lose their mark when the source no longer reports it', async () => {
    const store = new Store(':memory:')
    const clock = { now: NOON }
    const coin = candidate({ mint: 'Pays', mcapUsd: 1e7, holderCount: 10_000 })
    const reported = { name: 'P', revenueUsd: 1e6, toHoldersUsd: 1e6 }
    const mints = { now: ['Pays', 'Other'] }
    const watch = new MarketWatch({
      store,
      now: () => clock.now,
      mood: async (at) => ({
        ...{ at, fearGreed: 50, btcSharePct: 50, totalUsd: 1, beatBtcPct: null, watched: [] },
      }),
      earnings: async (checkedAt) => mints.now.map((mint) => ({ ...reported, mint, checkedAt })),
    })
    await watch.work()
    await watch.work()
    expect(paysHolders(watch.fill([coin])[0]!)).toBe(true)
    mints.now = ['Other']
    for (const day of Array.from({ length: 30 }, (_, index) => index + 1)) {
      clock.now = NOON + day * DAY
      await watch.work()
      await watch.work()
    }
    expect(store.earnings().get('Other')?.checkedAt).toBe(clock.now)
    expect(paysHolders(watch.fill([coin])[0]!)).toBe(false)
  })
})

describe('candle history', () => {
  it.fails(
    'still reaches the next coin when 50 others can never be read',
    async () => {
      const store = await open()
      await postgres.run(`
      insert into launchpads (id, name, access) values ('pad', 'Pad', 'full') on conflict do nothing;
      insert into coins (mint, launchpad_id, first_seen_at)
        select 'Coin' || number, 'pad', now() + make_interval(mins => number)
        from generate_series(1, 51) number;
      insert into prices (mint, at, source, price_usd, mcap_usd)
        select mint, now(), 'jupiter', 1, 2000000 from coins`)
      const clock = { now: Date.now() }
      const asked = new Set<string>()
      const { sizes } = await benchmarkHistory('BTC', { sizes: [], now: clock.now })
      const log = new CandleLog({
        store,
        now: () => clock.now,
        benchmark: async () => ({ sizes, problems: [] }),
        coin: async (mint) => {
          asked.add(mint)
          return { sizes, problems: [{ where: 'token pools', detail: 'HTTP 404' }] }
        },
      })
      const start = clock.now
      for (const minute of Array.from({ length: 1_440 }, (_, index) => index + 1)) {
        await log.work()
        clock.now = start + minute * MIN
      }
      expect(asked.size).toBe(51)
    },
    60_000,
  )
})

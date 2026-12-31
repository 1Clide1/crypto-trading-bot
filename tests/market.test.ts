import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { judgeRequest } from '../server/agents/judges.ts'
import { beatBtcPct, readEarnings, readMood } from '../server/engine/market.ts'
import { priorityOf } from '../server/engine/priority.ts'
import { MarketWatch } from '../server/marketWatch.ts'
import { Store } from '../server/store.ts'
import { describeFear, describeSeason, paysHolders } from '../shared/market.ts'
import type { CoinEarnings, MarketMood } from '../shared/market.ts'
import { candidate } from './engine/helpers.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const NOW = Date.now()
const HOUR = 60 * 60_000
const row = (id: string, month: number | null, price = 5, name = id) => ({
  ...{ id, name, current_price: price, price_change_percentage_30d_in_currency: month },
  ...{ price_change_percentage_24h: 1, price_change_percentage_7d_in_currency: 2 },
})
const altcoins = (count: number, month: (index: number) => number) =>
  Array.from({ length: count }, (_, index) => row(`alt${index}`, month(index)))

const mood = (over: Partial<MarketMood> = {}): MarketMood => ({
  ...{ at: NOW, fearGreed: 19, btcSharePct: 55, totalUsd: 2e12, beatBtcPct: 38 },
  watched: [
    { ...{ id: 'bitcoin', symbol: 'BTC', priceUsd: 5e4 }, dayPct: 4, weekPct: 1, monthPct: -3 },
  ],
  ...over,
})
const earnings = (over: Partial<CoinEarnings> = {}): CoinEarnings => ({
  ...{ mint: 'CoinA', name: 'Project', revenueUsd: 3e6, toHoldersUsd: 1e6, checkedAt: NOW },
  ...over,
})

describe('altcoin season', () => {
  it('counts the 50 largest, without dollars and copies of other coins', () => {
    const others = [
      row('dollar', 0, 1.001),
      row('copy', 99, 5e4, 'Wrapped Bitcoin'),
      ...altcoins(60, (index) => (index < 20 ? 10 : index < 50 ? -10 : 99)),
    ]
    // The last ten did best, but they are not among the largest.
    expect(beatBtcPct([row('bitcoin', 5), ...others])).toBe(40)
  })
  it('is unknown without Bitcoin or with too few coins', () => {
    expect(beatBtcPct(altcoins(60, () => 1))).toBeNull()
    expect(beatBtcPct([row('bitcoin', null), ...altcoins(60, () => 1)])).toBeNull()
    expect(beatBtcPct([row('bitcoin', 0), ...altcoins(49, () => 1)])).toBeNull()
  })
  it('has the usual names', () => {
    expect([10, 25, 50, 75].map(describeSeason)).toEqual([
      ...['Bitcoin season', 'Bitcoin season', 'No clear season', 'Altcoin season'],
    ])
    expect([0, 24, 25, 45, 55, 56, 76].map(describeFear)).toEqual([
      ...['Extreme fear', 'Extreme fear', 'Fear', 'Neutral', 'Neutral', 'Greed', 'Extreme greed'],
    ])
  })
})

describe('reading the market', () => {
  it('keeps what it could read when one source is away, and never calls that zero', async () => {
    const read = (url: string) =>
      url.includes('alternative.me')
        ? Promise.reject(new Error('HTTP 500'))
        : Promise.resolve(
            url.includes('/global')
              ? { data: { market_cap_percentage: { btc: 55 }, total_market_cap: { usd: 2e12 } } }
              : [row('bitcoin', 5, 5e4), row('solana', 7, 80)],
          )
    const found = await readMood(NOW, read)
    expect(found).toMatchObject({ fearGreed: null, btcSharePct: 55, totalUsd: 2e12 })
    expect(found.watched.map(({ symbol }) => symbol)).toEqual(['BTC', 'SOL'])
    const strange = await readMood(NOW, async (url) =>
      url.includes('alternative.me') ? { data: [{ value: '' }] } : 'busy',
    )
    expect(strange).toEqual({
      ...{ at: NOW, fearGreed: null, btcSharePct: null, totalUsd: null, beatBtcPct: null },
      watched: [],
    })
  })
  it('finds income by the address of a coin, and adds up the parts of one project', async () => {
    const answers: Record<string, unknown> = {
      protocols: [
        { id: '1', name: 'Swap', address: 'solana:Real', parentProtocol: 'parent#pump' },
        { id: '2', name: 'Real twin', address: null, symbol: 'REAL' },
        { id: '3', name: 'Other chain', address: 'base:Real' },
        { id: '4', name: 'Silent', address: 'solana:Silent' },
        { id: '5', name: 'Keeps it', address: 'solana:Keeps' },
      ],
      dailyRevenue: {
        protocols: [
          { defillamaId: '1', parentProtocol: 'parent#pump', total30d: 10 },
          { defillamaId: '9', parentProtocol: 'parent#pump', total30d: 30 },
          { defillamaId: '2', total30d: 500 },
          { defillamaId: '3', total30d: 500 },
          { defillamaId: '5', total30d: 7 },
        ],
      },
      dailyHoldersRevenue: {
        protocols: [{ defillamaId: '9', parentProtocol: 'parent#pump', total30d: 25 }],
      },
    }
    const read = async (url: string) =>
      answers[Object.keys(answers).find((name) => url.endsWith(name))!]
    expect(await readEarnings(NOW, read)).toEqual([
      { mint: 'Real', name: 'Swap', revenueUsd: 40, toHoldersUsd: 25, checkedAt: NOW },
      { mint: 'Keeps', name: 'Keeps it', revenueUsd: 7, toHoldersUsd: null, checkedAt: NOW },
    ])
    await expect(readEarnings(NOW, async () => ({ error: 'busy' }))).rejects.toThrow()
  })
})

describe('using it', () => {
  it('moves a coin that pays its holders back up the feed, and wants nothing by itself', () => {
    const scored = (coin: ReturnType<typeof candidate>) => ({
      ...{ candidate: coin, score: { total: 60, parts: [] }, signals: [] },
    })
    const large = { mcapUsd: 6e7, holderCount: 20_000 }
    const plain = priorityOf(scored(candidate(large)))
    const pays = { ...large, earnings: earnings() }
    expect(priorityOf(scored(candidate(pays)))).toBe(plain + 5)
    expect(
      priorityOf(scored(candidate({ ...pays, earnings: earnings({ toHoldersUsd: 0 }) }))),
    ).toBe(plain)
    // A small coin counts when it gives back much for its size; a large one that gives $31 does not.
    const small = { mcapUsd: 1_190_000, holderCount: 5_179 }
    const gives = (toHoldersUsd: number) => ({ earnings: earnings({ toHoldersUsd }) })
    expect(paysHolders(candidate({ ...small, ...gives(9_417) }))).toBe(true)
    expect(paysHolders(candidate({ ...large, ...gives(31) }))).toBe(false)
    expect(paysHolders(candidate({ ...pays, holderCount: 4_999 }))).toBe(false)
    expect(paysHolders(candidate({ ...pays, holderCount: null }))).toBe(false)
    expect(paysHolders(candidate({ ...pays, mcapUsd: 999_999 }))).toBe(false)
    const best = { total: 100, parts: [] }
    expect(priorityOf({ ...scored(candidate(pays)), score: best })).toBeLessThanOrEqual(50)
  })
  it('tells the models only what is known and new', () => {
    const asked = (coin: ReturnType<typeof candidate>, state: MarketMood | null) =>
      judgeRequest(coin, { wantedBy: [], record: [], mood: state })
    const full = asked(candidate({ earnings: earnings() }), mood())
    expect(full).toContain('"fear_0_to_greed_100":19')
    expect(full).toContain('"given_back_to_holders_in_30d_usd":1000000')
    const none = asked(candidate(), mood({ at: NOW - 4 * HOUR }))
    expect(none).not.toContain('whole_market')
    expect(none).not.toContain('project_behind_it')
  })
})

describe('following the market', () => {
  const postgres = new MemoryDatabase()
  beforeAll(async () => {
    await postgres.start()
  }, 60_000)
  beforeEach(() => postgres.empty())
  afterAll(() => postgres.stop())

  it('reads the mood twice an hour and the income once a day, and remembers both', async () => {
    const { database } = postgres.connect()
    const store = new Store(':memory:', { database })
    await store.open()
    const clock = { now: NOW }
    const readers = {
      mood: vi.fn(async (now: number) => mood({ at: now })),
      earnings: vi.fn(async (now: number) => [earnings({ checkedAt: now })]),
    }
    const watch = new MarketWatch({ store, ...readers, now: () => clock.now })
    await watch.work()
    await watch.work()
    await watch.work()
    expect([readers.mood, readers.earnings].map((read) => read.mock.calls.length)).toEqual([1, 1])
    clock.now += HOUR
    await watch.work()
    await watch.work()
    expect([readers.mood, readers.earnings].map((read) => read.mock.calls.length)).toEqual([2, 1])
    expect(watch.fill([candidate({ mint: 'CoinA' })])[0]!.earnings).toMatchObject({
      name: 'Project',
    })
    await store.settle()
    expect(store.health.issues).toBe(0)
    const later = new Store(':memory:', { database: postgres.connect().database })
    await later.open()
    expect(later.moods()).toEqual([mood(), mood({ at: NOW + HOUR })])
    expect([...later.earnings().values()]).toEqual([earnings()])
    // After a restart nothing is asked again too soon.
    const again = new MarketWatch({ store: later, ...readers, now: () => clock.now })
    await again.work()
    expect(readers.mood).toHaveBeenCalledTimes(2)
    await store.close()
    await later.close()
  })
  it('does not save an empty answer, and tries again soon', async () => {
    const store = new Store(':memory:')
    const clock = { now: NOW }
    const empty = mood({ fearGreed: null, btcSharePct: null, watched: [] })
    const read = vi.fn(async () => empty)
    const watch = new MarketWatch({
      ...{ store, mood: read, earnings: async () => [], now: () => clock.now },
    })
    await watch.work()
    expect(watch.mood).toBeNull()
    clock.now += 11 * 60_000
    await watch.work()
    expect(read).toHaveBeenCalledTimes(2)
  })
})

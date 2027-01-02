import { afterEach, describe, expect, it, vi } from 'vitest'
import { LiveMarketFeed } from '../server/marketFeed.ts'
import type { Candidate, RankedCoin } from '../shared/types.ts'

const activity = { priceChangePct: 4, buys: 9, sells: 3 }
const coinAt = (priceUsd: number) =>
  ({
    mint: 'M',
    symbol: 'COIN',
    name: 'Coin',
    priceUsd,
    m5: activity,
    h1: activity,
    h24: activity,
  }) as Candidate

afterEach(() => vi.useRealTimers())

const setup = (isNeeded = true) => {
  const coins = vi.fn(async () => [coinAt(1)])
  const prices = vi.fn(async (): Promise<Map<string, number> | null> => new Map([['M', 1]]))
  const onRanked = vi.fn<(ranked: RankedCoin[]) => void>()
  const feed = new LiveMarketFeed({
    coins,
    prices,
    rank: (found) =>
      found.map((coin) => ({
        coin,
        status: 'ready',
        wantedBy: ['scalp'],
        isTest: false,
        fitPct: 100,
        priority: 80,
        why: 'Dip',
      })),
    aboutCostPct: () => 2,
    onRanked,
    isNeeded: () => isNeeded,
    onChange: vi.fn(),
  })
  return { coins, prices, onRanked, feed }
}

describe('LiveMarketFeed', () => {
  it('retains 2,000 fresh rows and expires old list prices even during a refusal', async () => {
    vi.useFakeTimers({ now: 1000000 })
    const { feed, coins, prices } = setup()
    coins.mockResolvedValue(
      Array.from({ length: 2000 }, (_, index) => ({
        ...coinAt(1),
        mint: String(index),
        fetchedAt: 1000000,
        mcapUsd: 2000000,
      })),
    )
    await feed.refresh()
    expect(feed.current.coins).toHaveLength(2000)
    vi.setSystemTime(1120001)
    prices.mockRejectedValue(new Error('offline'))
    await feed.refresh()
    expect(feed.current.coins).toHaveLength(0)
  })
  it('shows ranked coins at live prices, asking at most once per refresh', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const { feed, coins, prices, onRanked } = setup()
    await feed.refresh()
    await feed.refresh()
    expect(coins).toHaveBeenCalledTimes(1)
    expect(feed.current.coins[0]).toMatchObject({ priority: 80, why: 'Dip', tickPct: null })
    prices.mockResolvedValue(new Map([['M', 1.1]]))
    vi.setSystemTime(1_008_000)
    await feed.refresh()
    expect(feed.current.coins[0]!.tickPct).toBeCloseTo(10)
    expect(onRanked.mock.lastCall![0][0]!.coin.priceUsd).toBe(1.1)
  })
  it('keeps the last prices and their age when there is nothing new or the source fails', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const { feed, prices } = setup()
    await feed.refresh()
    prices.mockResolvedValueOnce(null)
    vi.setSystemTime(1_008_000)
    await feed.refresh()
    expect(feed.current).toMatchObject({ error: null, at: 1_000_000 })
    prices.mockRejectedValue(new Error('offline'))
    vi.setSystemTime(1_016_000)
    await feed.refresh()
    expect(feed.current).toMatchObject({ error: 'offline', at: 1_000_000 })
    expect(feed.current.coins).toHaveLength(1)
  })
  it('starts with the prices of the list when the price source refuses the first time', async () => {
    const { feed, prices } = setup()
    prices.mockRejectedValue(new Error('HTTP 429'))
    await feed.refresh()
    expect(feed.current).toMatchObject({ error: null, coins: [{ priceUsd: 1 }] })
  })
  it('says in plain words when the source is busy', async () => {
    const { feed, coins } = setup()
    coins.mockRejectedValue(new Error('HTTP 429 from lite-api.jup.ag'))
    await feed.refresh()
    expect(feed.current.error).toMatch(/busy/)
  })
  it('drops a coin whose newest price puts it under $1M', async () => {
    const { feed, coins, prices } = setup()
    coins.mockResolvedValue([{ ...coinAt(1), mcapUsd: 1_010_000 }])
    prices.mockResolvedValue(new Map([['M', 0.95]]))
    await feed.refresh()
    expect(feed.current).toMatchObject({ error: null, coins: [] })
  })
  it('stays quiet when nobody needs it', async () => {
    const { feed, coins } = setup(false)
    await feed.refresh()
    expect(coins).not.toHaveBeenCalled()
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { LiveMarketFeed } from '../server/marketFeed.ts'
import type { Candidate } from '../shared/types.ts'

const activity = { priceChangePct: 4, buys: 9, sells: 3 }
const coinAt = (priceUsd: number) =>
  ({ mint: 'M', symbol: 'COIN', name: 'Coin', priceUsd, m5: activity, h1: activity }) as Candidate

afterEach(() => vi.useRealTimers())

describe('LiveMarketFeed', () => {
  it('shows price moves, and asks at most once per refresh however many pages connect', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const trending = vi.fn(async () => [coinAt(1)])
    const feed = new LiveMarketFeed({ trending, isNeeded: () => true, onChange: vi.fn() })
    await feed.refresh()
    await feed.refresh()
    expect(trending).toHaveBeenCalledTimes(1)
    expect(feed.current.coins[0]!.tickPct).toBeNull()
    trending.mockResolvedValue([coinAt(1.1)])
    vi.setSystemTime(1_008_000)
    await feed.refresh()
    expect(feed.current.coins[0]!.tickPct).toBeCloseTo(10)
  })
  it('keeps the last prices and says so when the source fails', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const trending = vi.fn(async () => [coinAt(1)])
    const feed = new LiveMarketFeed({ trending, isNeeded: () => true, onChange: vi.fn() })
    await feed.refresh()
    trending.mockRejectedValue(new Error('offline'))
    vi.setSystemTime(1_008_000)
    await feed.refresh()
    expect(feed.current).toMatchObject({ error: 'offline', at: 1_000_000 })
    expect(feed.current.coins).toHaveLength(1)
  })
  it('stays quiet when nobody needs it', async () => {
    const trending = vi.fn(async () => [])
    await new LiveMarketFeed({ trending, isNeeded: () => false, onChange: vi.fn() }).refresh()
    expect(trending).not.toHaveBeenCalled()
  })
})

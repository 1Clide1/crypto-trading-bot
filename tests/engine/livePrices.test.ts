import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetHttpForTests } from '../../server/engine/http.ts'
import { mark } from '../../server/engine/paper.ts'
import { priceGuard } from '../../server/engine/priceGuard.ts'
import { screenPrices } from '../../server/coinFeed.ts'
import { fetchPrices, fetchUniverse, rideAlong, priceTurn } from '../../server/engine/universe.ts'
import type { Position } from '../../shared/types.ts'

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const delayed = [{ baseToken: { address: 'coin' }, priceUsd: '0.9', liquidity: { usd: 5000 } }]

beforeEach(() => {
  resetHttpForTests()
  priceGuard.clear()
})
afterEach(() => vi.unstubAllGlobals())

describe('fetchPrices', () => {
  it('reserves room for both ready coins and the rest in every full price batch', () => {
    const rows = Array.from({ length: 2000 }, (_, index) => String(index))
    const chosen = new Set(rows.slice(1000))
    const clock = { turn: 0, priorityTurn: 0 }
    const batches = Array.from({ length: 42 }, () => priceTurn(rows, chosen, 49, clock))
    expect(new Set(batches.flat()).size).toBe(2000)
    for (const batch of batches) {
      expect(batch).toHaveLength(49)
      expect(chosen.has(batch[0]!)).toBe(true)
      expect(chosen.has(batch.at(-1)!)).toBe(false)
    }
  })
  it('uses the live source, and asks the other one only about a coin it has not seen', async () => {
    const asked = vi.fn(async (url: string) =>
      reply(url.includes('price/v3') ? { coin: { usdPrice: 1 } } : delayed),
    )
    vi.stubGlobal('fetch', asked)
    const [tick] = await fetchPrices(['coin'])
    expect(tick!.priceUsd).toBe(1)
    expect(Date.now() - tick!.at).toBeLessThan(1000)
    expect(asked).toHaveBeenCalledTimes(2)
    await fetchPrices(['coin'])
    expect(asked).toHaveBeenCalledTimes(3)
  })
  it('dates a backup price as old when the live source refuses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (url.includes('price/v3') ? reply({}, 429) : reply(delayed))),
    )
    const [tick] = await fetchPrices(['coin'])
    expect(tick!.priceUsd).toBe(0.9)
    expect(Date.now() - tick!.at).toBeGreaterThanOrEqual(30_000)
  })
  it('is not held up by a market scan that hangs', async () => {
    const hang = new AbortController()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('price/v3')) return reply({ coin: { usdPrice: 1 } })
        return new Promise((_, reject) =>
          hang.signal.addEventListener('abort', () => reject(new Error('stopped'))),
        )
      }),
    )
    const stopScan = new AbortController()
    const scan = fetchUniverse(stopScan.signal)
    const startedAt = Date.now()
    expect(await fetchPrices(['coin'])).toHaveLength(1)
    expect(Date.now() - startedAt).toBeLessThan(1500)
    stopScan.abort()
    hang.abort()
    await scan
  })
})

describe('coins on screen while a trade is open', () => {
  const NOON = Date.UTC(2026, 11, 31, 12)
  const screen = Array.from({ length: 60 }, (_, index) => `shown${index}`)
  beforeEach(() => void vi.useFakeTimers({ now: NOON }))
  afterEach(() => {
    vi.useRealTimers()
    rideAlong([])
  })
  const setup = () => {
    const wrong = new Map<string, number>()
    const asked: string[][] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const ids = new URL(url).searchParams.get('ids')?.split(',')
        if (!ids) return reply([])
        asked.push(ids)
        return reply(Object.fromEntries(ids.map((id) => [id, { usdPrice: wrong.get(id) ?? 1 }])))
      }),
    )
    const tick = async () => {
      vi.setSystemTime(Date.now() + 3_000)
      return fetchPrices(['coin'])
    }
    return { asked, wrong, tick }
  }
  it('keeps the open trade first in one request even with 2,000 waiting', async () => {
    const { asked, tick } = setup()
    await tick()
    await tick()
    const waiting = Array.from({ length: 2000 }, (_, index) => 'row' + String(index))
    await screenPrices(waiting)
    const before = asked.length
    for (const turn of Array.from({ length: 41 }, (_, index) => index)) {
      expect((await tick()).map((item) => item.mint)).toEqual(['coin'])
      expect(asked[before + turn]?.[0]).toBe('coin')
    }
    expect(asked).toHaveLength(before + 41)
    expect(new Set(asked.slice(before).flat()).size).toBe(2001)
  })
  it('get their prices with the question about the trade, which costs nothing extra', async () => {
    const { asked, tick } = setup()
    await tick()
    await tick()
    expect(await screenPrices(screen)).toBeNull()
    const own = asked.length
    // The trade gets only its own price back, whoever rides along.
    expect((await tick()).map(({ mint }) => mint)).toEqual(['coin'])
    await tick()
    expect(asked.length).toBe(own + 2)
    for (const ids of asked) expect(ids.length).toBeLessThanOrEqual(50)
    expect((await screenPrices(screen))!.size).toBe(60)
    expect(asked.length).toBe(own + 2)
  })
  it('are asked for by themselves when nobody watches a trade, and never shown old', async () => {
    const { asked, tick } = setup()
    await tick()
    await tick()
    await screenPrices(screen)
    await tick()
    vi.setSystemTime(Date.now() + 9_000)
    await tick()
    vi.setSystemTime(Date.now() + 20_000)
    const own = asked.length
    const waiting = screenPrices(screen)
    await vi.advanceTimersByTimeAsync(2_000)
    expect((await waiting)!.size).toBe(50)
    expect(asked.length).toBe(own + 1)
  })
  it('a wrong price is not confirmed by looking at it twice', async () => {
    const { wrong, tick } = setup()
    await tick()
    await tick()
    await screenPrices(['shown0'])
    await tick()
    expect((await screenPrices(['shown0']))!.get('shown0')).toBe(1)
    wrong.set('shown0', 0.01)
    await tick()
    for (const waitedMs of [2_000, 2_000, 3_000]) {
      vi.setSystemTime(Date.now() + waitedMs)
      expect((await screenPrices(['shown0']))?.has('shown0') ?? false).toBe(false)
    }
  })
})

describe('mark', () => {
  it('never lets an older price replace a newer one', () => {
    const position = { mint: 'coin', lastPrice: 1, lastPriceAt: 5000, peakPrice: 1 } as Position
    const older = { mint: 'coin', priceUsd: 0.5, liquidityUsd: null, at: 4000 }
    expect(mark(position, older)).toBe(position)
    expect(mark(position, { ...older, at: 6000 }).lastPrice).toBe(0.5)
  })
})

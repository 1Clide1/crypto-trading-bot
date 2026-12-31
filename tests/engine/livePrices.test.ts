import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetHttpForTests } from '../../server/engine/http.ts'
import { mark } from '../../server/engine/paper.ts'
import { priceGuard } from '../../server/engine/priceGuard.ts'
import { fetchPrices, fetchUniverse } from '../../server/engine/universe.ts'
import type { Position } from '../../shared/types.ts'

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const delayed = [{ baseToken: { address: 'coin' }, priceUsd: '0.9', liquidity: { usd: 5000 } }]

beforeEach(() => {
  resetHttpForTests()
  priceGuard.clear()
})
afterEach(() => vi.unstubAllGlobals())

describe('fetchPrices', () => {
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

describe('mark', () => {
  it('never lets an older price replace a newer one', () => {
    const position = { mint: 'coin', lastPrice: 1, lastPriceAt: 5000, peakPrice: 1 } as Position
    const older = { mint: 'coin', priceUsd: 0.5, liquidityUsd: null, at: 4000 }
    expect(mark(position, older)).toBe(position)
    expect(mark(position, { ...older, at: 6000 }).lastPrice).toBe(0.5)
  })
})

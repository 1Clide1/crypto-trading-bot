import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchJson, resetHttpForTests } from '../../server/engine/http.ts'

afterEach(() => {
  resetHttpForTests()
  vi.unstubAllGlobals()
})

describe('http priority', () => {
  it('lets a price call finish before the remaining list calls', async () => {
    const started: string[] = []
    const finished: string[] = []
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input)
      started.push(url)
      await new Promise((resolve) => setTimeout(resolve, 40))
      finished.push(url)
      return new Response(JSON.stringify({ url }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    const lists = [1, 2, 3, 4].map((page) =>
      fetchJson(`https://lite-api.jup.ag/tokens/v2/toptrending/5m?n=${page}`, { minIntervalMs: 0 }),
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    const price = fetchJson('https://lite-api.jup.ag/price/v3?ids=mint', {
      minIntervalMs: 0,
      priority: 'high',
    })

    await price
    const finishedWhenPriceDone = [...finished]
    await Promise.all(lists)

    expect(finishedWhenPriceDone.some((url) => url.includes('/price/v3'))).toBe(true)
    expect(finishedWhenPriceDone.filter((url) => url.includes('/tokens/v2/')).length).toBeLessThan(
      4,
    )
    expect(started[0]).toContain('/tokens/v2/')
  })

  it('lets a price call resolve while a list request is in 429 back-off', async () => {
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/tokens/v2/')) {
        return new Response('nope', { status: 429, headers: { 'retry-after': '30' } })
      }
      return new Response(
        JSON.stringify([
          { baseToken: { address: 'mint' }, priceUsd: '1.25', liquidity: { usd: 90_000 } },
        ]),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      )
    })

    const list = fetchJson('https://lite-api.jup.ag/tokens/v2/toptrending/5m?limit=1', {
      minIntervalMs: 0,
    })
    const started = Date.now()
    const price = fetchJson('https://api.dexscreener.com/tokens/v1/solana/mint', {
      minIntervalMs: 0,
    })
    await price
    expect(Date.now() - started).toBeLessThan(500)
    await expect(list).rejects.toThrow(/429/)
  })
})

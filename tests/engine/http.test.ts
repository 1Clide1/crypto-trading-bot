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

  describe('with a source the whole app shares', () => {
    const SOURCE = 'https://api.geckoterminal.com/api/v2'
    const setup = (statusOf: (count: number) => number) => {
      vi.useFakeTimers()
      const asked: { path: string; at: number }[] = []
      const start = Date.now()
      vi.stubGlobal('fetch', async (url: string) => {
        asked.push({ path: url.slice(SOURCE.length + 1), at: (Date.now() - start) / 1_000 })
        const status = statusOf(asked.length)
        return new Response('{}', { status, headers: { 'retry-after': '0' } })
      })
      const ask = (path: string, priority: 'high' | 'normal' | 'low') =>
        void fetchJson(`${SOURCE}/${path}`, { priority }).catch(() => {})
      return { asked, ask }
    }
    afterEach(() => void vi.useRealTimers())
    it('spreads questions out, lets quiet work wait, and never holds up a person', async () => {
      const { asked, ask } = setup(() => 200)
      ask('first', 'normal')
      ask('history', 'low')
      ask('check', 'normal')
      await vi.advanceTimersByTimeAsync(1_000)
      ask('chart', 'high')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(asked.map(({ path }) => path)).toEqual(['first', 'chart', 'check', 'history'])
      expect(asked[3]!.at - asked[2]!.at).toBeGreaterThanOrEqual(7)
    })
    it('gives quiet work every second turn when others never stop asking', async () => {
      const { asked, ask } = setup(() => 200)
      for (const index of Array(9).keys()) ask(`check${index}`, 'normal')
      ask('history1', 'low')
      ask('history2', 'low')
      await vi.advanceTimersByTimeAsync(60_000)
      const places = asked.flatMap(({ path }, index) => (path.startsWith('history') ? index : []))
      // The very first question left before any quiet work was waiting.
      expect(places).toEqual([2, 4])
    })
    it('does not slow the others down when an urgent question is refused', async () => {
      const { asked, ask } = setup((count) => (count <= 3 ? 429 : 200))
      for (const path of ['one', 'two', 'three']) ask(path, 'high')
      ask('check', 'normal')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(asked.map(({ path }) => path)).toContain('check')
    })
    it('waits longer after every refusal, and for a while a little longer after an answer', async () => {
      const { asked, ask } = setup((count) => (count <= 4 ? 429 : 200))
      for (const path of ['1', '2', '3', '4', '5', '6']) ask(path, 'normal')
      await vi.advanceTimersByTimeAsync(140_000)
      const waits = asked.slice(1).map(({ at }, index) => Math.round(at - asked[index]!.at))
      expect(waits).toEqual([7, 14, 28, 56, 28])
    })
  })
})

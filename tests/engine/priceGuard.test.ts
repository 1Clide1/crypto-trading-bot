import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetHttpForTests } from '../../server/engine/http.ts'
import { PriceGuard, priceGuard } from '../../server/engine/priceGuard.ts'
import { fetchPrices } from '../../server/engine/universe.ts'

const at = (priceUsd: number, mint = 'coin') => ({ mint, priceUsd, liquidityUsd: null, at: 0 })

describe('PriceGuard', () => {
  it('lets normal moves through, up and down', () => {
    const guard = new PriceGuard()
    const prices = [1, 1.4, 0.8, 0.5, 0.9]
    expect(prices.map((price, index) => guard.accept(at(price), index * 3000))).toEqual(
      prices.map(() => true),
    )
  })
  it('drops one absurd reading and keeps comparing with the real price', () => {
    const guard = new PriceGuard()
    guard.accept(at(0.0036), 0)
    expect(guard.accept(at(16.4), 3000)).toBe(false)
    expect(guard.accept(at(0.0035), 6000)).toBe(true)
    expect(guard.accept(at(16.4), 9000)).toBe(false)
  })
  it('believes a crash at once when a second source agrees', () => {
    const guard = new PriceGuard()
    guard.accept(at(1), 0)
    expect(guard.accept(at(0.1), 3000, at(1))).toBe(false)
    expect(guard.accept(at(0.1), 6000, at(0.11))).toBe(true)
  })
  it('believes a new level that holds, but not one that keeps jumping', () => {
    const held = new PriceGuard()
    held.accept(at(1), 0)
    const readings = [3, 6, 9, 12, 15].map((second) => held.accept(at(0.1), second * 1000))
    expect(readings).toEqual([false, false, false, true, true])
    const jumping = new PriceGuard()
    jumping.accept(at(1), 0)
    expect([10, 90, 7, 400].map((price, step) => jumping.accept(at(price), step * 5000))).toEqual([
      false,
      false,
      false,
      false,
    ])
  })
  it('has nothing to compare with after a long silence', () => {
    const guard = new PriceGuard()
    guard.accept(at(1), 0)
    expect(guard.accept(at(5), 11 * 60_000)).toBe(true)
  })
})

describe('fetchPrices with the guard', () => {
  beforeEach(() => {
    resetHttpForTests()
    priceGuard.clear()
  })
  afterEach(() => vi.unstubAllGlobals())
  const source = (live: number, second: number) =>
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json(
        url.includes('price/v3')
          ? { coin: { usdPrice: live } }
          : [{ baseToken: { address: 'coin' }, priceUsd: String(second), liquidity: { usd: 1 } }],
      ),
    )
  it('leaves out a price the second source does not confirm', async () => {
    source(1, 1)
    await fetchPrices(['coin'])
    source(4000, 1)
    expect(await fetchPrices(['coin'])).toEqual([])
    source(0.2, 0.21)
    expect((await fetchPrices(['coin']))[0]!.priceUsd).toBe(0.2)
  })
})

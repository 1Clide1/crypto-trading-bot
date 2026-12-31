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
  it('believes a fall at the second low reading, even when each is lower than the last', () => {
    const guard = new PriceGuard()
    guard.accept(at(1), 0)
    const drained = [0.28, 0.19, 0.13, 0.09]
    expect(drained.map((price, index) => guard.accept(at(price), (index + 1) * 3000))).toEqual([
      false,
      true,
      true,
      true,
    ])
  })
  it('counts two callers at the same moment as one reading', () => {
    const guard = new PriceGuard()
    guard.accept(at(1), 0)
    expect(guard.accept(at(0.1), 3000)).toBe(false)
    expect(guard.accept(at(0.1), 3100)).toBe(false)
    expect(guard.accept(at(0.1), 6000)).toBe(true)
  })
  it('compares the first reading after a restart with the price from before it', () => {
    const guard = new PriceGuard()
    guard.remember('coin', 1)
    expect(guard.accept(at(0.3), 0, at(1))).toBe(false)
    expect(guard.accept(at(0.3), 3000, at(1))).toBe(true)
  })
  it('believes a fall at once when a second source agrees', () => {
    const guard = new PriceGuard()
    guard.accept(at(1), 0)
    expect(guard.accept(at(0.1), 3000, at(0.11))).toBe(true)
  })
  it('never believes a rise the second source denies, however long it lasts', () => {
    const guard = new PriceGuard()
    guard.accept(at(1), 0)
    const minutes = Array.from({ length: 100 }, (_, index) => index * 3000)
    expect(minutes.some((now) => guard.accept(at(4500), now, at(1)))).toBe(false)
    expect(guard.accept(at(4500), 400_000, at(4400))).toBe(true)
  })
  it('believes a rise nobody can check only after a minute at the same level', () => {
    const guard = new PriceGuard()
    guard.accept(at(1), 0)
    const readings = [3, 18, 33, 48, 63, 78].map((second) => guard.accept(at(3), second * 1000))
    expect(readings).toEqual([false, false, false, false, true, true])
    const jumping = new PriceGuard()
    jumping.accept(at(1), 0)
    const wild = Array.from({ length: 40 }, (_, step) => (step % 2 ? 90 : 7))
    expect(wild.some((price, step) => jumping.accept(at(price), step * 5000))).toBe(false)
  })
  it('asks about a coin it has never seen, and still compares after a long silence', () => {
    const guard = new PriceGuard()
    expect(guard.isPlausible(at(4500))).toBe(false)
    expect(guard.accept(at(4500), 0, at(1))).toBe(false)
    expect(guard.accept(at(1), 1000, at(1.1))).toBe(true)
    expect(guard.accept(at(4500), 60 * 60_000)).toBe(false)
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

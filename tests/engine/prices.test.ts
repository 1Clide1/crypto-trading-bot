import { describe, expect, it } from 'vitest'
import { mapDexScreenerTicks, mapPriceResponse } from '../../server/engine/map.ts'

describe('price ticks', () => {
  it('picks the deepest base-token pair and rejects a missing price', () => {
    const ticks = mapDexScreenerTicks(
      [
        {
          baseToken: { address: 'mintA' },
          priceUsd: '1.10',
          liquidity: { usd: 10_000 },
        },
        {
          baseToken: { address: 'mintA' },
          priceUsd: '1.20',
          liquidity: { usd: 80_000 },
        },
        {
          baseToken: { address: 'other' },
          quoteToken: { address: 'mintA' },
          priceUsd: '9.00',
          liquidity: { usd: 999_000 },
        },
        {
          baseToken: { address: 'mintB' },
          priceUsd: '0',
          liquidity: { usd: 50_000 },
        },
      ],
      ['mintA', 'mintB'],
      5,
    )
    expect(ticks).toEqual([{ mint: 'mintA', priceUsd: 1.2, liquidityUsd: 80_000, at: 5 }])
  })

  it('rejects Jupiter prices that are not positive and finite', () => {
    const ticks = mapPriceResponse(
      {
        good: { usdPrice: 2, liquidity: 10 },
        zero: { usdPrice: 0, liquidity: 10 },
        bad: { usdPrice: Number.NaN, liquidity: 10 },
      },
      9,
    )
    expect(ticks).toEqual([{ mint: 'good', priceUsd: 2, liquidityUsd: 10, at: 9 }])
  })
})

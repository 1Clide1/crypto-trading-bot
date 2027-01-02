import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { rankedCoins, stripReader } from '../server/engine/exchanges.ts'
import { holds } from './properties/check.ts'

const coin = (id: string) => ({ id, symbol: id, name: id, current_price: 40 })
const bitcoin = { ...coin('bitcoin'), symbol: 'btc', current_price: 103 }

it('keeps watched coins first, skips copies, stablecoins and duplicates, and preserves market order', async () => {
  await holds(fc.integer({ min: 101, max: 220 }), (count) => {
    const rows = Array.from({ length: count }, (_, index) => coin(`alt${index}`))
    const ranked = rankedCoins(
      [
        coin('usdt'),
        coin('Wrapped Bitcoin'),
        coin('Some Money Fund'),
        coin('reserve'),
        ...rows,
        bitcoin,
        bitcoin,
      ],
      new Set(['reserve']),
    )
    expect(ranked.map((item) => item.id)).toEqual([
      'bitcoin',
      ...rows.slice(0, 100).map((item) => item.id),
    ])
  })
})
it('checks all 16 combinations of fresh USD sources against the middle of sorted quotes', async () => {
  for (const mask of Array.from({ length: 16 }, (_, index) => index)) {
    const read = stripReader(async (url) => {
      if (url.includes('coinbase'))
        return mask & 1 ? { data: { currency: 'USD', rates: { BTC: '0.01' } } } : null
      if (url.includes('kraken')) return mask & 2 ? { result: { XXBTZUSD: { c: ['102'] } } } : null
      if (url.includes('gemini')) return mask & 4 ? [{ pair: 'BTCUSD', price: '101' }] : null
      if (url.includes('binance'))
        return [
          { symbol: 'BTCUSD', lastPrice: '108', closeTime: mask & 8 ? 200000 : 1 },
          { symbol: 'BTCUSDT', lastPrice: '1', closeTime: 200000 },
        ]
      return url.includes('category') ? [coin('stable')] : [bitcoin]
    })
    const values = [100, 102, 101, 108]
      .filter((_, index) => mask & (1 << index))
      .sort((left, right) => left - right)
    const lower = values[Math.floor((values.length - 1) / 2)] ?? 103
    const upper = values[Math.floor(values.length / 2)] ?? 103
    const result = await read(200000)
    expect(result.coins[0]).toMatchObject({
      priceUsd: (lower + upper) / 2,
      unsure: values.some((price) => price > 102) && values.length > 1,
    })
    expect(result.coins[0]?.offers).toHaveLength(values.length)
  }
})
it('keeps a refusal visible without retrying it', async () => {
  const attempts: string[] = []
  const read = stripReader(async (url) => {
    if (url.includes('gemini')) {
      attempts.push(url)
      throw new Error('HTTP 403')
    }
    return url.includes('category') ? [coin('stable')] : [bitcoin]
  })
  await read(100000)
  expect((await read(160000)).unavailable).toContain('Gemini')
  expect(attempts).toHaveLength(1)
})
it('never shows the price of another coin that has the same letters', async () => {
  const counts = { taken: 0, refused: 0 }
  await holds(fc.double({ min: -3, max: 3, noNaN: true }), async (power) => {
    const quoted = 103 * 10 ** power
    const read = stripReader(async (url) => {
      if (url.includes('gemini')) return [{ pair: 'BTCUSD', price: String(quoted) }]
      if (url.includes('category')) return [coin('stable')]
      return url.includes('coingecko') ? [bitcoin] : null
    })
    const shown = (await read(200000)).coins[0]!
    const isOther = Math.abs(Math.log(shown.priceUsd / 103)) > Math.log(1.5) + 1e-9
    expect(isOther).toBe(false)
    if (shown.offers.length) counts.taken++
    else counts.refused++
  })
  expect(Math.min(counts.taken, counts.refused)).toBeGreaterThan(10)
})

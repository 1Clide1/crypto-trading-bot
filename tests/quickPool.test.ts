import { expect, it } from 'vitest'
import { poolFromPairs, quickPoolOf } from '../server/engine/candles.ts'

const pair = (pairAddress: string, base: string, quote: string, usd?: number) => ({
  ...{ pairAddress, dexId: 'dex', baseToken: { address: base }, quoteToken: { address: quote } },
  ...(usd === undefined ? {} : { liquidity: { usd } }),
})
it('takes the deepest pool of this coin, and never one of another coin', () => {
  const answer = [
    ...[
      pair('none', 'Coin', 'Sol'),
      pair('deep', 'Sol', 'Coin', 900),
      pair('thin', 'Coin', 'Sol', 5),
    ],
    ...[pair('other', 'Else', 'Sol', 5_000), { pairAddress: 7 }, null],
  ]
  expect(poolFromPairs(answer, 'Coin')).toMatchObject({ pool: 'deep', quoteMint: 'Coin' })
  for (const nothing of [[], {}, null, [pair('other', 'Else', 'Sol', 5)]])
    expect(poolFromPairs(nothing, 'Coin')).toBeNull()
})
it('asks the slow source for a pool only when the quick one has none', async () => {
  const asked: string[] = []
  const read = (answers: Record<string, unknown>) => async (url: string) => {
    const { host } = new URL(url)
    asked.push(host)
    if (!(host in answers)) throw new Error('HTTP 503')
    return answers[host]
  }
  const quick = { 'api.dexscreener.com': [pair('one', 'Coin', 'Sol', 5)] }
  expect((await quickPoolOf('Coin', read(quick)))?.pool).toBe('one')
  expect(asked).toEqual(['api.dexscreener.com'])
  expect(await quickPoolOf('Coin', read({ 'api.geckoterminal.com': { data: [] } }))).toBeNull()
  expect(asked.slice(1)).toEqual(['api.dexscreener.com', 'api.geckoterminal.com'])
})

import { afterAll, beforeAll, expect, it } from 'vitest'
import * as fc from 'fast-check'
import { holds } from './check.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'
import { deskHistory } from '../../server/db/deskHistory.ts'
import { poolResults, holdings, splitLaunchpads } from '../../web/src/results.ts'

it('each pool adds only its own gain, including a refill between samples', async () => {
  await holds(
    fc.array(fc.integer({ min: 1, max: 300 }), { minLength: 2, maxLength: 10 }),
    (values) => {
      const pools = values.map((valueUsd, index) => ({
        number: index + 7,
        startUsd: 100,
        valueUsd,
        startedAt: index * 10000,
      }))
      const points = pools.map(({ number, valueUsd, startedAt }) => ({
        at: startedAt + 5000,
        pool: number,
        equityUsd: valueUsd,
      }))
      const results = poolResults(pools, points, [])
      for (const [index, point] of points.entries()) {
        const expected = values.slice(0, index + 1).reduce((sum, value) => sum + value - 100, 0)
        expect(results.find((row) => row.at === point.at)?.value).toBe(expected)
        expect(results.find((row) => row.at === point.at - 5000)?.value).toBe(
          expected - point.equityUsd + 100,
        )
      }
    },
  )
})
it('includes switch values even before the first regular sample', () => {
  expect(
    poolResults(
      [{ number: 3, startUsd: 100, valueUsd: 94, startedAt: 1 }],
      [],
      [{ pool: 3, at: 4, poolUsd: 94 }],
    ),
  ).toEqual([
    { at: 1, value: 0 },
    { at: 4, value: -6 },
  ])
})
it('starts both holdings on a shared observation and leaves missing prices unknown', () => {
  const prices = [
    { at: 1, btc: 15, sol: null },
    { at: 2, btc: 10, sol: 20 },
    { at: 3, btc: null, sol: 10 },
    { at: 4, btc: 12, sol: 30 },
  ]
  expect(holdings(prices, 100)).toEqual([
    { at: 2, btc: 0, sol: 0 },
    { at: 3, btc: null, sol: -50 },
    { at: 4, btc: 20, sol: 50 },
  ])
  expect(holdings(prices.slice(0, 1), 100)).toEqual([])
})
it('keeps test pads apart, preserving launch order and unclassified results', () => {
  const groups = ['Later', 'Test', 'Other', 'Earlier'].map((label) => ({
    label,
    measured: 2,
    wonPct: null,
    avgPct: null,
    following: 1,
  }))
  const pads = splitLaunchpads(groups, [
    { name: 'Earlier', access: 'full' },
    { name: 'Test', access: 'test' },
    { name: 'Later', access: 'full' },
  ])
  expect(pads.full.map((row) => row.label)).toEqual(['Earlier', 'Later'])
  expect(pads.test).toEqual([groups[1]])
  expect(pads.other).toEqual([groups[2]])
})
const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
}, 60000)
afterAll(() => postgres.stop())
it('reads only the requested market history and reports gaps and rejected counts without payloads', async () => {
  await postgres.run(`insert into market_moods(at,watched) values ('2026-01-01','[]'),('2026-01-02','[{"id":"bitcoin","priceUsd":20}]'),('2026-01-03','[]');
 insert into data_issues(id,at,source,reason,record) values ('bad','2026-01-02','prices','invalid','{"private":true}')`)
  const history = await deskHistory(postgres.connect().database, Date.parse('2026-01-02'))
  expect(history.prices).toEqual([
    { at: Date.parse('2026-01-02'), btc: 20, sol: null },
    { at: Date.parse('2026-01-03'), btc: null, sol: null },
  ])
  expect(history.sources.find((row) => row.name === 'Decisions')?.last).toBeNull()
  expect(history.refused).toEqual([{ source: 'prices', count: 1, last: Date.parse('2026-01-02') }])
  expect(history.gaps).toEqual([{ from: Date.parse('2026-01-02'), to: Date.parse('2026-01-03') }])
})

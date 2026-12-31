import { afterAll, beforeAll, expect, it } from 'vitest'
import { periodResults } from '../server/db/periods.ts'
import { daysCovered } from '../shared/periods.ts'
import type { PeriodUnit } from '../shared/periods.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
  await postgres.run(`
    insert into launchpads (id, name, access) values ('pad', 'Pad', 'full');
    insert into coins (mint, launchpad_id) values ('Coin', 'pad');
    insert into strategies (id, name, style) values ('scalp', 'Scalp', 'day');
    insert into strategy_versions (id, strategy_id, version, settings, created_by)
      values ('scalp@1', 'scalp', 1, '{}', 'test')`)
  const follow = (id: string, checkedAt: string, resultPct: number | null) =>
    postgres.run(`insert into background_trades
      (id, strategy_version_id, mint, at, price_usd, status, result_pct, up_first, checked_at)
      values ('${id}', 'scalp@1', 'Coin', '${checkedAt}', 1, 'done', ${resultPct}, 'yes', '${checkedAt}')`)
  await follow('a', '2025-12-31 22:30+00', 10)
  await follow('b', '2025-12-31 23:30+00', -4)
  await follow('c', '2026-01-01 00:10+00', -2)
  await follow('d', '2026-02-05 12:00+00', 6)
  await follow('unknown', '2026-02-05 12:00+00', null)
}, 60_000)
afterAll(() => postgres.stop())

const per = async (unit: PeriodUnit, zone: string) => {
  const results = await periodResults(postgres.connect().database, zone)
  return results
    .filter((result) => result.unit === unit)
    .map(({ startsAt, trades, won, averagePct }) => [
      new Date(startsAt).toISOString().slice(0, 13),
      ...[trades, won, averagePct],
    ])
}

it('puts a trade in the hour, day, month and year it ended in', async () => {
  expect(await per('hour', 'UTC')).toEqual([
    ['2026-02-05T12', 1, 1, 6],
    ['2026-01-01T00', 1, 0, -2],
    ['2025-12-31T23', 1, 0, -4],
    ['2025-12-31T22', 1, 1, 10],
  ])
  expect(await per('month', 'UTC')).toEqual([
    ['2026-02-01T00', 1, 1, 6],
    ['2026-01-01T00', 1, 0, -2],
    ['2025-12-01T00', 2, 1, 3],
  ])
  expect(await per('year', 'UTC')).toEqual([
    ['2026-01-01T00', 2, 1, 2],
    ['2025-01-01T00', 2, 1, 3],
  ])
})
it('starts a day at midnight of the user, not somewhere else', async () => {
  // Half past eleven in London is already the next year in Amsterdam.
  expect(await per('year', 'Europe/Amsterdam')).toEqual([
    ['2025-12-31T23', 3, 1, 0],
    ['2024-12-31T23', 1, 1, 10],
  ])
})
it('says how many days all time really is, and leaves out what is unknown', async () => {
  const results = await periodResults(postgres.connect().database, 'UTC')
  const all = results.filter(({ unit }) => unit === 'all')
  expect(all).toMatchObject([
    { source: 'followed', trades: 4, won: 2, averagePct: 2.5, netUsd: null },
  ])
  expect(daysCovered(all[0]!)).toBe(36)
})

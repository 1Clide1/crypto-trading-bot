import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import {
  MOST_VERSIONS,
  finishBlindTurn,
  fixedSince,
  moveOnWhenReady,
  saveResult,
  takeBlindTurn,
  testResults,
} from '../server/db/labResults.ts'
import type { LabVersion } from '../server/db/labResults.ts'
import type { Judgement } from '../server/engine/lab.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const NOW = Date.UTC(2026, 11, 31)
const DAY = 24 * 60 * 60_000
const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
}, 60_000)
beforeEach(async () => {
  await postgres.empty()
  await postgres.run(`
    truncate blind.blocks, backtests, candle_series, projections cascade;
    insert into blind.blocks (id, from_at, to_at) values ('first', '2026-12-01', '2026-12-31')`)
})
afterAll(() => postgres.stop())

const version = (id = 'one'): LabVersion => ({
  ...{ strategyId: 'lab-trend', name: 'Trend', style: 'swing', versionId: `trend@${id}` },
})
const result = (over: Partial<Judgement> = {}): Judgement => ({
  ...{ trades: 60, coins: 20, days: 9, averagePct: 4, wonPct: 55, surelyAbovePct: 1, chancePct: 0 },
  ...{ insteadPct: {}, hasPassed: true, isKnown: true, why: '', months: [] },
  ...over,
})
const EXPECTED = { lowPct: 1, middlePct: 4, highPct: 7, trades: 60 }
const setup = async (passes: [boolean, boolean] = [true, true], id = 'one') => {
  const { database } = postgres.connect()
  const own = version(id)
  await saveResult(database, own, 'backtest-1', result({ hasPassed: passes[0] }), NOW)
  await saveResult(database, own, 'backtest-2', result({ hasPassed: passes[1] }), NOW)
  return { database, own, take: () => takeBlindTurn(database, own.versionId, EXPECTED, NOW) }
}

it('is only for a version that passed both backtests, the latest time they ran', async () => {
  const refused = { refused: 'It has to pass both backtests first.' }
  expect(await (await setup([true, false])).take()).toEqual(refused)
  expect(await (await setup([false, true], 'two')).take()).toEqual(refused)
  const { database, own, take } = await setup([true, true], 'three')
  await saveResult(database, own, 'backtest-1', result({ hasPassed: false }), NOW + 1)
  await expect(take()).resolves.toEqual(refused)
  expect(await postgres.count('blind.blocks where versions_tested > 0')).toBe(0)
})
it('gives one try, which is used up before anyone looks', async () => {
  const { take } = await setup()
  await expect(take()).resolves.toEqual({ from: Date.UTC(2026, 11, 1), to: NOW, lowPct: 1 })
  expect(await postgres.count('projections where low = 1 and actual is null')).toBe(1)
  // The app may have crashed here. There is still no second try.
  await expect(take()).resolves.toEqual({ refused: 'It had its only try at the blind test.' })
})
it('fails when it does worse than was written down, also when it made money', async () => {
  const { database, own, take } = await setup()
  const turn = await take()
  if ('refused' in turn) throw new Error(turn.refused)
  expect(await finishBlindTurn(database, own, turn, result({ averagePct: 0.9 }), NOW)).toBe(false)
  expect(await postgres.count(`backtests where stage = 'blind' and not has_passed`)).toBe(1)
  expect(await postgres.count('backtests where average_pct = 0.9')).toBe(1)
  const other = await setup([true, true], 'two')
  const second = await other.take()
  if ('refused' in second) throw new Error(second.refused)
  expect(await finishBlindTurn(database, other.own, second, result(), NOW)).toBe(true)
  const unknown = result({ averagePct: null, hasPassed: true })
  expect(await finishBlindTurn(database, other.own, second, unknown, NOW)).toBe(false)
})
it('hides newer prices once enough versions saw the old ones', async () => {
  await postgres.run(`
    insert into coins (mint) values ('Coin');
    insert into candle_series (mint, minutes, source) values ('Coin', 60, 'geckoterminal');
    insert into blind.candles (series_id, at, open, high, low, close)
      select id, moment, 1, 1, 1, 1 from candle_series,
        (values ('2026-12-05'::timestamptz), ('2027-01-05')) as moments (moment)`)
  const later = NOW + 30 * DAY
  const names = Array.from({ length: MOST_VERSIONS }, (_, index) => `v${index}`)
  for (const name of names) {
    const { database, take } = await setup([true, true], name)
    expect(await moveOnWhenReady(database, later - DAY)).toBe(false)
    await expect(take()).resolves.toMatchObject({ lowPct: 1 })
  }
  const { database, take } = await setup([true, true], 'late')
  await expect(take()).resolves.toEqual({
    refused: `${MOST_VERSIONS} versions have used these hidden prices.`,
  })
  // Not before the new prices cover as much time as the old ones.
  expect(await moveOnWhenReady(database, later - DAY)).toBe(false)
  expect(await moveOnWhenReady(database, later)).toBe(true)
  expect(await postgres.count(`candles where at = '2026-12-05'`)).toBe(1)
  expect(await postgres.count(`blind.candles where at = '2027-01-05'`)).toBe(1)
  expect(await postgres.count('blind.candles')).toBe(1)
  await expect(take()).resolves.toEqual({ from: NOW, to: later, lowPct: 1 })
})
it('moves on without five tries, or the loop would never see newer prices again', async () => {
  const { database, take } = await setup([true, true], 'only')
  const end = NOW + 30 * DAY
  expect(await moveOnWhenReady(database, end - DAY)).toBe(false)
  expect(await moveOnWhenReady(database, end)).toBe(true)
  expect(await take()).toMatchObject({ from: NOW, to: end })
})
it('shows the latest test of the newest version, and knows when prices became new to it', async () => {
  const { database } = await setup([true, false], 'old')
  await postgres.run(`update strategy_versions set created_at = '2026-01-01'`)
  const newest = version('new')
  await saveResult(database, newest, 'backtest-1', result({ hasPassed: false, why: 'No' }), NOW)
  await saveResult(database, newest, 'backtest-1', result({ averagePct: 9 }), NOW + 1)
  const few = result({ trades: 2, hasPassed: false, isKnown: false })
  await saveResult(database, newest, 'future', few, NOW)
  const shown = await testResults(database)
  expect(shown.map(({ stage, hasPassed, averagePct }) => [stage, hasPassed, averagePct])).toEqual([
    ['backtest-1', true, 9],
    // Too few trades is neither passed nor failed.
    ['future', null, 4],
  ])
  // The change was undone, so the older version is in use again.
  await saveResult(database, version('old'), 'backtest-1', result({ averagePct: 7 }), NOW + 2)
  const undone = await testResults(database)
  expect(undone.find(({ stage }) => stage === 'backtest-1')!.averagePct).toBe(7)
  expect(await fixedSince(database, 'trend@old')).toBe(Date.UTC(2026, 0, 1))
  expect(await fixedSince(database, 'trend@new')).toBeGreaterThan(Date.UTC(2026, 0, 1))
  expect(await fixedSince(database, 'trend@none')).toBeNull()
})

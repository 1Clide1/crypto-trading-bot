import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { saveResult, testResults } from '../../server/db/labResults.ts'
import type { LabVersion } from '../../server/db/labResults.ts'
import type { Judgement, LabStrategy } from '../../server/engine/lab.ts'
import { sampleCoins, versionOf } from '../../server/lab.ts'
import { MemoryDatabase } from '../memoryDatabase.ts'

const NOW = Date.UTC(2026, 11, 31)
const DAY = 24 * 60 * 60_000
const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
}, 60_000)
beforeEach(() => postgres.empty())
afterAll(() => postgres.stop())

const result = (averagePct: number): Judgement => ({
  ...{ trades: 60, coins: 20, days: 9, averagePct, wonPct: 55, surelyAbovePct: 1, chancePct: 0 },
  ...{ insteadPct: {}, hasPassed: averagePct > 0, isKnown: true, why: '', months: [] },
})
const version = (id: string): LabVersion => ({
  ...{ strategyId: 'lab-trend', name: 'Trend', style: 'swing', versionId: `lab-trend@${id}` },
})

it('shows the rules that are used now, also after a change was undone', async () => {
  const { database } = postgres.connect()
  await saveResult(database, version('first'), 'future', result(-2), NOW)
  await saveResult(database, version('changed'), 'future', result(9), NOW + DAY)
  // The change is undone, so the first rules are tested again from now on.
  await saveResult(database, version('first'), 'future', result(-3), NOW + 2 * DAY)
  expect((await testResults(database)).map(({ averagePct }) => averagePct)).toEqual([-3])
})

it('gives a rule about collapses its own version', () => {
  const rule = (lowest: number): LabStrategy => ({
    ...{ name: 'Fall', exit: { stopPct: 8, takeProfits: [], trail: null, maxHoldMinutes: 60 } },
    wants: (bars, index) => {
      const change = bars[index]!.c / bars[index]!.o - 1
      return change <= -0.05 && change > lowest
    },
  })
  // Rebound refuses a fall of 25% in five minutes. Without that rule it is another strategy.
  expect(versionOf('fall', rule(-0.25))).not.toBe(versionOf('fall', rule(-1)))
})

it('knows made-up coins that reach what the rules are about', () => {
  const moves = sampleCoins(5).flatMap(({ bars }) => bars.map((bar) => (bar.c / bar.o - 1) * 100))
  const count = (isWanted: (move: number) => boolean) => moves.filter(isWanted).length
  // Collapses, sharp falls, small dips, and rises, each more than a few times.
  expect(count((move) => move <= -25)).toBeGreaterThan(20)
  expect(count((move) => move <= -5 && move > -25)).toBeGreaterThan(200)
  expect(count((move) => move <= -1 && move > -8)).toBeGreaterThan(200)
  expect(count((move) => move >= 3)).toBeGreaterThan(200)
})

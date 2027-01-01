import * as fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ideasRequest, readIdeas } from '../server/agents/ideas.ts'
import type { LabInfo } from '../server/agents/ideas.ts'
import { Judges } from '../server/agents/judges.ts'
import type { AskFn } from '../server/agents/judges.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { labInfos, modelIdeas, saveIdeas, saveLabInfos } from '../server/db/labIdeas.ts'
import { Store } from '../server/store.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { TestResult } from '../shared/types.ts'
import { MemoryDatabase } from './memoryDatabase.ts'
import { between, holds } from './properties/check.ts'

const EXIT = {
  stopPct: 6,
  takeProfits: [
    { atPct: 10, sellFraction: 0.5 },
    { atPct: 20, sellFraction: 1 },
  ],
  trail: { armPct: 6, trailPct: 3 },
  maxHoldMinutes: 60,
}
// Its stop was made closer before, so it may go back to 8 and no further.
const DIP: LabInfo = {
  ...{ name: 'Dip', style: 'day', exit: EXIT, original: { ...EXIT, stopPct: 8 } },
}
const idea = (change: string, newValue: unknown, over: object = {}) => ({
  ideas: [{ strategy: 'Dip', why: 'It fits.', change, new_value: newValue, ...over }],
})
const read = (change: string, newValue: unknown, over: object = {}) =>
  readIdeas(idea(change, newValue, over), [DIP])

describe('ideas of a model', () => {
  it('are taken when they change one thing within the limits', () => {
    expect(read('stop_pct', 4)).toMatchObject([{ strategy: 'Dip', exit: { stopPct: 4 } }])
    expect(read('stop_pct', 8)[0]!.label).toBe('a stop at 8% instead of 6% (It fits.)')
    expect(read('hold_minutes', 30)).toMatchObject([{ exit: { maxHoldMinutes: 30 } }])
    const targetsOf = (change: string, value: number) =>
      read(change, value)[0]!.exit.takeProfits.map(({ atPct }) => atPct)
    expect(targetsOf('first_target_pct', 5)).toEqual([5, 20])
    expect(targetsOf('last_target_pct', 40)).toEqual([10, 40])
  })
  it.each<[string, string, unknown, object?]>([
    ['a stop wider than its author made it', 'stop_pct', 8.1],
    ['no stop at all', 'stop_pct', 0],
    ['nothing new', 'stop_pct', 6],
    ['no change', 'nothing', 4],
    ['a first target above the last one', 'first_target_pct', 25],
    ['a target below zero', 'first_target_pct', -5],
    ['a day trade held for a week', 'hold_minutes', 7 * 24 * 60],
    ['a part that does not exist', 'risk_pct', 50],
    ['a strategy nobody knows', 'stop_pct', 4, { strategy: 'Moon' }],
    ['text in place of a number', 'stop_pct', 'none, sell never'],
  ])('are refused with %s', (_why, change, value, over) => {
    expect(read(change, value, over)).toEqual([])
  })
  it('never get past code, whatever a model says', () =>
    holds(
      fc.record({
        change: fc.constantFrom('stop_pct', 'first_target_pct', 'last_target_pct', 'hold_minutes'),
        value: between(-100, 5_000),
      }),
      ({ change, value }) => {
        for (const { exit } of read(change, value)) {
          expect(exit.stopPct).toBeGreaterThanOrEqual(1)
          expect(exit.stopPct).toBeLessThanOrEqual(8)
          expect(exit.trail).toEqual(EXIT.trail)
          expect(exit.maxHoldMinutes).toBeLessThanOrEqual(24 * 60)
          const [first, second] = exit.takeProfits.map(({ atPct }) => atPct)
          expect(second!).toBeGreaterThan(first!)
        }
      },
    ))
  it('come from a question that says nothing about the blind test', () => {
    const test = (stage: TestResult['stage'], why: string): TestResult => ({
      ...{ strategy: 'Dip', style: 'day', stage, at: 1, hasPassed: false, trades: 60, why },
      averagePct: -1.234,
    })
    const asked = ideasRequest([DIP], [test('backtest-1', 'It loses.'), test('blind', 'Hidden.')])
    expect(asked).toContain('It loses.')
    expect(asked).toContain('-1.23')
    expect(asked).not.toContain('Hidden.')
    expect(asked).not.toContain('blind')
  })
  it('come from a question that gives no result of newer prices away', () => {
    const later = (stage: TestResult['stage'], hasPassed: boolean | null): TestResult => ({
      ...{ strategy: 'Dip', style: 'day', stage, at: 1, hasPassed, trades: 201, averagePct: 2.5 },
      why: 'March was good.',
    })
    const asked = ideasRequest([DIP], [later('backtest-2', false), later('future', null)])
    expect(asked).toContain('{"stage":"backtest-2","passed":false}')
    expect(asked).toContain('{"stage":"future","passed":"not known yet"}')
    for (const secret of ['201', '2.5', 'March']) expect(asked).not.toContain(secret)
  })
  it('are asked of the leading model, counted, and missing when it fails', async () => {
    const usage = new UsageTracker(new Store(':memory:'))
    usage.setConfigured('claude', true)
    const claude = vi.fn<AskFn>(() =>
      Promise.resolve({ value: idea('stop_pct', 5), model: 'claude-x', tokens: 10 }),
    )
    const judges = new Judges(usage, { claude })
    expect(await judges.suggestExits([DIP], [], DEFAULT_SETTINGS)).toHaveLength(1)
    expect(usage.usage('claude', DEFAULT_SETTINGS).calls).toBe(1)
    claude.mockRejectedValue(new Error('late'))
    expect(await judges.suggestExits([DIP], [], DEFAULT_SETTINGS)).toBeNull()
  })
})

describe('between the app and the lab', () => {
  const postgres = new MemoryDatabase()
  beforeAll(() => postgres.start(), 60_000)
  afterAll(() => postgres.stop())
  it('both read what the other one wrote, and nothing that is broken', async () => {
    const { database } = postgres.connect()
    expect([await labInfos(database), await modelIdeas(database)]).toEqual([[], null])
    const ideas = read('stop_pct', 4)
    await saveLabInfos(database, [DIP], 1_000)
    await saveIdeas(database, ideas, 2_000)
    expect(await labInfos(database)).toEqual([DIP])
    expect(await modelIdeas(database)).toEqual({ at: 2_000, ideas })
    await postgres.run(`update settings set value = '[{"strategy": 5}]' where id like 'lab-%'`)
    expect(await labInfos(database)).toEqual([])
    expect(await modelIdeas(database)).toEqual({ at: 2_000, ideas: [] })
  })
})

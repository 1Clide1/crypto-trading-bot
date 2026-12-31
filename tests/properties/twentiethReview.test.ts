import { describe, expect, it } from 'vitest'
import { engine } from '../../server/engine/index.ts'
import { STRATEGIES, withAdopted } from '../../server/engine/strategies.ts'
import { summariesOf } from '../../server/engine/pool.ts'
import { LocalExam } from '../../server/localExam.ts'
import { Store } from '../../server/store.ts'
import { Tryouts } from '../../server/tryouts.ts'
import { ENOUGH_ANSWERS, JOBS, mayDo } from '../../shared/exams.ts'
import type { ExamResult } from '../../shared/exams.ts'
import { trialFacts, verdictOf } from '../../shared/trial.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { Pool, Trade } from '../../shared/types.ts'
import { candidate, pool } from '../engine/helpers.ts'

const DAY = 24 * 60 * 60_000
const START = Date.UTC(2027, 0, 10)
const END = START + 14 * DAY

describe('the results of a strategy', () => {
  it('start anew when a change is undone, as they did when it came', () => {
    const [scalp, ...others] = STRATEGIES
    const strategies = [scalp!, ...others]
    const clock = { now: START }
    const tryouts = new Tryouts({
      ...{ engine: { ...engine, strategies }, store: new Store(':memory:') },
      ...{ settings: () => DEFAULT_SETTINGS, bundledPct: () => Promise.resolve(null) },
      now: () => clock.now,
    })
    const see = (mint: string) =>
      tryouts.note([
        {
          ...{ coin: candidate({ mint }), wantedBy: ['scalp'], status: 'ready', isTest: false },
          ...{ fitPct: 100, priority: 90, why: '' },
        },
      ])
    const closer = { ...scalp!.exit, stopPct: scalp!.exit.stopPct / 2 }
    strategies[0] = withAdopted([{ strategy: 'scalp', exit: closer, since: START, why: '' }])[0]!
    see('Changed')
    expect(tryouts.inUse.map(({ mint }) => mint)).toEqual(['Changed'])
    // The change turned out worse, so the strategy sells as its author wrote it again.
    strategies[0] = withAdopted([])[0]!
    clock.now += DAY
    see('AsWritten')
    expect(tryouts.inUse.map(({ mint }) => mint)).toEqual(['AsWritten'])
  })
})

describe('the report of the trial', () => {
  const trade = (pnlUsd: number, index: number, more: Partial<Trade> = {}): Trade => ({
    ...{ id: String(index), strategy: 'scalp', mint: `M${index}`, symbol: 'M', pool: 1 },
    ...{ openedAt: START + index, closedAt: START + DAY + index, costUsd: 10, feesUsd: 0 },
    ...{ proceedsUsd: 10 + pnlUsd, pnlUsd, pnlPct: pnlUsd * 10, exitReason: 'trail' },
    ...{ confidence: 0.6, ...more },
  })
  const wins = Array.from({ length: 30 }, (_, index) => trade(0.5, index))
  const about = (trades: Trade[], pools: Pool[]) => {
    const own = trialFacts({ startedAt: START, until: END }, trades, summariesOf(pools, trades), {
      ...{ uptimePct: 99, open: [] },
    })
    return { ...own, ...verdictOf(own) }
  }
  const first = pool({ startedAt: START - DAY })
  it('calls thirty wins a good start', () => {
    expect(about(wins, [first])).toMatchObject({ verdict: 'working', refills: 0 })
  })
  it('does not call it working when the pool lost money on coins that nearly met the rules', () => {
    const near = Array.from({ length: 30 }, (_, index) =>
      trade(-1, 100 + index, { pickedBy: 'agents', fitPct: 90 }),
    )
    // The pool itself went from 100 to 85 dollars.
    expect(about([...wins, ...near], [first]).verdict).not.toBe('working')
  })
  it('does not say that the money ran out when the user started again', () => {
    // Starting again leaves only the new pool, and no trades of before.
    const fresh = pool({ number: 2, startedAt: START + 2 * DAY })
    expect(about([], [fresh]).why).not.toMatch(/ran out/)
  })
})

describe('the exam of a local model', () => {
  it('that got no answer at all does not bar the model from its jobs for a month', async () => {
    const clock = { now: START }
    const results: ExamResult[] = []
    const asked = { count: 0 }
    const exam = new LocalExam({
      ...{ chosen: () => ({ id: 'Qwen', seats: 1 }), results: () => results, isFree: () => true },
      ask: () => {
        asked.count++
        return Promise.reject(new Error('the local model answered with HTTP 503'))
      },
      save: (result) => Promise.resolve(void results.push(result)),
      now: () => clock.now,
    })
    for (const hours of JOBS.keys()) {
      clock.now = START + hours * 60 * 60_000
      await exam.work()
    }
    expect(asked.count).toBeGreaterThanOrEqual(ENOUGH_ANSWERS)
    expect(JOBS.filter((job) => mayDo(results, 'Qwen', job) === false)).toEqual([])
  })
})

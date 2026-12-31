import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { HOLD_STRATEGIES, SWING_STRATEGIES } from '../server/lab.ts'
import { STRATEGIES } from '../server/engine/strategies.ts'
import {
  USUAL_QUESTION,
  chanceOdds,
  describeQuestion,
  neededOdds,
  questionOf,
} from '../shared/tradeQuestion.ts'
import { between, holds } from './properties/check.ts'

const questions = fc.record({
  ...{ targetPct: between(1, 100), stopPct: between(1, 10), minutes: fc.constant(60) },
})
const worthPct = (odds: number, { targetPct, stopPct }: { targetPct: number; stopPct: number }) =>
  odds * targetPct - (1 - odds) * stopPct

describe('the odds a buy needs', () => {
  it('are the setting itself for the usual question', () => {
    for (const odds of [0.5, 0.6, 0.95])
      expect(neededOdds(odds, USUAL_QUESTION)).toBeCloseTo(odds, 12)
  })
  it('are worth the same for every other question, never less', () =>
    holds(fc.record({ question: questions, usual: between(0.5, 0.95) }), ({ question, usual }) => {
      const odds = neededOdds(usual, question)
      expect(odds).toBeGreaterThan(0)
      expect(odds).toBeLessThanOrEqual(1)
      // A certain target may be worth less than was asked for. Then only certainty is enough.
      if (odds < 1) expect(worthPct(odds, question)).toBeCloseTo(worthPct(usual, USUAL_QUESTION), 8)
      // Half is the lowest setting, and even that never buys at worse than an even bet.
      expect(worthPct(odds, question)).toBeGreaterThan(-1e-9)
      expect(odds).toBeGreaterThanOrEqual(chanceOdds(question) - 1e-9)
    }))
  it('a coin moving by chance alone reaches the target as often as said', () => {
    // Every path of a fair coin, one percent a step, worked out exactly instead of drawn.
    const { targetPct, stopPct } = { targetPct: 12, stopPct: 8 }
    const width = targetPct + stopPct
    const start = Array.from({ length: width + 1 }, (_, place) => Number(place === stopPct))
    const end = Array.from({ length: 5_000 }).reduce<number[]>(
      (shares) =>
        shares.map((share, place) => {
          const isEdge = place === 0 || place === width
          const below = place > 1 ? shares[place - 1]! / 2 : 0
          const above = place < width - 1 ? shares[place + 1]! / 2 : 0
          return (isEdge ? share : 0) + below + above
        }),
      start,
    )
    expect(end.at(-1)).toBeCloseTo(chanceOdds({ targetPct, stopPct, minutes: 60 }), 6)
  })
  it('come from the first target, the stop within the limit of the user, and the time limit', () => {
    const asked = STRATEGIES.map(({ id, exit }) => [id, describeQuestion(questionOf(exit, 10))])
    expect(asked).toEqual([
      ['scalp', '+8% before −6%'],
      ['pullback', '+12% before −8%'],
      ['runner', '+50% before −10%'],
      ['rebound', '+12% before −8%'],
    ])
    expect(questionOf(STRATEGIES[0]!.exit, 4)).toEqual({ targetPct: 8, stopPct: 4, minutes: 20 })
  })
  it('is always one that can be answered, also for a strategy without targets', () => {
    for (const { exit, name } of [...SWING_STRATEGIES, ...HOLD_STRATEGIES]) {
      const { targetPct, stopPct } = questionOf(exit, 30)
      expect([targetPct > 0, Number.isFinite(targetPct), stopPct > 0], name).toEqual([
        ...[true, true, true],
      ])
    }
  })
})

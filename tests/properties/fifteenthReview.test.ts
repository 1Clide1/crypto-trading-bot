import { expect, it } from 'vitest'
import { analytics } from '../../server/engine/analytics.ts'
import { STRATEGIES } from '../../server/engine/strategies.ts'
import { chanceOdds, questionOf } from '../../shared/tradeQuestion.ts'
import type { TradeQuestion } from '../../shared/tradeQuestion.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { Decision, JudgeAnswer } from '../../shared/types.ts'

const NOON = Date.UTC(2026, 11, 31, 12)
/** Answers about coins that move by chance alone, from a model that knows nothing about them. */
const guesses = (question: TradeQuestion, saysOdds: number): Decision[] => {
  const odds = chanceOdds(question)
  return Array.from({ length: 300 }, (_, index) => ({
    ...{ id: String(index), at: NOON, mint: 'M', symbol: 'M', priceUsd: 1, score: 50 },
    answers: [{ provider: 'claude', pUpFirst: saysOdds } as JudgeAnswer],
    ...{ failures: [], confidence: saysOdds, action: 'skip', reason: '', strategies: [] },
    outcome: Math.floor((index + 1) * odds) > Math.floor(index * odds),
    ...{ resolvedAt: NOON, question },
  }))
}
const beatsGuessing = (decisions: Decision[]) =>
  analytics({
    ...{ trades: [], decisions, equity: [], settings: DEFAULT_SETTINGS, now: NOON },
  }).readiness.checks.find(({ key }) => key === 'calibration')!.passed

it.each(STRATEGIES.map(({ id, exit }) => [id, questionOf(exit, 10)] as const))(
  'a model that only names the odds of pure chance does not beat guessing at %s',
  (_id, question) => {
    expect(beatsGuessing(guesses(question, chanceOdds(question)))).toBe(false)
  },
)
it('nor does one that always says 50% to the usual question', () => {
  const usual = { targetPct: 10, stopPct: 10, minutes: 60 }
  expect(beatsGuessing(guesses(usual, 0.5))).toBe(false)
})
it('nor does one that only names how often the target really came', () => {
  // Coins that reach the target less often than chance says: one in four instead of 40%.
  const question = { targetPct: 12, stopPct: 8, minutes: 90 }
  const isEveryFourth = (index: number) => index % 4 === 0
  const says = (odds: (index: number) => number) =>
    guesses(question, 0).map((decision, index) => ({
      ...decision,
      outcome: isEveryFourth(index),
      answers: [{ provider: 'claude', pUpFirst: odds(index) } as JudgeAnswer],
    }))
  expect(beatsGuessing(says(() => 0.25))).toBe(false)
  // One that tells the coins apart does.
  expect(beatsGuessing(says((index) => (isEveryFourth(index) ? 0.4 : 0.2)))).toBe(true)
})

it('only Claude and Grok can show that they are good enough for real money', () => {
  const [first] = STRATEGIES
  const question = questionOf(first!.exit, 10)
  // Sure and right every time.
  const knowingAll = (provider: JudgeAnswer['provider']) =>
    guesses(question, 0.5).map((decision) => ({
      ...decision,
      answers: [{ provider, pUpFirst: decision.outcome ? 1 : 0 } as JudgeAnswer],
    }))
  const passes = (provider: JudgeAnswer['provider']) => beatsGuessing(knowingAll(provider))
  expect((['claude', 'grok', 'openai', 'local'] as const).map(passes)).toEqual([
    ...[true, true, false, false],
  ])
})

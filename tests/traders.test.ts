import { expect, it } from 'vitest'
import { tradersOf } from '../server/traders.ts'
import type { Tryout } from '../shared/types.ts'

const DAY = 24 * 60 * 60_000
const MINUTE = 60_000
const STRICT = { practiceBuys: false, minConfidence: 0.6 }
const followed = (index: number, resultPct: number | null): Tryout => ({
  ...{ id: `${index}`, strategy: 'scalp', mint: `M${index}`, at: index * DAY, priceUsd: 1 },
  ...{ status: 'done', position: null, resultPct, upFirst: 'yes', checkedAt: index * DAY + 1 },
})
const answered = (index: number, confidence: number, lateMs = MINUTE) => ({
  ...{ mint: `M${index}`, at: index * DAY + lateMs, confidence },
})
const chosen = (index: number, hoursBefore = 1): Tryout => ({
  ...followed(index, null),
  at: index * DAY - hoursBefore * 60 * MINUTE,
  pick: { provider: 'local', model: 'm', priority: 1, among: 2 },
})
/** A model chose every coin. Deciding itself, it says yes to every second one. */
const both = (count: number, yes: (index: number) => number, no: (index: number) => number) => {
  const own = Array.from({ length: count }, (_, index) => index)
  return tradersOf(
    own.map((index) => followed(index, index % 2 ? yes(index) : no(index))),
    own.map((index) => chosen(index)),
    own.map((index) => answered(index, index % 2 ? 0.9 : 0.1)),
    { practiceBuys: true, minConfidence: 0.6 },
  )
}
it('the bot stays until the models are proven better on the same coins', () => {
  const clear = both(
    80,
    (index) => 6 + (index % 3),
    (index) => -6 - (index % 3),
  )
  expect(clear).toMatchObject({ verdict: 'ai', asked: 80, ai: { trades: 40, wonPct: 100 } })
  expect(clear.bot).toMatchObject({ trades: 80, wonPct: 50 })
  expect(
    both(
      80,
      () => 1,
      () => 1,
    ).verdict,
  ).toBe('bot')
  // Better by one lucky coin only.
  expect(
    both(
      80,
      (index) => (index === 1 ? 90 : 0),
      () => 0,
    ).verdict,
  ).toBe('bot')
  expect(
    both(
      30,
      () => 9,
      () => -9,
    ),
  ).toMatchObject({ verdict: 'needs more data' })
})
it('counts only finished coins the models were asked about in time', () => {
  const tryouts = [followed(0, 5), followed(1, null), followed(2, 5), followed(3, 5)]
  const decisions = [answered(0, 0.9), answered(1, 0.9), answered(2, 0.9, 31 * MINUTE)]
  const picked: Tryout = {
    ...followed(4, 5),
    pick: { provider: 'local', model: 'm', priority: 1, among: 2 },
  }
  expect(tradersOf([...tryouts, picked], [], [...decisions, answered(4, 0.9)], STRICT).asked).toBe(
    1,
  )
})
it('takes the bar at which the models really buy', () => {
  const [own, said] = [[followed(0, 5)], [answered(0, 0.55)]]
  expect(tradersOf(own, [], said, { ...STRICT, practiceBuys: true }).ai.trades).toBe(1)
  expect(tradersOf(own, [], said, STRICT).ai.trades).toBe(0)
})
it('the bot only gets what a model chose in the six hours before', () => {
  const own = [0, 1, 2].map((index) => followed(index, 5))
  const said = [0, 1, 2].map((index) => answered(index, 0.1))
  const found = tradersOf(own, [chosen(0, 5), chosen(1, 7)], said, STRICT)
  expect(found).toMatchObject({ rules: { trades: 3 }, bot: { trades: 1 }, ai: { trades: 0 } })
})

import { expect, it } from 'vitest'
import * as fc from 'fast-check'
import { RUNNER_EXIT, RULES } from '../shared/playbook.ts'
import { replay } from '../server/engine/lab.ts'
import { exit, sell } from '../server/engine/paper.ts'
import { catchUp } from '../server/engine/downtime.ts'
import { replayGap } from '../server/engine/candles.ts'
import { exitPlan } from '../server/db/records.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import { position } from './engine/helpers.ts'
import { holds } from './properties/check.ts'

const plan = {
  stopPct: 10,
  trail: { armPct: 20, trailPct: 12 },
  takeProfits: [],
  maxHoldMinutes: 720,
  stakeOutPct: 75,
  stakeProfitPct: 10,
  afterStakeTrailPct: 35,
}
const settings = { ...DEFAULT_SETTINGS, hardStopPct: 10 }
const at = (price: number, peak = price) =>
  position({ strategy: 'runner', exitPlan: plan, lastPrice: price, peakPrice: peak })
const bar = (price: number, minutes: number) => ({
  o: price,
  h: price,
  l: price,
  c: price,
  v: null,
  t: at(1).openedAt + minutes * 60000,
})

it('recovers stake plus 10% after fees and impact, compared with a slow sale search', () =>
  holds(fc.integer({ min: 175, max: 400 }), (cents) => {
    const current = at(cents / 100)
    const decision = exit(current, settings, current.openedAt)
    expect(decision?.reason).toBe('take-profit')
    const result = sell(current, decision!, settings, current.openedAt)
    expect(result.fill.netUsd).toBeCloseTo(110, 7)
    const bounds = { low: 0, high: 1 }
    for (const iteration of Array.from({ length: 45 }, (_, index) => index)) {
      const fraction = (bounds.low + bounds.high) / 2
      const test = sell(
        current,
        { ...decision!, sellFraction: fraction },
        settings,
        current.openedAt + iteration,
      )
      if (test.fill.netUsd < 110) bounds.low = fraction
      else bounds.high = fraction
    }
    expect(decision!.sellFraction).toBeCloseTo(bounds.high, 9)
  }))
it('keeps the narrow trail until a completed sale, then widens it on restart', () => {
  expect(RUNNER_EXIT).toEqual(plan)
  expect(exitPlan.parse(plan)).toEqual(plan)
  expect(exitPlan.safeParse({ ...plan, stakeProfitPct: undefined }).success).toBe(false)
  expect(
    exitPlan.safeParse({ ...plan, takeProfits: [{ atPct: 5, sellFraction: 1 }] }).success,
  ).toBe(false)
  const current = at(1.75)
  expect(exit(at(1.05, 1.2), settings, current.openedAt)?.reason).toBe('trail')
  const first = exit(current, settings, current.openedAt)!
  const after = sell(current, first, settings, current.openedAt).position
  expect(exit({ ...after, lastPrice: 1.4 }, settings, current.openedAt)).toBeNull()
  expect(exit({ ...after, lastPrice: 1.13 }, settings, current.openedAt)?.reason).toBe('trail')
  const recovered = catchUp(after, settings, [bar(1.4, 1), bar(1.13, 2)], current.openedAt + 180000)
  expect(recovered.sales.map((item) => item.exit.reason)).toEqual(['trail'])
  expect(recovered.sales[0]?.price).toBe(1.13)
  const prior = catchUp(
    at(1),
    settings,
    [bar(1.75, 1), bar(1.4, 2), bar(1.13, 3)],
    current.openedAt + 240000,
  )
  expect(prior.sales.map((item) => item.exit.reason)).toEqual(['take-profit', 'trail'])
  expect(prior.sales[0]?.exit.sellFraction).toBeCloseTo(first.sellFraction, 9)
})
it('exits the entire remaining position at a stop or the 12-hour deadline', () => {
  const current = at(1)
  expect(exit(at(0.9, 1), settings, current.openedAt)).toMatchObject({
    reason: 'stop',
    sellFraction: 1,
  })
  const end = current.openedAt + 720 * 60000
  expect(exit({ ...current, lastPriceAt: end }, settings, end)).toMatchObject({
    reason: 'time',
    sellFraction: 1,
  })
})
it('uses the wide trail after a stake target in the candle replay', () => {
  const levels = {
    entryPrice: 1,
    peakPrice: 1,
    openedAt: at(1).openedAt,
    stopPrice: 0.9,
    timeLimitMs: null,
    trail: plan.trail,
    afterStakeTrailPct: 35,
    targets: [{ price: 1.75, fraction: 1.1 / 1.75 }],
  }
  const hits = replayGap(levels, [bar(1.75, 1), bar(1.4, 2), bar(1.13, 3)]).hits
  expect(hits.map(({ kind, price }) => [kind, price])).toEqual([
    ['target', 1.75],
    ['trail', 1.13],
  ])
})
it('charges the lab cost once and leaves a smaller fraction after a gap up', () => {
  const bars = [1, 1, 2, 1.55, 1.29].map(bar)
  const [trade] = replay(
    { name: 'Runner', wants: () => true, exit: plan },
    [{ mint: 'made-up', bars }],
    { isOnce: true, costPct: 2 },
  )
  expect(trade?.resultPct).toBeCloseTo(10 + 44 * 1.29 * (1 - RULES.stopSlipPct / 100))
  expect(trade?.closedAt).toBe(bars[4]!.t)
})

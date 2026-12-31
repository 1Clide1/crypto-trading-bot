import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { checkForecasts } from '../server/engine/analytics.ts'
import { strategyById } from '../server/engine/strategies.ts'
import { projectTrade, projectedTooLow } from '../server/tradeProjection.ts'
import type { Trade, Tryout } from '../shared/types.ts'
import { between, holds } from './properties/check.ts'

const scalp = strategyById('scalp')
const coin = { launchpadId: 'pump-fun', bundledPct: 5 }
const past = (resultPct: number | null, over: Partial<Tryout> = {}): Tryout => ({
  ...{ id: 'x', strategy: 'scalp', mint: 'M', at: 0, priceUsd: 1, status: 'done', position: null },
  ...{ upFirst: 'no', launchpad: 'pump-fun', bundledPct: 5, peakPct: 0, endPct: -6, resultPct },
  ...over,
})
const many = (count: number, result: number, over: Partial<Tryout> = {}) =>
  Array.from({ length: count }, () => past(result, over))

describe('what a trade may bring', () => {
  it('is not known from fewer than twenty coins, and other strategies do not count', () => {
    expect(projectTrade(scalp, coin, many(19, 5))).toBeNull()
    const others = many(50, 5, { strategy: 'runner' })
    expect(projectTrade(scalp, coin, [...many(19, 5), ...others])).toBeNull()
    expect(projectTrade(scalp, coin, [...many(19, 5), past(null)])).toBeNull()
    expect(projectTrade(scalp, coin, many(20, 5))).toMatchObject({ basedOn: 20, middlePct: 5 })
  })
  it('comes from the most similar coins there are enough of', () => {
    const other = many(30, -9, { launchpad: 'bags', bundledPct: 40 })
    const same = many(20, 3)
    expect(projectTrade(scalp, coin, [...other, ...same])).toMatchObject({
      ...{ basedOn: 20, middlePct: 3 },
      alike: 'from pump.fun, with under 10% held by linked wallets',
    })
    const wide = projectTrade(scalp, coin, [...other, ...same.slice(1)])
    expect(wide).toMatchObject({ basedOn: 49, alike: 'of every kind' })
    // Older records name the launchpad the way Jupiter does.
    const mixed = [...same.slice(10), ...many(10, 3, { launchpad: 'pump.fun' })]
    expect(projectTrade(scalp, coin, [...other, ...mixed])).toMatchObject({ basedOn: 20 })
    // An unknown launchpad is not a group of its own.
    const unknown = { launchpadId: null, bundledPct: null }
    const nowhere = many(25, 9, { launchpad: null, bundledPct: null })
    expect(projectTrade(scalp, unknown, [...nowhere, ...same])).toMatchObject({ basedOn: 45 })
  })
  it('counts how many reached the first target, only when that was followed', () => {
    const reached = many(5, 8, { peakPct: 9 })
    expect(projectTrade(scalp, coin, [...many(15, -6), ...reached])).toMatchObject({
      ...{ targetPct: 8, targetFirstPct: 25 },
    })
    const old = many(20, 5, { endPct: null })
    expect(projectTrade(scalp, coin, old)).toMatchObject({ targetFirstPct: null })
  })
  it('keeps low, middle and high in order, and within what really happened', () =>
    holds(fc.array(between(-100, 5_000), { minLength: 20, maxLength: 60 }), (results) => {
      const { lowPct, middlePct, highPct } = projectTrade(
        scalp,
        coin,
        results.map((result) => past(result)),
      )!
      expect(lowPct).toBeLessThanOrEqual(middlePct)
      expect(middlePct).toBeLessThanOrEqual(highPct)
      expect(lowPct).toBeGreaterThanOrEqual(Math.min(...results) - 1e-6)
      expect(highPct).toBeLessThanOrEqual(Math.max(...results) + 1e-6)
    }))
})

describe('checking it afterwards', () => {
  it('counts how many ended between low and high, from twenty trades on', () => {
    const projection = projectTrade(scalp, coin, [...many(10, -10), ...many(10, 20)])!
    const trade = (pnlPct: number) => ({ pnlPct, projection }) as Trade
    const inside = Array.from({ length: 15 }, () => trade(4))
    const outside = Array.from({ length: 5 }, () => trade(50))
    expect(checkForecasts([...inside, ...outside])).toMatchObject({
      ...{ trades: 20, withinPct: 75, expectedPct: 5, realPct: 15.5 },
    })
    const old = { pnlPct: 4 } as Trade
    expect(checkForecasts([...inside, old])).toMatchObject({ trades: 15, withinPct: null })
  })
})

describe('leaving a coin alone because of it', () => {
  const judge = (followed: Tryout[], isProven: boolean) =>
    projectedTooLow(projectTrade(scalp, coin, followed), scalp, followed, isProven)
  it('never happens when nothing is known', () => {
    expect(judge(many(10, -50), true)).toBeNull()
    expect(judge(many(10, -50), false)).toBeNull()
  })
  it('a proven strategy needs at least one percent', () => {
    expect(judge(many(20, 0.9), true)).toMatch(/at least 1%/)
    expect(judge(many(20, 1), true)).toBeNull()
  })
  it('an unproven one may lose, but not clearly more than usual', () => {
    const others = many(100, 4, { launchpad: 'bags', bundledPct: 40 })
    expect(judge(many(20, -5), false)).toBeNull()
    expect(judge([...others, ...many(20, -20)], false)).toMatch(/clearly less/)
    // A little less is luck.
    const mixed = [-10, 10].flatMap((result) =>
      many(50, result, { launchpad: 'bags', bundledPct: 40 }),
    )
    expect(judge([...mixed, ...many(20, -0.5)], false)).toBeNull()
  })
})

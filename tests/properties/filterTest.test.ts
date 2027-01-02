import { expect, it } from 'vitest'
import * as fc from 'fast-check'
import { barsOf, testFilter } from '../../server/engine/filterTest.ts'
import type { DecidedCoin } from '../../server/engine/filterTest.ts'
import { holds } from './check.ts'

const MIN = 60_000
const DAY = 24 * 60 * MIN
const START = Date.UTC(2026, 11, 1)
/** A coin that moves by this much over six hours, followed for as long as asked. */
const coin = (
  mint: string,
  isKept: boolean,
  movePct: number,
  day = 0,
  steps = 72,
): DecidedCoin => ({
  ...{ mint, isKept, reason: isKept ? null : 'small' },
  bars: Array.from({ length: steps }, (_, index) => {
    const price = 1 + ((movePct / 100) * index) / 72
    return {
      t: START + day * DAY + index * 5 * MIN,
      o: price,
      h: price,
      l: price,
      c: price,
      v: null,
    }
  }),
})
const sides = (keptPct: number, outPct: number, count = 120, days = 12) =>
  Array.from({ length: count }, (_, index) => [
    coin(`kept${index}`, true, keptPct + (index % 7) - 3, index % days),
    coin(`out${index}`, false, outPct + (index % 5) - 2, index % days),
  ]).flat()

it('tells a filter that helps from one that throws away winners, and waits for enough days', async () => {
  const seen = { helps: 0, hurts: 0 }
  await holds(
    fc.record({ gap: fc.constantFrom(-25, -15, 15, 25), base: fc.integer({ min: 0, max: 5 }) }),
    ({ gap, base }) => {
      const { atOnce } = testFilter(sides(base + Math.max(gap, 0), base + Math.max(-gap, 0)), [], 2)
      expect(atOnce.verdict).toBe(gap > 0 ? 'helps' : 'hurts')
      expect(Math.sign(atOnce.differencePct!)).toBe(Math.sign(gap))
      if (gap > 0) seen.helps++
      else seen.hurts++
    },
    8,
  )
  expect(Math.min(seen.helps, seen.hurts)).toBeGreaterThan(0)
  expect(testFilter(sides(20, 0, 120, 3), [], 2).atOnce.verdict).toBe('early')
  expect(testFilter(sides(3, 3), [], 2).atOnce.verdict).toBe('same')
}, 30_000)

it('leaves out a trade whose end nobody saw, and counts it', () => {
  const report = testFilter([coin('whole', true, 0), coin('lost', false, 0, 0, 12)], [], 2)
  expect([report.atOnce.kept.trades, report.atOnce.out.trades, report.unknown]).toEqual([1, 0, 1])
})

it('never believes a price that no coin can reach, and keeps every other one', async () => {
  const seen = { false: 0 }
  await holds(
    fc.record({
      moves: fc.array(fc.double({ min: 0.7, max: 1.4, noNaN: true }), {
        minLength: 5,
        maxLength: 60,
      }),
      at: fc.nat(59),
      length: fc.integer({ min: 1, max: 8 }),
      factor: fc.constantFrom(25_000, 2_500, 100, 0.001),
    }),
    ({ moves, at, length, factor }) => {
      const state = { price: 1 }
      const good = moves.map((move, index) => {
        // Kept near where it began, so that the false ones stand out from all of them.
        state.price = Math.min(1.5, Math.max(0.7, state.price * move))
        return { at: START + index * MIN, priceUsd: state.price }
      })
      const from = 1 + (at % (good.length - 1))
      const isFalse = (index: number) => index >= from && index < from + length
      const seenPrices = good.map((own, index) =>
        isFalse(index) ? { ...own, priceUsd: own.priceUsd * factor } : own,
      )
      const left = good.filter((_own, index) => !isFalse(index))
      expect(barsOf(seenPrices)).toEqual(barsOf(left))
      const bars = barsOf(seenPrices)
      expect(Math.max(...bars.map(({ h: high }) => high))).toBe(
        Math.max(...left.map(({ priceUsd }) => priceUsd)),
      )
      seen.false++
    },
    200,
  )
  expect(seen.false).toBe(200)
})

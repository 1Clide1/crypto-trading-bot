import { expect, it } from 'vitest'
import * as fc from 'fast-check'
import { costsOf } from '../../server/engine/costs.ts'
import { replay } from '../../server/engine/lab.ts'
import { RULES } from '../../shared/playbook.ts'
import { holds } from './check.ts'

const pct = fc.double({ min: 0, max: 12, noNaN: true })
it('charges what was measured, estimates the rest from it, and never less than usual', async () => {
  const seen = { measured: 0, estimated: 0 }
  await holds(
    fc.record({
      known: fc.array(fc.record({ mint: fc.constantFrom('a', 'b', 'c'), costPct: pct }), {
        maxLength: 12,
      }),
      liquidityUsd: fc.option(fc.integer({ min: 1_000, max: 1_000_000 }), { nil: null }),
      transferFeePct: fc.option(pct, { nil: null }),
    }),
    ({ known, liquidityUsd, transferFeePct }) => {
      const facts = [{ mint: 'new', liquidityUsd, transferFeePct }]
      const { costOf, report } = costsOf(known, facts, 2, 10)
      for (const mint of ['a', 'b', 'c', 'new', 'never seen'])
        expect(costOf(mint)).toBeGreaterThanOrEqual(2)
      const own = known.filter(({ mint }) => mint === 'a').map(({ costPct }) => costPct)
      if (own.length) {
        seen.measured++
        const middle = own.toSorted((left, right) => left - right)[Math.floor(own.length / 2)]!
        expect(costOf('a')).toBeCloseTo(Math.max(2, middle * RULES.costMargin), 9)
      }
      if (known.length >= 5) {
        seen.estimated++
        expect(costOf('new')).toBeGreaterThanOrEqual(report.middlePct! * RULES.costMargin)
      } else expect(report.middlePct).toBeNull()
      // A smaller market and a fee of its own can only make a coin dearer.
      expect(costOf('new')).toBeGreaterThanOrEqual(costOf('never seen'))
    },
  )
  expect(Math.min(seen.measured, seen.estimated)).toBeGreaterThan(50)
})

it('takes the cost of each coin out of its own trades', () => {
  const bars = Array.from({ length: 30 }, (_, index) => ({
    ...{ t: index * 300_000, o: 1, h: 1, l: 1, c: 1, v: 1 },
  }))
  const exit = { stopPct: 10, takeProfits: [], trail: null, maxHoldMinutes: 60 }
  const trades = replay(
    { name: 'x', exit, wants: () => true },
    [
      { mint: 'dear', bars },
      { mint: 'usual', bars },
    ],
    { costPct: 2, isOnce: true, costOf: (mint) => (mint === 'dear' ? 7 : 2) },
  )
  expect(trades.map(({ mint, resultPct }) => [mint, resultPct])).toEqual([
    ['dear', -7],
    ['usual', -2],
  ])
})

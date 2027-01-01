import { expect, it } from 'vitest'
import * as fc from 'fast-check'
import { distances } from '../web/src/OpenTrades.tsx'
import { holds } from './properties/check.ts'
import { pct } from '../web/src/lib.tsx'

const plan = {
  stopPct: 10,
  maxHoldMinutes: 60,
  trail: { armPct: 10, trailPct: 5 },
  takeProfits: [
    { atPct: 20, sellFraction: 0.5 },
    { atPct: 50, sellFraction: 1 },
  ],
}
const position = { entryPrice: 100, lastPrice: 100, peakPrice: 100, takeProfitsHit: 0 }

it('shows distance from the last price to the tighter stop and the next unsold slice', async () => {
  const visited = new Set<string>()
  await holds(
    fc.record({
      lastPrice: fc.integer({ min: 75, max: 150 }),
      peak: fc.integer({ min: 100, max: 160 }),
      takeProfitsHit: fc.integer({ min: 0, max: 2 }),
    }),
    ({ lastPrice, peak, takeProfitsHit }) => {
      const peakPrice = Math.max(peak, lastPrice)
      visited.add([peakPrice >= 110, takeProfitsHit].join())
      const result = distances({ ...position, lastPrice, peakPrice, takeProfitsHit }, plan, 8)
      const stop = peakPrice >= 110 ? peakPrice * 0.95 : 92
      const target = [120, 150][takeProfitsHit]
      expect(result.stop).toBe(lastPrice <= stop ? 'reached' : pct((stop / lastPrice - 1) * 100))
      expect(result.target).toBe(
        target === undefined
          ? 'none left'
          : lastPrice >= target
            ? 'reached'
            : pct((target / lastPrice - 1) * 100),
      )
    },
  )
  expect(visited.size).toBe(6)
})
it('keeps missing prices and plans unknown and handles an exact boundary', () => {
  const unknown = { stop: 'unknown', target: 'unknown' }
  expect(distances(position, undefined, 8)).toEqual(unknown)
  expect(distances({ ...position, lastPrice: 0 }, plan, 8)).toEqual(unknown)
  expect(distances({ ...position, lastPrice: 110, peakPrice: 110 }, plan, 8)).toEqual({
    stop: '−5.0%',
    target: '+9.1%',
  })
  expect(distances({ ...position, lastPrice: 92 }, plan, 8).stop).toBe('reached')
})

import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { CandleBar } from '../../server/engine/candles.ts'
import { believable, catchUp } from '../../server/engine/downtime.ts'
import { buyFillPrice, buySlippagePct } from '../../server/engine/fills.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { Position } from '../../shared/types.ts'
import { between, holds } from './check.ts'

const NOON = Date.UTC(2026, 11, 31, 12)
const STEP = 5 * 60_000
const held = {
  ...{ id: 'one', strategy: 'pullback', mint: 'M', symbol: 'COIN', openedAt: NOON },
  ...{ entryPrice: 1, costUsd: 10, tokens: 10, tokensRemaining: 10, peakPrice: 1 },
  ...{ lastPrice: 1, lastPriceAt: NOON, takeProfitsHit: 0, liquidityUsd: 1e6 },
} as Position
const at = (index: number, prices: [number, number, number, number]): CandleBar => ({
  ...{ t: NOON + index * STEP, v: null },
  ...{ o: prices[0], h: prices[1], l: prices[2], c: prices[3] },
})
const calm = (index: number) => at(index, [1, 1.01, 0.99, 1])
const look = (bars: CandleBar[]) => catchUp(held, DEFAULT_SETTINGS, bars, NOON + bars.length * STEP)

describe('one wrong candle is no profit', () => {
  it('sells nothing at a price only one candle knows, wherever that candle is', () =>
    holds(
      fc.record({
        times: between(2.1, 5_000),
        before: fc.nat(4),
        after: fc.nat(4),
        isWick: fc.boolean(),
        opensAtLastClose: fc.boolean(),
      }),
      ({ times, before, after, isWick, opensAtLastClose }) => {
        const wrong = at(before, isWick ? [1, times, 1, 1] : [times, times, times, times])
        const bars = [
          ...Array.from({ length: before }, (_, index) => calm(index)),
          wrong,
          ...Array.from({ length: after }, (_, index) =>
            index === 0 && opensAtLastClose && !isWick
              ? at(before + 1, [times, times, 0.99, 1])
              : calm(before + 1 + index),
          ),
        ]
        const { sales, peakPrice, last, doubtedAt } = look(bars)
        expect(doubtedAt).toBe(wrong.t)
        expect(sales).toEqual([])
        expect(peakPrice).toBeLessThan(2)
        expect(last!.price).toBeLessThan(2)
      },
    ))
  it('believes a rise that the next candle confirms', () => {
    const { sales } = look([calm(0), at(1, [2.9, 3, 2.8, 3]), at(2, [3, 3.2, 2.8, 3])])
    expect(sales.length).toBeGreaterThan(0)
    expect(sales.every(({ price }) => price > 1)).toBe(true)
  })
  it('counts no top that may have come after the time to hold it', () => {
    // Scalp holds 20 minutes, and the candles are an hour long.
    const hour = (index: number, high: number) => ({
      ...at(0, [1, high, 1, 1]),
      t: NOON + index * 12 * STEP,
    })
    const position: Position = { ...held, strategy: 'scalp' }
    const bars = [hour(0, 1.2), hour(1, 1), hour(2, 1)]
    const { sales } = catchUp(position, DEFAULT_SETTINGS, bars, NOON + 36 * STEP)
    expect(sales.filter(({ exit }) => exit.reason === 'take-profit')).toEqual([])
  })
  it('believes a crash at once, and never makes a price higher than it was', () => {
    expect(look([at(0, [0.1, 0.1, 0.1, 0.1])]).sales).toMatchObject([{ exit: { reason: 'stop' } }])
    return holds(
      fc.array(fc.tuple(between(0.01, 50), between(0.01, 50)), { minLength: 1, maxLength: 20 }),
      (ranges) => {
        const bars = ranges.map(([open, close], index) =>
          at(index, [open, Math.max(open, close), Math.min(open, close), close]),
        )
        for (const [index, bar] of believable(bars, 1).entries())
          for (const key of ['o', 'h', 'l', 'c'] as const)
            expect(bar[key]).toBeLessThanOrEqual(bars[index]![key])
      },
    )
  })
})

describe('what a buy pays more than it was decided on', () => {
  it('counts the rise and its own push together, and a fall makes no room', () =>
    holds(
      fc.record({
        decidedUsd: between(0.0001, 10),
        moved: between(0.5, 1.5),
        sizeUsd: between(1, 100),
        liquidityUsd: between(10_000, 1e6),
      }),
      ({ decidedUsd, moved, sizeUsd, liquidityUsd }) => {
        const coin = { priceUsd: decidedUsd * moved, liquidityUsd }
        const pct = buySlippagePct(decidedUsd, coin, sizeUsd)
        const { price, impactPct } = buyFillPrice(coin.priceUsd, sizeUsd, liquidityUsd)
        expect(price).toBeLessThanOrEqual(decidedUsd * (1 + pct / 100) * (1 + 1e-9))
        expect(pct).toBeGreaterThanOrEqual(impactPct - 1e-9)
      },
    ))
})

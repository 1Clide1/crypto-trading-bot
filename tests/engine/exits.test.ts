import { describe, expect, it } from 'vitest'
import { exit, mark, sell, withoutPrice } from '../../server/engine/paper.ts'
import { position, settings } from './helpers.ts'

const t0 = 1_700_000_000_000

describe('exits', () => {
  it('sells everything at the stop', () => {
    const held = position({ lastPrice: 0.94, lastPriceAt: t0, strategy: 'scalp' })
    const decision = exit(held, settings, t0 + 1_000)
    expect(decision?.reason).toBe('stop')
    expect(decision?.sellFraction).toBe(1)
  })

  it('detects a gap through the stop and fills at the gapped price', () => {
    const held = position({ lastPrice: 0.85, lastPriceAt: t0, strategy: 'scalp', entryPrice: 1 })
    const decision = exit(held, settings, t0 + 1_000)
    expect(decision?.reason).toBe('stop')
    expect(decision?.detail).toMatch(/gapped/)
    const sold = sell(held, decision!, settings, t0 + 1_000)
    expect(sold.fill.price).toBeLessThan(0.85)
    expect(sold.fill.price).toBeGreaterThan(0.8)
    expect(sold.trade?.exitReason).toBe('stop')
    expect(sold.fill.price).not.toBeCloseTo(0.94, 2)
  })

  it('takes the first scalp take-profit as a partial sell', () => {
    const held = position({ lastPrice: 1.08, peakPrice: 1.08, lastPriceAt: t0, strategy: 'scalp' })
    const decision = exit(held, settings, t0 + 1_000)
    expect(decision?.reason).toBe('take-profit')
    expect(decision?.sellFraction).toBeCloseTo(0.5, 6)
  })

  it('takes the second scalp take-profit on the remainder', () => {
    const held = position({
      lastPrice: 1.1500000000000001,
      peakPrice: 1.1500000000000001,
      lastPriceAt: t0,
      strategy: 'scalp',
      tokensRemaining: 50,
      takeProfitsHit: 1,
    })
    const decision = exit(held, settings, t0 + 1_000)
    expect(decision?.reason).toBe('take-profit')
    expect(decision?.sellFraction).toBe(1)
  })

  it('does not sell the same take-profit slice twice', () => {
    const held = position({
      lastPrice: 1.08,
      peakPrice: 1.08,
      lastPriceAt: t0,
      strategy: 'scalp',
    })
    const first = exit(held, settings, t0 + 1_000)
    expect(first?.reason).toBe('take-profit')
    const sold = sell(held, first!, settings, t0 + 1_000)
    const again = exit(sold.position, settings, t0 + 2_000)
    expect(again?.reason).not.toBe('take-profit')
    expect(sold.position.takeProfitsHit).toBe(1)
  })

  it('clips runner at +50%, +75%, and +100%, and the last slice sells the rest', () => {
    const first = position({
      strategy: 'runner',
      lastPrice: 1.5,
      peakPrice: 1.5,
      lastPriceAt: t0,
      entryPrice: 1,
    })
    const d1 = exit(first, settings, t0 + 1_000)
    expect(d1?.reason).toBe('take-profit')
    expect(d1?.detail).toMatch(/50/)
    expect(d1?.sellFraction).toBeCloseTo(1 / 3, 6)

    const second = position({
      strategy: 'runner',
      lastPrice: 1.75,
      peakPrice: 1.75,
      lastPriceAt: t0,
      entryPrice: 1,
      tokensRemaining: 200 / 3,
      takeProfitsHit: 1,
    })
    const d2 = exit(second, settings, t0 + 1_000)
    expect(d2?.reason).toBe('take-profit')
    expect(d2?.detail).toMatch(/75/)
    expect(d2?.sellFraction).toBeCloseTo(0.5, 6)

    const rest = position({
      strategy: 'runner',
      lastPrice: 2.0,
      peakPrice: 2.0,
      lastPriceAt: t0,
      entryPrice: 1,
      tokensRemaining: 100 / 3,
      takeProfitsHit: 2,
    })
    const d3 = exit(rest, settings, t0 + 1_000)
    expect(d3?.reason).toBe('take-profit')
    expect(d3?.detail).toMatch(/100/)
    expect(d3?.sellFraction).toBe(1)
  })

  it('takes three pullback take-profit slices', () => {
    const held = position({
      strategy: 'pullback',
      lastPrice: 1.12,
      peakPrice: 1.12,
      lastPriceAt: t0,
    })
    const decision = exit(held, settings, t0 + 1_000)
    expect(decision?.reason).toBe('take-profit')
    expect(decision?.detail).toMatch(/12/)
    expect(decision?.sellFraction).toBeCloseTo(1 / 3, 6)
  })

  it('trails after the arm level', () => {
    const held = position({
      strategy: 'scalp',
      entryPrice: 1,
      peakPrice: 1.07,
      lastPrice: 1.03,
      lastPriceAt: t0,
      takeProfitsHit: 0,
    })
    const decision = exit(held, settings, t0 + 1_000)
    expect(decision?.reason).toBe('trail')
    expect(decision?.sellFraction).toBe(1)
  })

  it('exits on max hold time', () => {
    const held = position({
      strategy: 'scalp',
      lastPrice: 1.01,
      lastPriceAt: t0 + 21 * 60_000,
      openedAt: t0,
    })
    const decision = exit(held, settings, t0 + 21 * 60_000)
    expect(decision?.reason).toBe('time')
  })

  it('believes an empty pool when the price falls with it, or at the second reading', () => {
    const held = position({ openedAt: t0, lastPriceAt: t0, liquidityUsd: 200_000 })
    const read = (from: typeof held, priceUsd: number, liquidityUsd: number, second: number) =>
      mark(from, { mint: held.mint, priceUsd, liquidityUsd, at: t0 + second * 1000 })
    const once = read(held, 1, 0, 3)
    expect(once.liquidityUsd).toBe(200_000)
    expect(read(once, 1, 0, 6).liquidityUsd).toBe(0)
    expect(read(once, 1, 190_000, 6)).toMatchObject({ liquidityUsd: 190_000 })
    expect(read(read(once, 1, 190_000, 6), 1, 0, 9).liquidityUsd).toBe(190_000)
    expect(read(held, 0.05, 0, 3).liquidityUsd).toBe(0)
  })
  it('never sells at an old price, and writes the coin off after a day without one', () => {
    const held = position({ openedAt: t0, lastPriceAt: t0 })
    expect(exit(held, settings, t0 + 60_000)).toBeNull()
    const DAY = 24 * 60 * 60_000
    // The app was off for two days. It has not asked for a price in all that time.
    expect(exit(held, settings, t0 + 2 * DAY)).toBeNull()
    const end = t0 + 3 * DAY
    const silent = withoutPrice(withoutPrice(held, DAY / 2), DAY / 2)
    expect(exit(withoutPrice(held, DAY - 1), settings, end)).toBeNull()
    expect(
      mark(silent, { mint: held.mint, priceUsd: 1, liquidityUsd: null, at: end }),
    ).not.toHaveProperty('silentMs')
    const decision = exit(silent, settings, end)!
    expect(decision.reason).toBe('stale-data')
    expect(sell(held, decision, settings, end).trade).toMatchObject({
      proceedsUsd: 0,
      pnlPct: -100,
    })
  })

  it('never uses a stop wider than hardStopPct', () => {
    const tight = { ...settings, hardStopPct: 4 }
    const held = position({ strategy: 'runner', lastPrice: 0.95, lastPriceAt: t0, entryPrice: 1 })
    const decision = exit(held, tight, t0 + 1_000)
    expect(decision?.reason).toBe('stop')
  })

  it('updates peak and last price on mark', () => {
    const held = position({ lastPrice: 1, peakPrice: 1 })
    const next = mark(held, { mint: held.mint, priceUsd: 1.2, liquidityUsd: 150_000, at: t0 + 5 })
    expect(next.lastPrice).toBe(1.2)
    expect(next.peakPrice).toBe(1.2)
    expect(next.liquidityUsd).toBe(150_000)
  })
})

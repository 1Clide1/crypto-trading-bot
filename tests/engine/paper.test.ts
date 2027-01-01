import { RULES } from '../../shared/playbook.ts'
import { describe, expect, it } from 'vitest'
import { clipRoundTripCostPct } from '../../server/engine/fills.ts'
import { buy, liquidationValue, sell } from '../../server/engine/paper.ts'
import { candidate, settings } from './helpers.ts'

describe('paper fills and accounting', () => {
  it('makes buys worse than mid and charges feePct plus fixedFeeUsd', () => {
    const coin = candidate({ priceUsd: 1, liquidityUsd: 100_000 })
    const { position, fill } = buy({
      strategy: 'scalp',
      candidate: coin,
      sizeUsd: 100,
      confidence: 0.7,
      decisionId: 'd1',
      settings,
      now: 1,
      id: 'b1',
    })
    expect(fill.price).toBeGreaterThan(1)
    expect(fill.feeUsd).toBeCloseTo((100 * 0.01 + 0.1) * RULES.costMargin, 8)
    expect(position.costUsd).toBe(100)
    expect(fill.netUsd).toBe(100)
  })

  it('keeps cash in equal to cash out plus P&L after a partial then full sell', () => {
    const coin = candidate({ priceUsd: 1, liquidityUsd: 500_000 })
    const opened = buy({
      strategy: 'scalp',
      candidate: coin,
      sizeUsd: 100,
      confidence: 0.7,
      decisionId: null,
      settings,
      now: 1,
      id: 'acct',
    })
    const marked = { ...opened.position, lastPrice: 1.1, lastPriceAt: 2, peakPrice: 1.1 }
    const first = sell(
      marked,
      { sellFraction: 0.5, reason: 'take-profit', detail: 'half' },
      settings,
      2,
    )
    expect(first.trade).toBeNull()
    const rest = { ...first.position, lastPrice: 1.2, lastPriceAt: 3, peakPrice: 1.2 }
    const second = sell(
      rest,
      { sellFraction: 1, reason: 'take-profit', detail: 'rest' },
      settings,
      3,
    )
    expect(second.trade).not.toBeNull()
    const trade = second.trade!
    const cashOut = trade.costUsd
    const cashIn = trade.proceedsUsd
    expect(cashIn).toBeCloseTo(cashOut + trade.pnlUsd, 8)
    expect(trade.feesUsd).toBeCloseTo(
      opened.fill.feeUsd + first.fill.feeUsd + second.fill.feeUsd,
      8,
    )
    expect(cashIn).toBeCloseTo(first.fill.netUsd + second.fill.netUsd, 8)
  })

  it('values a liquidation after impact and fees', () => {
    const coin = candidate({ priceUsd: 1, liquidityUsd: 200_000 })
    const { position } = buy({
      strategy: 'scalp',
      candidate: coin,
      sizeUsd: 100,
      confidence: null,
      decisionId: null,
      settings,
      now: 1,
      id: 'liq',
    })
    const value = liquidationValue(position, settings)
    expect(value).toBeGreaterThan(0)
    expect(value).toBeLessThan(position.tokens * position.lastPrice)
  })

  it('adds partial sells up to the original token amount', () => {
    const opened = buy({
      strategy: 'runner',
      candidate: candidate({ priceUsd: 1, liquidityUsd: 500_000 }),
      sizeUsd: 10,
      confidence: null,
      decisionId: null,
      settings,
      now: 1,
      id: 'clip',
    })
    const first = sell(
      { ...opened.position, lastPrice: 1.5, lastPriceAt: 2, peakPrice: 1.5 },
      { sellFraction: 1 / 3, reason: 'take-profit', detail: 'first' },
      settings,
      2,
    )
    const second = sell(
      { ...first.position, lastPrice: 1.75, lastPriceAt: 3, peakPrice: 1.75 },
      { sellFraction: 0.5, reason: 'take-profit', detail: 'second' },
      settings,
      3,
    )
    const third = sell(
      { ...second.position, lastPrice: 2, lastPriceAt: 4, peakPrice: 2 },
      { sellFraction: 1, reason: 'take-profit', detail: 'last' },
      settings,
      4,
    )
    expect(first.fill.tokens + second.fill.tokens + third.fill.tokens).toBeCloseTo(
      opened.position.tokens,
      10,
    )
    expect(third.position.tokensRemaining).toBe(0)
    expect(third.trade).not.toBeNull()
  })

  it('cannot sell a slice after the position is already closed', () => {
    const opened = buy({
      strategy: 'scalp',
      candidate: candidate({ priceUsd: 1, liquidityUsd: 500_000 }),
      sizeUsd: 10,
      confidence: null,
      decisionId: null,
      settings,
      now: 1,
      id: 'closed',
    })
    const closed = sell(
      { ...opened.position, lastPrice: 1.1, lastPriceAt: 2 },
      { sellFraction: 1, reason: 'time', detail: 'done' },
      settings,
      2,
    )
    const again = sell(
      closed.position,
      { sellFraction: 1, reason: 'take-profit', detail: 'again' },
      settings,
      3,
    )
    expect(again.fill.tokens).toBe(0)
    expect(again.fill.feeUsd).toBe(0)
    expect(again.trade).toBeNull()
    expect(again.position.realizedUsd).toBe(closed.position.realizedUsd)
  })

  it('shows $10 round-trip cost rising from 1 slice to 3', () => {
    const one = clipRoundTripCostPct(1, 10, 200_000, settings.feePct, settings.fixedFeeUsd)
    const two = clipRoundTripCostPct(2, 10, 200_000, settings.feePct, settings.fixedFeeUsd)
    const three = clipRoundTripCostPct(3, 10, 200_000, settings.feePct, settings.fixedFeeUsd)
    expect(one).toBeGreaterThan(3.5)
    expect(two).toBeGreaterThan(one)
    expect(three).toBeGreaterThan(two)
    expect(three - two).toBeGreaterThan(0.9)
  })
})

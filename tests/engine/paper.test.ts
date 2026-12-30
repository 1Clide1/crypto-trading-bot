import { describe, expect, it } from 'vitest'
import { buy, liquidationValue, sell } from '../../server/engine/paper.ts'
import { candidate, settings } from './helpers.ts'

describe('paper fills and accounting', () => {
  it('makes buys worse than mid and charges feePct plus fixedFeeUsd', () => {
    const c = candidate({ priceUsd: 1, liquidityUsd: 100_000 })
    const { position, fill } = buy({
      strategy: 'scalp',
      candidate: c,
      sizeUsd: 100,
      confidence: 0.7,
      decisionId: 'd1',
      settings,
      now: 1,
      id: 'b1',
    })
    expect(fill.price).toBeGreaterThan(1)
    expect(fill.feeUsd).toBeCloseTo(100 * 0.01 + 0.1, 8)
    expect(position.costUsd).toBe(100)
    expect(fill.netUsd).toBe(100)
  })

  it('keeps cash in equal to cash out plus P&L after a partial then full sell', () => {
    const c = candidate({ priceUsd: 1, liquidityUsd: 500_000 })
    const opened = buy({
      strategy: 'scalp',
      candidate: c,
      sizeUsd: 100,
      confidence: 0.7,
      decisionId: null,
      settings,
      now: 1,
      id: 'acct',
    })
    let p = { ...opened.position, lastPrice: 1.1, lastPriceAt: 2, peakPrice: 1.1 }
    const first = sell(p, { sellFraction: 0.5, reason: 'take-profit', detail: 'half' }, settings, 2)
    expect(first.trade).toBeNull()
    p = first.position
    p = { ...p, lastPrice: 1.2, lastPriceAt: 3, peakPrice: 1.2 }
    const second = sell(p, { sellFraction: 1, reason: 'take-profit', detail: 'rest' }, settings, 3)
    expect(second.trade).not.toBeNull()
    const trade = second.trade!
    const cashOut = trade.costUsd
    const cashIn = trade.proceedsUsd
    expect(cashIn).toBeCloseTo(cashOut + trade.pnlUsd, 8)
    expect(trade.feesUsd).toBeCloseTo(opened.fill.feeUsd + first.fill.feeUsd + second.fill.feeUsd, 8)
    expect(cashIn).toBeCloseTo(first.fill.netUsd + second.fill.netUsd, 8)
  })

  it('values a liquidation after impact and fees', () => {
    const c = candidate({ priceUsd: 1, liquidityUsd: 200_000 })
    const { position } = buy({
      strategy: 'scalp',
      candidate: c,
      sizeUsd: 100,
      confidence: null,
      decisionId: null,
      settings,
      now: 1,
      id: 'liq',
    })
    const v = liquidationValue(position, settings)
    expect(v).toBeGreaterThan(0)
    expect(v).toBeLessThan(position.tokens * position.lastPrice)
  })
})

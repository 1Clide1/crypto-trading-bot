import { describe, expect, it } from 'vitest'
import {
  GRID,
  estimateEntryMcapUsd,
  liveEligible,
  poolBootstrapInterval,
  replayRule,
  roundTripCostPct,
  smallCapCandidate,
  summarize,
} from '../../server/engine/research.ts'
import { DEFAULT_SETTINGS, type Trade } from '../../shared/types.ts'
import type { Candle } from '../../server/engine/backtest.ts'

function bar(index: number, px: number): Candle {
  return {
    t: 1_700_000_000_000 + index * 60_000,
    o: px,
    h: px * 1.01,
    l: px * 0.99,
    c: px,
    v: 1000,
  }
}

describe('research helpers', () => {
  it('keeps the predeclared grid at 40 combinations or fewer', () => {
    expect(GRID.length).toBeLessThanOrEqual(40)
    expect(GRID.length).toBe(36)
  })

  it('takes only the first qualifying entry when buy-once is on', () => {
    const candles = Array.from({ length: 90 }, (_, index) => {
      const px = index < 70 ? 1 + index * 0.002 : 1.2 + ((index - 70) % 6) * 0.03
      return bar(index, px)
    })
    const pool = {
      pool: 'p',
      mint: 'm',
      symbol: 'T',
      name: 'T',
      liquidityUsd: 200_000,
      mcapUsd: 5_000_000,
      createdAt: null,
      source: 'test',
      died: false,
      candles,
    }
    const rule = {
      id: 'once',
      entry5mPct: 0.5,
      stopPct: 6,
      takeProfitPct: 8,
      maxHoldMinutes: 5,
    }
    const many = replayRule(pool, rule, DEFAULT_SETTINGS, 0, Number.MAX_SAFE_INTEGER)
    const once = replayRule(pool, rule, DEFAULT_SETTINGS, 0, Number.MAX_SAFE_INTEGER, true)
    expect(once.length).toBeLessThanOrEqual(1)
    if (many.length > 1) expect(once.length).toBe(1)
  })

  it('does not enter on a future candle', () => {
    const candles = [
      ...Array.from({ length: 70 }, (_, index) => bar(index, 1)),
      { t: 1_700_000_000_000 + 70 * 60_000, o: 2, h: 3, l: 2, c: 3, v: 9000 },
    ]
    const pool = {
      pool: 'p',
      mint: 'm',
      symbol: 'T',
      name: 'T',
      liquidityUsd: 200_000,
      mcapUsd: 5_000_000,
      createdAt: null,
      source: 'test',
      died: false,
      candles,
    }
    const rule = GRID[0]!
    const trades = replayRule(pool, rule, DEFAULT_SETTINGS, 0, Number.MAX_SAFE_INTEGER)
    expect(trades.every((trade) => trade.openedAt < candles[70]!.t)).toBe(true)
  })

  it('computes a 95% interval on known trade percents', () => {
    const trades = [1, 2, 3, 4, 5].map((pnl, index) => ({
      id: String(index),
      strategy: 'scalp' as const,
      mint: 'm',
      symbol: 'T',
      openedAt: index,
      closedAt: index + 1,
      costUsd: 100,
      proceedsUsd: 100 + pnl,
      pnlUsd: pnl,
      pnlPct: pnl,
      feesUsd: 1,
      exitReason: 'time' as const,
      confidence: null,
    })) satisfies Trade[]
    const row = summarize('known', trades)
    expect(row.meanNetPct).toBeCloseTo(3, 8)
    expect(row.ci95Low).not.toBeNull()
    expect(row.ci95High!).toBeGreaterThan(row.ci95Low!)
  })

  it('estimates entry market cap from price change and labels it as an estimate', () => {
    const candles = [bar(0, 1), bar(1, 2)]
    expect(estimateEntryMcapUsd({ mcapUsd: 1_000_000, candles }, candles[0]!.t)).toBe(500_000)
    expect(estimateEntryMcapUsd({ mcapUsd: 0, candles }, candles[0]!.t)).toBeNull()
  })

  it('resamples whole pools for the interval', () => {
    const winner = [1, 2, 3, 4, 5].map((pnl, index) => ({
      id: `a${index}`,
      strategy: 'scalp' as const,
      mint: 'a',
      symbol: 'A',
      openedAt: index,
      closedAt: index + 1,
      costUsd: 10,
      proceedsUsd: 10 + pnl,
      pnlUsd: pnl,
      pnlPct: pnl,
      feesUsd: 0.2,
      exitReason: 'time' as const,
      confidence: null,
    }))
    const loser = winner.map((trade, index) => ({
      ...trade,
      id: `b${index}`,
      mint: 'b',
      pnlUsd: -trade.pnlUsd,
      pnlPct: -trade.pnlPct,
    }))
    const interval = poolBootstrapInterval([winner, loser], 7)
    expect(interval).not.toBeNull()
    expect(interval!.low).toBeLessThan(0)
    expect(interval!.high).toBeGreaterThan(0)
  })

  it('charges more round-trip cost on a thin pool than on a deep one', () => {
    const thin = roundTripCostPct(20_000, { ...DEFAULT_SETTINGS, feePct: 1, fixedFeeUsd: 0.1 }, 10)
    const deep = roundTripCostPct(
      1_000_000,
      { ...DEFAULT_SETTINGS, feePct: 1, fixedFeeUsd: 0.1 },
      10,
    )
    expect(thin).toBeGreaterThan(deep)
    expect(deep).toBeGreaterThan(3.5)
  })

  it('treats live limits and small-cap candidates separately', () => {
    expect(liveEligible({ mcapUsd: 2_000_000, liquidityUsd: 80_000 })).toBe(true)
    expect(liveEligible({ mcapUsd: 400_000, liquidityUsd: 80_000 })).toBe(false)
    expect(smallCapCandidate({ mcapUsd: 400_000, liquidityUsd: 25_000, died: false })).toBe(true)
    expect(smallCapCandidate({ mcapUsd: 400_000, liquidityUsd: 5_000, died: true })).toBe(true)
    expect(smallCapCandidate({ mcapUsd: 50_000, liquidityUsd: 25_000, died: false })).toBe(false)
  })
})

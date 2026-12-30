import { describe, expect, it } from 'vitest'
import { GRID, replayRule, summarize } from '../../server/engine/research.ts'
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
})

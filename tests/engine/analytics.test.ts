import { describe, expect, it } from 'vitest'
import { analytics, confidenceProfitablePct } from '../../server/engine/analytics.ts'
import { DEFAULT_SETTINGS, type Decision, type Trade } from '../../shared/types.ts'

function trade(i: number, pnlPct: number, over: Partial<Trade> = {}): Trade {
  const cost = 100
  const pnlUsd = cost * (pnlPct / 100)
  return {
    id: `t${i}`,
    strategy: 'scalp',
    mint: 'm',
    symbol: 'T',
    openedAt: 1_700_000_000_000 + i * 3_600_000,
    closedAt: 1_700_000_000_000 + i * 3_600_000 + 600_000,
    costUsd: cost,
    proceedsUsd: cost + pnlUsd,
    pnlUsd,
    pnlPct,
    feesUsd: 2,
    exitReason: pnlPct > 0 ? 'take-profit' : 'stop',
    confidence: 0.7,
    ...over,
  }
}

function decision(i: number, p: number, outcome: boolean | null): Decision {
  return {
    id: `d${i}`,
    at: 1,
    mint: 'm',
    symbol: 'T',
    priceUsd: 1,
    score: 70,
    answers: [
      { provider: 'claude', seat: '1', model: 'haiku', pUpFirst: p, pMoveAlreadySpent: 0.2, pManipulated: 0.1, note: '', latencyMs: 1, tokens: 1 },
      { provider: 'grok', seat: '1', model: 'grok', pUpFirst: 1 - p, pMoveAlreadySpent: 0.2, pManipulated: 0.1, note: '', latencyMs: 1, tokens: 1 },
    ],
    failures: [],
    confidence: p,
    action: 'buy',
    reason: 'test',
    strategies: ['scalp'],
    outcome,
    resolvedAt: outcome === null ? null : 2,
  }
}

describe('analytics on known inputs', () => {
  it('returns null confidence under 20 trades', () => {
    expect(confidenceProfitablePct([1, 2, 3])).toBeNull()
  })

  it('is near 100 when every trade is a steady winner', () => {
    const xs = Array.from({ length: 30 }, () => 2)
    const c = confidenceProfitablePct(xs)
    expect(c).not.toBeNull()
    expect(c!).toBeGreaterThan(99)
  })

  it('is near 0 when every trade is a steady loser', () => {
    const xs = Array.from({ length: 30 }, () => -2)
    const c = confidenceProfitablePct(xs)
    expect(c).not.toBeNull()
    expect(c!).toBeLessThan(1)
  })

  it('computes Brier and calibration only from resolved decisions', () => {
    const decisions = [
      decision(1, 0.8, true),
      decision(2, 0.8, false),
      decision(3, 0.2, null),
    ]
    const report = analytics({
      trades: [],
      decisions,
      equity: [],
      settings: DEFAULT_SETTINGS,
      now: 99,
    })
    const claude = report.judges.find((j) => j.provider === 'claude')!
    expect(claude.resolved).toBe(2)
    // (0.8-1)^2 and (0.8-0)^2 => mean 0.34
    expect(claude.brier).toBeCloseTo(0.34, 8)
    expect(claude.buckets.length).toBeGreaterThan(0)
    expect(report.generatedAt).toBe(99)
  })

  it('computes profit factor, drawdown, and readiness flags from known trades', () => {
    const trades = [
      trade(1, 10),
      trade(2, -5),
      trade(3, 8),
      trade(4, -4),
    ]
    const report = analytics({
      trades,
      decisions: [],
      equity: [
        { at: 1, strategy: 'scalp', equityUsd: 1000 },
        { at: 2, strategy: 'scalp', equityUsd: 1100 },
        { at: 3, strategy: 'scalp', equityUsd: 900 },
      ],
      settings: DEFAULT_SETTINGS,
      now: 3,
    })
    const scalp = report.strategies.find((s) => s.strategy === 'scalp')!
    expect(scalp.trades).toBe(4)
    expect(scalp.wins).toBe(2)
    expect(scalp.profitFactor).toBeCloseTo(18 / 9, 6)
    expect(scalp.maxDrawdownPct).toBeCloseTo(((1100 - 900) / 1100) * 100, 6)
    expect(scalp.confidenceProfitablePct).toBeNull()
    expect(report.readiness.ready).toBe(false)
    expect(report.readiness.checks.find((c) => c.key === 'trades')?.passed).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import { analytics, confidenceProfitablePct } from '../../server/engine/analytics.ts'
import { DEFAULT_SETTINGS, type Decision, type Trade } from '../../shared/types.ts'

function trade(index: number, pnlPct: number, over: Partial<Trade> = {}): Trade {
  const cost = 100
  const pnlUsd = cost * (pnlPct / 100)
  return {
    id: `t${index}`,
    strategy: 'scalp',
    mint: 'm',
    symbol: 'T',
    openedAt: 1_700_000_000_000 + index * 3_600_000,
    closedAt: 1_700_000_000_000 + index * 3_600_000 + 600_000,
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

function decision(index: number, prob: number, outcome: boolean | null): Decision {
  return {
    id: `d${index}`,
    at: 1,
    mint: 'm',
    symbol: 'T',
    priceUsd: 1,
    score: 70,
    answers: [
      {
        provider: 'claude',
        seat: '1',
        model: 'haiku',
        pUpFirst: prob,
        pMoveAlreadySpent: 0.2,
        bestStrategy: 'none',
        pManipulated: 0.1,
        note: '',
        latencyMs: 1,
        tokens: 1,
      },
      {
        provider: 'grok',
        seat: '1',
        model: 'grok',
        pUpFirst: 1 - prob,
        pMoveAlreadySpent: 0.2,
        bestStrategy: 'none',
        pManipulated: 0.1,
        note: '',
        latencyMs: 1,
        tokens: 1,
      },
    ],
    failures: [],
    confidence: prob,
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
    const value = confidenceProfitablePct(xs)
    expect(value).not.toBeNull()
    expect(value!).toBeGreaterThan(99)
  })

  it('is near 0 when every trade is a steady loser', () => {
    const xs = Array.from({ length: 30 }, () => -2)
    const value = confidenceProfitablePct(xs)
    expect(value).not.toBeNull()
    expect(value!).toBeLessThan(1)
  })

  it('computes Brier and calibration only from resolved decisions', () => {
    const decisions = [decision(1, 0.8, true), decision(2, 0.8, false), decision(3, 0.2, null)]
    const report = analytics({
      trades: [],
      decisions,
      equity: [],
      settings: DEFAULT_SETTINGS,
      now: 99,
    })
    const claude = report.judges.find((judge) => judge.provider === 'claude')!
    expect(claude.resolved).toBe(2)
    expect(claude.brier).toBeCloseTo(0.34, 8)
    expect(claude.buckets.length).toBeGreaterThan(0)
    expect(report.generatedAt).toBe(99)
  })

  it('computes profit factor, drawdown, and readiness flags from known trades', () => {
    const trades = [trade(1, 10), trade(2, -5), trade(3, 8), trade(4, -4)]
    const report = analytics({
      trades,
      decisions: [],
      equity: [],
      settings: DEFAULT_SETTINGS,
      now: 3,
    })
    const scalp = report.strategies.find((stats) => stats.strategy === 'scalp')!
    expect(scalp.trades).toBe(4)
    expect(scalp.wins).toBe(2)
    expect(scalp.profitFactor).toBeCloseTo(18 / 9, 6)
    expect(scalp.maxDrawdownPct).toBeCloseTo((5 / 110) * 100, 6)
    expect(scalp.confidenceProfitablePct).toBeNull()
    expect(report.readiness.ready).toBe(false)
    expect(report.readiness.checks.find((value) => value.key === 'trades')?.passed).toBe(false)
  })

  it('judges longer trades by the tests they passed, not by how often they win', () => {
    const report = (style: 'day' | 'swing', passedTests: 'scalp'[]) =>
      analytics({
        ...{ trades: [trade(1, 10), trade(2, -5)], decisions: [], equity: [], now: 3 },
        ...{ settings: DEFAULT_SETTINGS, styleOf: () => style, passedTests },
      }).readiness.checks
    const [day, unproven, proven] = [
      ...[report('day', ['scalp']), report('swing', []), report('swing', ['scalp'])],
    ]
    expect(day!.map(({ key }) => key)).toContain('won')
    expect(day!.map(({ key }) => key)).not.toContain('beats')
    expect(unproven!.map(({ key }) => key)).not.toContain('won')
    expect(unproven!.find(({ key }) => key === 'beats')!.passed).toBe(false)
    expect(proven!.find(({ key }) => key === 'beats')!.passed).toBe(true)
    // Every other check stays.
    expect(proven).toHaveLength(day!.length)
  })

  it('groups trades by entry market cap and leaves out trades with no cap', () => {
    const trades = [
      trade(1, 10, { entryMcapUsd: 100_000 }),
      trade(2, -5, { entryMcapUsd: 249_999 }),
      trade(3, 8, { entryMcapUsd: 250_000 }),
      trade(4, -4, { entryMcapUsd: 999_999 }),
      trade(5, 6, { entryMcapUsd: 1_000_000 }),
      trade(6, -2, { entryMcapUsd: 9_999_999 }),
      trade(7, 4, { entryMcapUsd: 10_000_000 }),
      trade(8, 12),
    ]
    const report = analytics({
      trades,
      decisions: [],
      equity: [],
      settings: DEFAULT_SETTINGS,
      now: 3,
    })
    expect(report.capBands.map((band) => band.label)).toEqual([
      'under $250K',
      '$250K to $1M',
      '$1M to $10M',
      'over $10M',
    ])
    expect(report.capBands[0]).toMatchObject({
      minUsd: 0,
      maxUsd: 250_000,
      trades: 2,
      winRatePct: 50,
      avgPnlPct: 2.5,
      netPnlUsd: 5,
    })
    expect(report.capBands[1]).toMatchObject({
      trades: 2,
      winRatePct: 50,
      avgPnlPct: 2,
      netPnlUsd: 4,
    })
    expect(report.capBands[2]).toMatchObject({
      trades: 2,
      winRatePct: 50,
      avgPnlPct: 2,
      netPnlUsd: 4,
    })
    expect(report.capBands[3]).toMatchObject({
      minUsd: 10_000_000,
      maxUsd: null,
      trades: 1,
      winRatePct: 100,
      avgPnlPct: 4,
      netPnlUsd: 4,
    })
  })

  it('returns empty cap bands with null rates when no trade has an entry cap', () => {
    const report = analytics({
      trades: [trade(1, 10), trade(2, -5)],
      decisions: [],
      equity: [],
      settings: DEFAULT_SETTINGS,
      now: 3,
    })
    expect(report.capBands).toHaveLength(4)
    expect(report.capBands.every((band) => band.trades === 0)).toBe(true)
    expect(report.capBands.every((band) => band.winRatePct === null)).toBe(true)
    expect(report.capBands.every((band) => band.avgPnlPct === null)).toBe(true)
    expect(report.capBands.every((band) => band.netPnlUsd === 0)).toBe(true)
  })
})

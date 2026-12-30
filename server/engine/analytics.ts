import type {
  AnalyticsReport,
  CalibrationBucket,
  Decision,
  EquityPoint,
  ExitReason,
  JudgeStats,
  ProviderId,
  Readiness,
  ReadinessCheck,
  Settings,
  StrategyId,
  StrategyStats,
  Trade,
} from '../../shared/types.ts'

const STRATEGIES: StrategyId[] = ['scalp', 'pullback', 'runner']
const PROVIDERS: ProviderId[] = ['claude', 'grok']

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0
  const m = mean(xs)
  const v = xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)
  return Math.sqrt(v)
}

/** Regularized incomplete beta via continued fraction (Lentz). Used for the Student-t CDF. */
function betacf(a: number, b: number, x: number): number {
  const max = 200
  const eps = 3e-12
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < 1e-30) d = 1e-30
  d = 1 / d
  let h = d
  for (let m = 1; m <= max; m++) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < 1e-30) d = 1e-30
    c = 1 + aa / c
    if (Math.abs(c) < 1e-30) c = 1e-30
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < 1e-30) d = 1e-30
    c = 1 + aa / c
    if (Math.abs(c) < 1e-30) c = 1e-30
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < eps) break
  }
  return h
}

function logGamma(z: number): number {
  const cof = [
    76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155,
    0.1208650973866179e-2, -0.5395239384953e-5,
  ]
  let x = z
  let y = z
  let tmp = x + 5.5
  tmp -= (x + 0.5) * Math.log(tmp)
  let ser = 1.000000000190015
  for (const c of cof) {
    y += 1
    ser += c / y
  }
  return -tmp + Math.log((2.5066282746310005 * ser) / x)
}

function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x))
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a
  return 1 - (bt * betacf(b, a, 1 - x)) / b
}

function studentTCdf(t: number, df: number): number {
  if (!(df > 0)) return t >= 0 ? 1 : 0
  const x = df / (df + t * t)
  const ib = incompleteBeta(x, df / 2, 0.5)
  return t >= 0 ? 1 - 0.5 * ib : 0.5 * ib
}

/**
 * One-sided confidence that mean net pnlPct > 0.
 *
 * Choice: Student's t, not a block bootstrap. Trade PnL from one strategy can be
 * serially correlated, so a block bootstrap would be the more honest interval.
 * The t-test is closed-form, deterministic, and matches the contract's "null
 * under 20 trades" floor. Tests can pin known inputs without an RNG seed.
 * Confidence is (1 - p) * 100 for H0: mean <= 0 vs H1: mean > 0.
 */
export function confidenceProfitablePct(pnlPcts: number[]): number | null {
  if (pnlPcts.length < 20) return null
  const m = mean(pnlPcts)
  const sd = stdev(pnlPcts)
  if (sd === 0) return m > 0 ? 100 : 0
  const t = m / (sd / Math.sqrt(pnlPcts.length))
  const cdf = studentTCdf(t, pnlPcts.length - 1)
  return Math.max(0, Math.min(100, cdf * 100))
}

function maxDrawdownPct(equity: number[]): number {
  let peak = equity[0] ?? 0
  let maxDd = 0
  for (const x of equity) {
    if (x > peak) peak = x
    if (peak > 0) maxDd = Math.max(maxDd, ((peak - x) / peak) * 100)
  }
  return maxDd
}

function equitySeries(strategy: StrategyId, trades: Trade[], equity: EquityPoint[], startUsd: number): number[] {
  const pts = equity.filter((e) => e.strategy === strategy).sort((a, b) => a.at - b.at)
  if (pts.length > 0) return pts.map((p) => p.equityUsd)
  const series = [startUsd]
  let eq = startUsd
  for (const t of trades.filter((x) => x.strategy === strategy).sort((a, b) => a.closedAt - b.closedAt)) {
    eq += t.pnlUsd
    series.push(eq)
  }
  return series
}

function strategyStats(strategy: StrategyId, trades: Trade[], equity: EquityPoint[], settings: Settings): StrategyStats {
  const rows = trades.filter((t) => t.strategy === strategy)
  const wins = rows.filter((t) => t.pnlUsd > 0)
  const losses = rows.filter((t) => t.pnlUsd <= 0)
  const grossWins = wins.reduce((a, t) => a + t.pnlUsd, 0)
  const grossLossAbs = Math.abs(losses.reduce((a, t) => a + t.pnlUsd, 0))
  const byExitMap = new Map<ExitReason, { count: number; pnlUsd: number }>()
  for (const t of rows) {
    const cur = byExitMap.get(t.exitReason) ?? { count: 0, pnlUsd: 0 }
    cur.count += 1
    cur.pnlUsd += t.pnlUsd
    byExitMap.set(t.exitReason, cur)
  }

  return {
    strategy,
    trades: rows.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: rows.length ? (wins.length / rows.length) * 100 : null,
    netPnlUsd: rows.reduce((a, t) => a + t.pnlUsd, 0),
    avgPnlPct: rows.length ? mean(rows.map((t) => t.pnlPct)) : null,
    avgWinPct: wins.length ? mean(wins.map((t) => t.pnlPct)) : null,
    avgLossPct: losses.length ? mean(losses.map((t) => t.pnlPct)) : null,
    profitFactor: losses.length === 0 ? null : grossWins / (grossLossAbs || 1e-12),
    maxDrawdownPct: maxDrawdownPct(equitySeries(strategy, trades, equity, settings.bankPerStrategyUsd)),
    avgHoldMinutes: rows.length ? mean(rows.map((t) => (t.closedAt - t.openedAt) / 60_000)) : null,
    feesUsd: rows.reduce((a, t) => a + t.feesUsd, 0),
    confidenceProfitablePct: confidenceProfitablePct(rows.map((t) => t.pnlPct)),
    byExit: [...byExitMap.entries()].map(([reason, v]) => ({ reason, count: v.count, pnlUsd: v.pnlUsd })),
  }
}

function calibrationBuckets(preds: { p: number; y: number }[]): CalibrationBucket[] {
  const buckets: CalibrationBucket[] = []
  for (let i = 0; i < 10; i++) {
    const from = i / 10
    const to = (i + 1) / 10
    const rows = preds.filter((x) => (i === 9 ? x.p >= from && x.p <= to : x.p >= from && x.p < to))
    if (rows.length === 0) continue
    buckets.push({
      from,
      to,
      count: rows.length,
      avgPredicted: mean(rows.map((r) => r.p)),
      actualRate: mean(rows.map((r) => r.y)),
    })
  }
  return buckets
}

function judgeStats(decisions: Decision[]): JudgeStats[] {
  return PROVIDERS.map((provider) => {
    const preds: { p: number; y: number }[] = []
    for (const d of decisions) {
      if (d.outcome === null) continue
      const y = d.outcome ? 1 : 0
      for (const a of d.answers) {
        if (a.provider === provider) preds.push({ p: a.pUpFirst, y })
      }
    }
    const brier = preds.length ? mean(preds.map((x) => (x.p - x.y) ** 2)) : null
    return { provider, resolved: preds.length, brier, buckets: calibrationBuckets(preds) }
  })
}

function stillProfitableWithoutBest3(trades: Trade[]): boolean {
  if (trades.length <= 3) return false
  const sorted = [...trades].sort((a, b) => b.pnlUsd - a.pnlUsd)
  const rest = sorted.slice(3)
  return rest.reduce((a, t) => a + t.pnlUsd, 0) > 0
}

function sampleDays(trades: Trade[]): number {
  if (trades.length === 0) return 0
  const first = Math.min(...trades.map((t) => t.openedAt))
  const last = Math.max(...trades.map((t) => t.closedAt))
  return (last - first) / 86_400_000
}

function readinessFor(
  stats: StrategyStats | null,
  trades: Trade[],
  judges: JudgeStats[],
): Readiness {
  const rows = stats ? trades.filter((t) => t.strategy === stats.strategy) : trades
  const calibrated = judges.some((j) => j.resolved >= 100 && j.brier !== null && j.brier < 0.25)
  const checks: ReadinessCheck[] = [
    {
      key: 'trades',
      label: 'At least 200 closed trades',
      passed: (stats?.trades ?? 0) >= 200,
      detail: `${stats?.trades ?? 0} closed trades`,
    },
    {
      key: 'days',
      label: 'At least 14 days of sample',
      passed: sampleDays(rows) >= 14,
      detail: `${sampleDays(rows).toFixed(2)} days`,
    },
    {
      key: 'confidence',
      label: 'Confidence mean trade is profitable ≥ 99%',
      passed: (stats?.confidenceProfitablePct ?? 0) >= 99,
      detail: stats?.confidenceProfitablePct == null ? 'confidence unknown (need 20 trades)' : `${stats.confidenceProfitablePct.toFixed(2)}%`,
    },
    {
      key: 'profit-factor',
      label: 'Profit factor ≥ 1.3',
      passed: (stats?.profitFactor ?? 0) >= 1.3,
      detail: stats?.profitFactor == null ? 'profit factor unknown (no losses yet)' : stats.profitFactor.toFixed(3),
    },
    {
      key: 'drawdown',
      label: 'Max drawdown ≤ 15%',
      passed: (stats?.maxDrawdownPct ?? 100) <= 15,
      detail: `${(stats?.maxDrawdownPct ?? 0).toFixed(2)}%`,
    },
    {
      key: 'best3',
      label: 'Still profitable with the best 3 trades removed',
      passed: stillProfitableWithoutBest3(rows),
      detail: stillProfitableWithoutBest3(rows) ? 'still profitable' : 'edge depends on the best 3 trades or sample is too small',
    },
    {
      key: 'calibration',
      label: 'At least one judge calibrated (Brier < 0.25 over ≥ 100 resolved)',
      passed: calibrated,
      detail: judges.map((j) => `${j.provider}: n=${j.resolved} brier=${j.brier == null ? 'null' : j.brier.toFixed(3)}`).join('; '),
    },
  ]
  return {
    strategy: stats?.strategy ?? null,
    ready: checks.every((c) => c.passed),
    checks,
  }
}

export function analytics(a: {
  trades: Trade[]
  decisions: Decision[]
  equity: EquityPoint[]
  settings: Settings
  now: number
}): AnalyticsReport {
  const strategies = STRATEGIES.map((id) => strategyStats(id, a.trades, a.equity, a.settings))
  const judges = judgeStats(a.decisions)

  let best: StrategyId | null = null
  let bestScore = -Infinity
  for (const s of strategies) {
    if (s.trades === 0) continue
    const score = (s.confidenceProfitablePct ?? -1) * 1000 + s.netPnlUsd
    if (score > bestScore) {
      bestScore = score
      best = s.strategy
    }
  }

  const bestStats = best ? strategies.find((s) => s.strategy === best) ?? null : null
  return {
    generatedAt: a.now,
    strategies,
    best,
    judges,
    equity: a.equity,
    readiness: readinessFor(bestStats, a.trades, judges),
  }
}

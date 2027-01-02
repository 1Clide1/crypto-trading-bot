import { ENOUGH_TRADES, WIN_RATE } from '../../shared/profit.ts'
import { RULES } from '../../shared/playbook.ts'
import { USUAL_QUESTION, chanceOdds } from '../../shared/tradeQuestion.ts'
import { countsForRealMoney, isByTheRules } from '../../shared/types.ts'
import type {
  AnalyticsReport,
  CalibrationBucket,
  CapBand,
  Decision,
  EquityPoint,
  ExitReason,
  ForecastCheck,
  JudgeStats,
  PoolSummary,
  ProviderId,
  Readiness,
  ReadinessCheck,
  Settings,
  StrategyId,
  StrategyStats,
  Trade,
  TradeStyle,
} from '../../shared/types.ts'
import { strategyById } from './strategies.ts'

const STRATEGIES: StrategyId[] = ['scalp', 'pullback', 'runner', 'rebound']
const NAME: Record<ProviderId, string> = {
  ...{ claude: 'Claude', grok: 'Grok', openai: 'ChatGPT', gemini: 'Gemini', local: 'Local AI' },
}
const PROVIDERS: ProviderId[] = ['claude', 'grok', 'openai', 'gemini', 'local']

const CAP_BANDS: Array<Pick<CapBand, 'label' | 'minUsd' | 'maxUsd'>> = [
  { label: 'under $250K', minUsd: 0, maxUsd: 250_000 },
  { label: '$250K to $1M', minUsd: 250_000, maxUsd: 1_000_000 },
  { label: '$1M to $10M', minUsd: 1_000_000, maxUsd: 10_000_000 },
  { label: 'over $10M', minUsd: 10_000_000, maxUsd: null },
]

function inCapBand(mcapUsd: number, band: Pick<CapBand, 'minUsd' | 'maxUsd'>): boolean {
  if (mcapUsd < band.minUsd) return false
  if (band.maxUsd === null) return true
  return mcapUsd < band.maxUsd
}

export function capBandsFromTrades(trades: Trade[]): CapBand[] {
  const known = trades.filter(
    (trade) => typeof trade.entryMcapUsd === 'number' && Number.isFinite(trade.entryMcapUsd),
  )
  return CAP_BANDS.map((band) => {
    const rows = known.filter((trade) => inCapBand(trade.entryMcapUsd!, band))
    const wins = rows.filter((trade) => trade.pnlUsd > 0)
    return {
      label: band.label,
      minUsd: band.minUsd,
      maxUsd: band.maxUsd,
      trades: rows.length,
      winRatePct: rows.length ? (wins.length / rows.length) * 100 : null,
      avgPnlPct: rows.length ? mean(rows.map((trade) => trade.pnlPct)) : null,
      netPnlUsd: rows.reduce((sum, trade) => sum + trade.pnlUsd, 0),
    }
  })
}

function mean(xs: number[]): number {
  return xs.reduce((left, right) => left + right, 0) / xs.length
}

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0
  const avg = mean(xs)
  const entry = xs.reduce((left, point) => left + (point - avg) ** 2, 0) / (xs.length - 1)
  return Math.sqrt(entry)
}

function tiny(value: number): number {
  return Math.abs(value) < 1e-30 ? 1e-30 : value
}

/** Regularized incomplete beta via continued fraction (Lentz). Used for the Student-t CDF. */
function betacf(left: number, right: number, point: number): number {
  const max = 200
  const eps = 3e-12
  const qab = left + right
  const qap = left + 1
  const qam = left - 1
  const d0 = 1 / tiny(1 - (qab * point) / qap)

  const step = (avg: number, coeff: number, denom: number, accum: number): number => {
    if (avg > max) return accum
    const m2 = 2 * avg
    const aa1 = (avg * (right - avg) * point) / ((qam + m2) * (left + m2))
    const d1 = 1 / tiny(1 + aa1 * denom)
    const c1 = tiny(1 + aa1 / coeff)
    const h1 = accum * d1 * c1
    const aa2 = (-(left + avg) * (qab + avg) * point) / ((left + m2) * (qap + m2))
    const d2 = 1 / tiny(1 + aa2 * d1)
    const c2 = tiny(1 + aa2 / c1)
    const del = d2 * c2
    const h2 = h1 * del
    if (Math.abs(del - 1) < eps) return h2
    return step(avg + 1, c2, d2, h2)
  }

  return step(1, 1, d0, d0)
}

function logGamma(input: number): number {
  const cof = [
    Number('76.18009172947146'),
    Number('-86.50532032941677'),
    Number('24.01409824083091'),
    Number('-1.231739572450155'),
    Number('0.1208650973866179e-2'),
    Number('-0.5395239384953e-5'),
  ]
  const tmp = input + 5.5 - (input + 0.5) * Math.log(input + 5.5)
  const ser = cof.reduce(
    (acc, coeff, index) => acc + coeff / (input + index + 1),
    Number('1.000000000190015'),
  )
  return -tmp + Math.log((Number('2.5066282746310005') * ser) / input)
}

function incompleteBeta(point: number, left: number, right: number): number {
  if (point <= 0) return 0
  if (point >= 1) return 1
  const bt = Math.exp(
    logGamma(left + right) -
      logGamma(left) -
      logGamma(right) +
      left * Math.log(point) +
      right * Math.log(1 - point),
  )
  if (point < (left + 1) / (left + right + 2)) return (bt * betacf(left, right, point)) / left
  return 1 - (bt * betacf(right, left, 1 - point)) / right
}

function studentTCdf(stat: number, df: number): number {
  if (!(df > 0)) return stat >= 0 ? 1 : 0
  const point = df / (df + stat * stat)
  const ib = incompleteBeta(point, df / 2, 0.5)
  return stat >= 0 ? 1 - 0.5 * ib : 0.5 * ib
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
  const avg = mean(pnlPcts)
  const sd = stdev(pnlPcts)
  if (sd === 0) return avg > 0 ? 100 : 0
  const stat = avg / (sd / Math.sqrt(pnlPcts.length))
  const cdf = studentTCdf(stat, pnlPcts.length - 1)
  return Math.max(0, Math.min(100, cdf * 100))
}

function maxDrawdownPct(equity: number[]): number {
  return equity.reduce(
    (acc, point) => {
      const peak = Math.max(acc.peak, point)
      const dd = peak > 0 ? ((peak - point) / peak) * 100 : 0
      return { peak, maxDd: Math.max(acc.maxDd, dd) }
    },
    { peak: equity[0] ?? 0, maxDd: 0 },
  ).maxDd
}

/** What the trades of one strategy would have done to the money it started with. */
const equitySeries = (rows: Trade[], startUsd: number): number[] =>
  rows
    .toSorted((left, right) => left.closedAt - right.closedAt)
    .reduce((series, { pnlUsd }) => [...series, series[series.length - 1]! + pnlUsd], [startUsd])

function strategyStats(strategy: StrategyId, trades: Trade[], settings: Settings): StrategyStats {
  const rows = trades.filter((stat) => stat.strategy === strategy)
  const wins = rows.filter((stat) => stat.pnlUsd > 0)
  const losses = rows.filter((stat) => stat.pnlUsd <= 0)
  const grossWins = wins.reduce((left, stat) => left + stat.pnlUsd, 0)
  const grossLossAbs = Math.abs(losses.reduce((left, stat) => left + stat.pnlUsd, 0))
  const byExitMap = rows.reduce((map, stat) => {
    const cur = map.get(stat.exitReason) ?? { count: 0, pnlUsd: 0 }
    map.set(stat.exitReason, { count: cur.count + 1, pnlUsd: cur.pnlUsd + stat.pnlUsd })
    return map
  }, new Map<ExitReason, { count: number; pnlUsd: number }>())

  return {
    strategy,
    trades: rows.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: rows.length ? (wins.length / rows.length) * 100 : null,
    netPnlUsd: rows.reduce((left, stat) => left + stat.pnlUsd, 0),
    avgPnlPct: rows.length ? mean(rows.map((stat) => stat.pnlPct)) : null,
    avgWinPct: wins.length ? mean(wins.map((stat) => stat.pnlPct)) : null,
    avgLossPct: losses.length ? mean(losses.map((stat) => stat.pnlPct)) : null,
    profitFactor: losses.length === 0 ? null : grossWins / (grossLossAbs || 1e-12),
    maxDrawdownPct: maxDrawdownPct(equitySeries(rows, settings.poolStartUsd)),
    avgHoldMinutes: rows.length
      ? mean(rows.map((stat) => (stat.closedAt - stat.openedAt) / 60_000))
      : null,
    feesUsd: rows.reduce((left, stat) => left + stat.feesUsd, 0),
    confidenceProfitablePct: confidenceProfitablePct(rows.map((stat) => stat.pnlPct)),
    byExit: [...byExitMap.entries()].map(([reason, entry]) => ({
      reason,
      count: entry.count,
      pnlUsd: entry.pnlUsd,
    })),
  }
}

function calibrationBuckets(preds: { p: number; y: number }[]): CalibrationBucket[] {
  return Array.from({ length: 10 }, (_, index) => {
    const from = index / 10
    const to = (index + 1) / 10
    const rows = preds.filter((point) =>
      index === 9 ? point.p >= from && point.p <= to : point.p >= from && point.p < to,
    )
    if (rows.length === 0) return null
    return {
      from,
      to,
      count: rows.length,
      avgPredicted: mean(rows.map((row) => row.p)),
      actualRate: mean(rows.map((row) => row.y)),
    }
  }).filter((right): right is CalibrationBucket => right !== null)
}

/** Two ways to add up the same numbers can differ by this much. */
const ROUNDING = 1e-9
function judgeStats(decisions: Decision[]): JudgeStats[] {
  return PROVIDERS.map((provider) => {
    const preds = decisions.flatMap((denom) => {
      if (denom.outcome === null) return []
      const y = denom.outcome ? 1 : 0
      const chance = chanceOdds(denom.question ?? USUAL_QUESTION)
      return denom.answers
        .filter((left) => left.provider === provider)
        .map((left) => ({ p: left.pUpFirst, y, chance, kind: JSON.stringify(denom.question) }))
    })
    const brier = preds.length ? mean(preds.map((point) => (point.p - point.y) ** 2)) : null
    // Whoever only knows how often each target came true so far also knows nothing about a coin.
    const shareOf = new Map(
      [...Map.groupBy(preds, ({ kind }) => kind)].map(([kind, own]) => [
        kind,
        mean(own.map(({ y }) => y)),
      ]),
    )
    const errorOf = (guess: (point: (typeof preds)[number]) => number) =>
      mean(preds.map((point) => (guess(point) - point.y) ** 2))
    const guessing = preds.length
      ? Math.min(
          errorOf(({ chance }) => chance),
          errorOf(({ kind }) => shareOf.get(kind)!),
        )
      : null
    return { provider, resolved: preds.length, brier, guessing, buckets: calibrationBuckets(preds) }
  })
}

function stillProfitableWithoutBest3(trades: Trade[]): boolean {
  if (trades.length <= 3) return false
  const sorted = [...trades].sort((left, right) => right.pnlUsd - left.pnlUsd)
  const rest = sorted.slice(3)
  return rest.reduce((left, stat) => left + stat.pnlUsd, 0) > 0
}

function sampleDays(trades: Trade[]): number {
  if (trades.length === 0) return 0
  const first = Math.min(...trades.map((stat) => stat.openedAt))
  const last = Math.max(...trades.map((stat) => stat.closedAt))
  return (last - first) / 86_400_000
}

function readinessFor(
  stats: StrategyStats | null,
  trades: Trade[],
  judges: JudgeStats[],
  pools: PoolSummary[],
  /** Strategies that beat random buying, Bitcoin and Solana in every test. */
  passedTests: StrategyId[],
  styleOf: (strategy: StrategyId) => TradeStyle,
): Readiness {
  const rows = stats ? trades.filter((stat) => stat.strategy === stats.strategy) : trades
  // Real money needs Claude and Grok, so what another model knows says nothing about it.
  const judging = judges.filter(({ provider }) => countsForRealMoney(provider))
  const calibrated = judging.some(
    ({ resolved, brier, guessing }) =>
      // How hard a question is depends on its target and stop, so both are scored on the same ones.
      resolved >= 100 && brier !== null && guessing !== null && brier < guessing - ROUNDING,
  )
  const current = pools.at(-1)
  const [refills, grewUsd] = [
    Math.max(0, pools.length - 1),
    current ? current.valueUsd - current.startUsd : 0,
  ]
  const isLong = stats !== null && styleOf(stats.strategy) !== 'day'
  const checks: ReadinessCheck[] = [
    {
      key: 'trades',
      label: 'At least 200 finished trades',
      passed: (stats?.trades ?? 0) >= 200,
      detail: `${stats?.trades ?? 0} so far`,
    },
    {
      key: 'won',
      label: `At least ${WIN_RATE.realMoney}% of its trades made money`,
      passed:
        (stats?.trades ?? 0) >= ENOUGH_TRADES && (stats?.winRatePct ?? 0) >= WIN_RATE.realMoney,
      detail:
        stats?.winRatePct == null
          ? 'No finished trades yet'
          : `${stats.winRatePct.toFixed(0)}% of ${stats.trades} so far`,
    },
    ...(isLong
      ? [
          {
            key: 'beats',
            label: 'Better than random buying, Bitcoin and Solana in every test',
            passed: passedTests.includes(stats.strategy),
            detail: 'Shown by the backtests, the blind test and the future test',
          },
        ]
      : []),
    {
      key: 'grew',
      label: 'The pool grew without a refill',
      passed: refills === 0 && grewUsd > 0,
      detail: refills
        ? `The money ran out ${refills} ${refills === 1 ? 'time' : 'times'}`
        : `${grewUsd < 0 ? '-' : '+'}$${Math.abs(grewUsd).toFixed(2)} so far`,
    },
    {
      key: 'days',
      label: 'At least 14 days of trading',
      passed: sampleDays(rows) >= 14,
      detail: `${sampleDays(rows).toFixed(1)} days so far`,
    },
    {
      key: 'confidence',
      label: '99% sure the average trade is profitable',
      passed: (stats?.confidenceProfitablePct ?? 0) >= 99,
      detail:
        stats?.confidenceProfitablePct == null
          ? 'Known after 20 trades'
          : `${stats.confidenceProfitablePct.toFixed(1)}% sure`,
    },
    {
      key: 'profit-factor',
      label: 'Wins at least 1.3 times what it loses',
      passed: (stats?.profitFactor ?? 0) >= 1.3,
      detail:
        stats?.profitFactor == null
          ? 'Known after the first loss'
          : `${stats.profitFactor.toFixed(2)} times`,
    },
    {
      key: 'drawdown',
      label: 'Never falls more than 15% from its peak',
      passed: (stats?.maxDrawdownPct ?? 100) <= 15,
      detail: `Worst fall so far ${(stats?.maxDrawdownPct ?? 0).toFixed(1)}%`,
    },
    {
      key: 'best3',
      label: 'Still profitable with the best 3 trades removed',
      passed: stillProfitableWithoutBest3(rows),
      detail: stillProfitableWithoutBest3(rows) ? 'Yes' : 'Not shown yet',
    },
    {
      key: 'calibration',
      label: 'Claude or Grok beats guessing over 100 graded calls',
      passed: calibrated,
      detail: judging
        .map(
          (judge) =>
            `${NAME[judge.provider]}: ${judge.resolved} graded${judge.brier === null ? '' : `, error ${judge.brier.toFixed(3)}, guessing ${judge.guessing!.toFixed(3)}`}`,
        )
        .join('; '),
    },
  ]
  return {
    strategy: stats?.strategy ?? null,
    ready: checks.every((check) => check.passed),
    checks,
  }
}

/** Why real money stays locked for a strategy, or null once its paper results have earned it. */
export function notProven({ ready, strategy, checks }: Readiness, wanted: StrategyId) {
  if (ready && strategy === wanted) return null
  if (ready) return `Only the ${strategy} strategy has passed every check so far.`
  const passed = checks.filter((check) => check.passed).length
  return `Locked until paper trading is proven profitable: ${passed} of ${checks.length} checks passed.`
}

export function checkForecasts(trades: Trade[]): ForecastCheck {
  const known = trades.flatMap(({ pnlPct, projection }) =>
    projection ? [{ pnlPct, ...projection }] : [],
  )
  if (known.length < RULES.enoughCoins)
    return { trades: known.length, withinPct: null, expectedPct: null, realPct: null }
  const average = (values: number[]) =>
    values.reduce((total, value) => total + value, 0) / values.length
  return {
    trades: known.length,
    withinPct: average(
      known.map(({ pnlPct, lowPct, highPct }) => (pnlPct >= lowPct && pnlPct <= highPct ? 100 : 0)),
    ),
    expectedPct: average(known.map(({ middlePct }) => middlePct)),
    realPct: average(known.map(({ pnlPct }) => pnlPct)),
  }
}

const styleInUse = (strategy: StrategyId) => strategyById(strategy).style

export function analytics(left: {
  trades: Trade[]
  decisions: Decision[]
  equity: EquityPoint[]
  settings: Settings
  pools?: PoolSummary[]
  passedTests?: StrategyId[]
  styleOf?: (strategy: StrategyId) => TradeStyle
  now: number
}): AnalyticsReport {
  const strategies = STRATEGIES.map((id) =>
    strategyStats(id, left.trades.filter(isByTheRules), left.settings),
  )
  const judges = judgeStats(left.decisions)

  const ranked = strategies
    .filter((stats) => stats.trades > 0)
    .map((stats) => ({
      id: stats.strategy,
      score: (stats.confidenceProfitablePct ?? -1) * 1000 + stats.netPnlUsd,
    }))
    .sort((left, right) => right.score - left.score)
  const best = ranked[0]?.id ?? null

  // Real money never copies practice trades, so they do not count towards being ready for it.
  const tested = left.trades.filter((trade) => !trade.isPractice)
  const testedStats = best ? strategyStats(best, tested, left.settings) : null
  return {
    generatedAt: left.now,
    strategies,
    best,
    judges,
    equity: left.equity,
    readiness: readinessFor(
      testedStats,
      tested,
      judges,
      left.pools ?? [],
      left.passedTests ?? [],
      left.styleOf ?? styleInUse,
    ),
    capBands: capBandsFromTrades(left.trades.filter(isByTheRules)),
    forecasts: checkForecasts(left.trades.filter(isByTheRules)),
  }
}

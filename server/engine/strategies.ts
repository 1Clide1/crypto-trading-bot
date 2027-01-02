import { PAPER_STRATEGIES } from './paperRules.ts'
import { RULES } from '../../shared/playbook.ts'
import type {
  Adopted,
  Candidate,
  EntrySignal,
  ExitPlan,
  Position,
  ScoredCandidate,
  Settings,
  StrategyId,
  StrategyInfo,
} from '../../shared/types.ts'

export const STRATEGIES: StrategyInfo[] = [
  {
    id: 'scalp',
    style: 'day',
    name: 'Scalp',
    summary: 'Short hold on a fast 5-minute rise with buy-side flow. Bank most of the move early.',
    exit: {
      stopPct: 6,
      takeProfits: [
        { atPct: 8, sellFraction: 0.5 },
        { atPct: 15, sellFraction: 1 },
      ],
      trail: { armPct: 6, trailPct: 3 },
      maxHoldMinutes: 20,
    },
  },
  {
    id: 'pullback',
    style: 'day',
    name: 'Pullback',
    summary: 'Buy a dip inside an uptrend: 1h still up, 5m pulled back, 6h not collapsing.',
    exit: {
      stopPct: 8,
      takeProfits: [
        { atPct: 12, sellFraction: 1 / 3 },
        { atPct: 18, sellFraction: 1 / 3 },
        { atPct: 25, sellFraction: 1 },
      ],
      trail: { armPct: 10, trailPct: 5 },
      maxHoldMinutes: 90,
    },
  },
  {
    id: 'runner',
    style: 'day',
    name: 'Runner',
    summary: 'Hold momentum for the user rule: clip at +50%, +75%, and +100%.',
    exit: {
      stopPct: 10,
      takeProfits: [
        { atPct: 50, sellFraction: 1 / 3 },
        { atPct: 75, sellFraction: 1 / 3 },
        { atPct: 100, sellFraction: 1 },
      ],
      trail: { armPct: 50, trailPct: 20 },
      maxHoldMinutes: 360,
    },
  },
  {
    id: 'rebound',
    style: 'day',
    name: 'Rebound',
    summary:
      'Buy a sharp fall in a sound coin and sell into the bounce: 1h down 15% or 5m down 5%.',
    exit: {
      stopPct: 8,
      takeProfits: [
        { atPct: 12, sellFraction: 1 / 3 },
        { atPct: 18, sellFraction: 1 / 3 },
        { atPct: 25, sellFraction: 1 },
      ],
      trail: { armPct: 10, trailPct: 5 },
      maxHoldMinutes: 90,
    },
  },
]
/** These buy falling prices, so a coin must not lose quality points for falling. */
export const BUYS_DIPS: ReadonlySet<StrategyId> = new Set([
  'pullback',
  'rebound',
  'crash',
  'snapback',
])

export function strategyById(id: StrategyId): StrategyInfo {
  const found = [...STRATEGIES, ...PAPER_STRATEGIES].find((strategy) => strategy.id === id)
  if (!found) throw new Error(`unknown strategy ${id}`)
  return found
}

/** How an open trade is sold: by the plan it was bought with, also when the strategy changed since. */
export const planOf = ({ strategy, exitPlan }: Pick<Position, 'strategy' | 'exitPlan'>): ExitPlan =>
  exitPlan ?? strategyById(strategy).exit

/** The strategies as they are in use now. A stop is never wider than its author made it. */
export const withAdopted = (adopted: Adopted[]): StrategyInfo[] =>
  STRATEGIES.map((info) => {
    const own = adopted.find(({ strategy }) => strategy === info.id)
    return own && own.exit.stopPct <= info.exit.stopPct
      ? { ...info, exit: own.exit, changed: { since: own.since, why: own.why } }
      : info
  })
/** Kept with a new trade, so a later change of the strategy cannot reach it. */
export const ownPlan = ({ exit, changed }: StrategyInfo): Pick<Position, 'exitPlan'> =>
  changed ? { exitPlan: exit } : {}

const wayOf = ({
  stopPct,
  takeProfits,
  trail,
  maxHoldMinutes,
  stakeOutPct,
  stakeProfitPct,
  afterStakeTrailPct,
}: ExitPlan) =>
  JSON.stringify([
    ...[stopPct, takeProfits.map(({ atPct, sellFraction }) => [atPct, sellFraction])],
    ...[trail && [trail.armPct, trail.trailPct], maxHoldMinutes],
    stakeOutPct,
    stakeProfitPct,
    afterStakeTrailPct,
  ])
/** Whether a coin was followed with the way of selling that its strategy has now. */
export const isSoldAsNow = (exitPlan: ExitPlan | undefined, { exit, changed }: StrategyInfo) =>
  changed ? exitPlan !== undefined && wayOf(exitPlan) === wayOf(exit) : exitPlan === undefined

/** For the size of a buy. Always the author's stop, because a closer one would allow a larger buy. */
export function cappedStopPct(id: StrategyId, settings: Settings): number {
  return Math.min(strategyById(id).exit.stopPct, settings.hardStopPct)
}

function rising(pct: number | null, min: number): boolean {
  return pct !== null && pct >= min
}

/** 1 when the value is there, and less the further it is away. width: where nothing is left. */
const near = (value: number, wanted: number, width: number) =>
  Math.min(1, Math.max(0, 1 - (wanted - value) / width))
/** The worst of its parts decides, so one good figure cannot hide a poor one. */
const closeness = (enter: boolean, parts: number[]) =>
  enter ? 100 : Math.min(99, Math.floor(Math.min(...parts) * 100))

export function signalsFor(coin: Candidate): EntrySignal[] {
  const m5 = coin.m5.priceChangePct
  const h1 = coin.h1.priceChangePct
  const h6 = coin.h6.priceChangePct
  const buyLead = coin.m5.buyVolumeUsd > coin.m5.sellVolumeUsd

  const scalpEnter = rising(m5, 3) && rising(h1, 0) && buyLead
  const pullbackEnter =
    rising(h1, 5) && m5 !== null && m5 <= -1 && m5 >= -8 && (h6 === null || h6 > -5)
  const pullbackHour = h1 ?? 0
  const pullbackDip = m5 ?? 0
  const runnerEnter = rising(h1, 8) && rising(h6, 15) && (m5 === null || m5 >= 0)

  // A fall this deep in five minutes is a collapse, not a dip.
  const isCollapsing = m5 !== null && m5 <= -25
  const reboundEnter = !isCollapsing && ((h1 !== null && h1 <= -15) || (m5 !== null && m5 <= -5))

  const buyers = coin.m5.buyVolumeUsd / Math.max(coin.m5.sellVolumeUsd, 1)
  const close = {
    scalp: closeness(scalpEnter, [
      m5 === null ? 0 : near(m5, 3, 3),
      h1 === null ? 0 : near(h1, 0, 5),
      near(buyers, 1, 1),
    ]),
    pullback: closeness(pullbackEnter, [
      h1 === null ? 0 : near(h1, 5, 5),
      m5 === null ? 0 : Math.min(near(-m5, 1, 1), near(m5, -8, 8)),
      h6 === null ? 1 : near(h6, -5, 10),
    ]),
    runner: closeness(runnerEnter, [
      h1 === null ? 0 : near(h1, 8, 8),
      h6 === null ? 0 : near(h6, 15, 15),
      m5 === null ? 1 : near(m5, 0, 3),
    ]),
    rebound: closeness(reboundEnter, [
      isCollapsing ? 0 : 1,
      Math.max(h1 === null ? 0 : near(-h1, 15, 15), m5 === null ? 0 : near(-m5, 5, 5)),
    ]),
  }

  return [
    {
      strategy: 'scalp',
      enter: scalpEnter,
      closePct: close.scalp,
      strength: scalpEnter && m5 !== null ? Math.min(1, m5 / 12) : 0,
      reason: scalpEnter
        ? `5m ${m5!.toFixed(2)}% with 1h still green and buy volume leading`
        : 'needs 5m ≥ 3%, 1h ≥ 0%, and buy volume above sell volume',
    },
    {
      strategy: 'pullback',
      enter: pullbackEnter,
      closePct: close.pullback,
      strength: pullbackEnter ? Math.min(1, (pullbackHour / 20) * (-pullbackDip / 8)) : 0,
      reason: pullbackEnter
        ? `1h ${pullbackHour.toFixed(2)}% uptrend with a 5m dip of ${pullbackDip.toFixed(2)}%`
        : 'needs 1h ≥ 5% and a 5m dip between -8% and -1%',
    },
    {
      strategy: 'runner',
      enter: runnerEnter,
      closePct: close.runner,
      strength:
        runnerEnter && h1 !== null && h6 !== null ? Math.min(1, (h1 / 25 + h6 / 40) / 2) : 0,
      reason: runnerEnter
        ? `momentum held: 1h ${h1!.toFixed(2)}%, 6h ${h6!.toFixed(2)}%`
        : 'needs 1h ≥ 8%, 6h ≥ 15%, and 5m not rolling over',
    },
    {
      strategy: 'rebound',
      enter: reboundEnter,
      closePct: close.rebound,
      strength: reboundEnter ? Math.min(1, Math.max(-(h1 ?? 0) / 40, -(m5 ?? 0) / 15)) : 0,
      reason: reboundEnter
        ? `sharp fall: 1h ${h1?.toFixed(2) ?? 'unknown'}%, 5m ${m5?.toFixed(2) ?? 'unknown'}%`
        : 'needs 1h ≤ -15% or 5m ≤ -5%',
    },
    ...(coin.paperSignal
      ? [
          {
            strategy: coin.paperSignal,
            enter: true,
            closePct: 100,
            strength: 1,
            reason: 'The last completed candle met the tested entry.',
          },
        ]
      : []),
  ]
}

export const EXPECTED_MOVE_PCT: Record<StrategyId, number> = {
  scalp: 8,
  pullback: 12,
  runner: 50,
  rebound: 12,
  reclaim: RULES.maxCostPct,
  average: RULES.maxCostPct,
  breakout: RULES.maxCostPct,
  crash: RULES.maxCostPct,
  swing: RULES.maxCostPct,
  trend: RULES.maxCostPct,
  range: RULES.maxCostPct,
  snapback: RULES.maxCostPct,
  fifty: RULES.maxCostPct,
  hold: RULES.maxCostPct,
}

/** How much of the quality the rules ask for a coin has. */
export const qualityPct = (total: number, { minScore }: Pick<Settings, 'minScore'>): number =>
  minScore > 0 ? Math.min(100, (total / minScore) * 100) : 100
/** How close a coin is to being bought by one of these strategies. */
export const fitPctOf = (
  { score, signals }: Pick<ScoredCandidate, 'score' | 'signals'>,
  settings: Pick<Settings, 'minScore'>,
  strategy: StrategyId | 'any',
): number =>
  Math.floor(
    Math.min(
      qualityPct(score.total, settings),
      Math.max(
        0,
        ...signals
          .filter((signal) => strategy === 'any' || signal.strategy === strategy)
          .map(({ closePct }) => closePct),
      ),
    ),
  )
export const isCloseEnough = (pct: number): boolean => pct >= RULES.closeEnoughPct

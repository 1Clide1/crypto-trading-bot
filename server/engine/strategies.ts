import type {
  Candidate,
  EntrySignal,
  Settings,
  StrategyId,
  StrategyInfo,
} from '../../shared/types.ts'

export const STRATEGIES: StrategyInfo[] = [
  {
    id: 'scalp',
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
]

export function strategyById(id: StrategyId): StrategyInfo {
  const found = STRATEGIES.find((strategy) => strategy.id === id)
  if (!found) throw new Error(`unknown strategy ${id}`)
  return found
}

export function cappedStopPct(id: StrategyId, settings: Settings): number {
  return Math.min(strategyById(id).exit.stopPct, settings.hardStopPct)
}

function rising(pct: number | null, min: number): boolean {
  return pct !== null && pct >= min
}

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

  return [
    {
      strategy: 'scalp',
      enter: scalpEnter,
      strength: scalpEnter && m5 !== null ? Math.min(1, m5 / 12) : 0,
      reason: scalpEnter
        ? `5m ${m5!.toFixed(2)}% with 1h still green and buy volume leading`
        : 'needs 5m ≥ 3%, 1h ≥ 0%, and buy volume above sell volume',
    },
    {
      strategy: 'pullback',
      enter: pullbackEnter,
      strength: pullbackEnter ? Math.min(1, (pullbackHour / 20) * (-pullbackDip / 8)) : 0,
      reason: pullbackEnter
        ? `1h ${pullbackHour.toFixed(2)}% uptrend with a 5m dip of ${pullbackDip.toFixed(2)}%`
        : 'needs 1h ≥ 5% and a 5m dip between -8% and -1%',
    },
    {
      strategy: 'runner',
      enter: runnerEnter,
      strength:
        runnerEnter && h1 !== null && h6 !== null ? Math.min(1, (h1 / 25 + h6 / 40) / 2) : 0,
      reason: runnerEnter
        ? `momentum held: 1h ${h1!.toFixed(2)}%, 6h ${h6!.toFixed(2)}%`
        : 'needs 1h ≥ 8%, 6h ≥ 15%, and 5m not rolling over',
    },
  ]
}

export const EXPECTED_MOVE_PCT: Record<StrategyId, number> = {
  scalp: 8,
  pullback: 12,
  runner: 50,
}

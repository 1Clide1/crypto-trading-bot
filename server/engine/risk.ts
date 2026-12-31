import type {
  Candidate,
  Pool,
  Position,
  RiskVerdict,
  Settings,
  StrategyId,
} from '../../shared/types.ts'
import { RULES } from '../../shared/playbook.ts'
import { feeUsd, impactPct } from './fills.ts'
import { isEmpty } from './pool.ts'
import { cappedStopPct, EXPECTED_MOVE_PCT } from './strategies.ts'

function veto(veto: string, detail: string): RiskVerdict {
  return { ok: false, sizeUsd: 0, veto, detail }
}

export function risk(input: {
  pool: Pool
  strategy: StrategyId
  candidate: Candidate
  confidence: number
  open: Position[]
  settings: Settings
  /** Only a strategy that passed its tests trades at full size. */
  isProven: boolean
}): RiskVerdict {
  const { pool, strategy, candidate, confidence, open, settings, isProven } = input

  if (pool.strategy !== strategy)
    return veto('not-active', `${pool.strategy} is trading the pool, not ${strategy}`)
  if (isEmpty(pool, settings))
    return veto('pool-empty', `only $${pool.equityUsd.toFixed(2)} is left`)

  if (confidence < settings.minConfidence) {
    return veto('confidence', `confidence ${confidence.toFixed(2)} < ${settings.minConfidence}`)
  }

  if (open.length >= settings.maxOpenCoins)
    return veto('too-many', `${open.length} trades are open already`)

  const dayStart = pool.dayStartEquityUsd
  if (dayStart > 0) {
    const lostPct = ((dayStart - pool.equityUsd) / dayStart) * 100
    if (lostPct >= settings.dailyLossLimitPct) {
      return veto('daily-loss', `day loss ${lostPct.toFixed(2)}% >= ${settings.dailyLossLimitPct}%`)
    }
  }

  const stopPct = cappedStopPct(strategy, settings)
  if (!(stopPct > 0)) return veto('stop', 'stop is not positive')

  // From what the pool is worth now, so trades shrink after losses and grow after profits.
  const value = pool.equityUsd
  const riskUsd = value * (settings.riskPerTradePct / 100)
  const wantedUsd = (riskUsd / (stopPct / 100)) * (isProven ? 1 : RULES.unprovenSize)
  const sizeUsd = Math.min(
    Math.max(wantedUsd, RULES.smallestTradeUsd),
    value * (settings.maxCoinPct / 100),
    pool.cashUsd,
    candidate.liquidityUsd * 0.02,
  )
  if (!(sizeUsd >= RULES.smallestTradeUsd))
    return veto('size', `$${sizeUsd.toFixed(2)} is under the smallest trade`)

  const buyFee = feeUsd(sizeUsd, settings.feePct, settings.fixedFeeUsd)
  const sellNotional = sizeUsd - buyFee
  const sellFee = feeUsd(Math.max(sellNotional, 0), settings.feePct, settings.fixedFeeUsd)
  const impact = impactPct(sizeUsd, candidate.liquidityUsd)
  const roundTripPct = ((buyFee + sellFee) / sizeUsd) * 100 + impact * 2
  const expected = EXPECTED_MOVE_PCT[strategy]
  if (roundTripPct >= expected) {
    return veto(
      'costs',
      `round-trip costs ${roundTripPct.toFixed(2)}% eat the expected ${expected}% move`,
    )
  }

  return {
    ok: true,
    sizeUsd,
    veto: null,
    detail: `size $${sizeUsd.toFixed(2)} from ${settings.riskPerTradePct}% risk and ${stopPct}% stop`,
  }
}

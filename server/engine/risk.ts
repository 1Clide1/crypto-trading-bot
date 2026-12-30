import type {
  Account,
  Candidate,
  Position,
  RiskVerdict,
  Settings,
  StrategyId,
} from '../../shared/types.ts'
import { feeUsd, impactPct } from './fills.ts'
import { cappedStopPct, EXPECTED_MOVE_PCT } from './strategies.ts'

function veto(veto: string, detail: string): RiskVerdict {
  return { ok: false, sizeUsd: 0, veto, detail }
}

export function risk(input: {
  account: Account
  strategy: StrategyId
  candidate: Candidate
  confidence: number
  open: Position[]
  settings: Settings
}): RiskVerdict {
  const { account, strategy, candidate, confidence, open, settings } = input

  if (account.strategy !== strategy) {
    return veto('account-mismatch', `account is ${account.strategy}, request is ${strategy}`)
  }

  if (confidence < settings.minConfidence) {
    return veto('confidence', `confidence ${confidence.toFixed(2)} < ${settings.minConfidence}`)
  }

  if (open.some((position) => position.strategy === strategy && position.tokensRemaining > 0)) {
    return veto('one-at-a-time', `strategy ${strategy} already has an open position`)
  }

  const dayStart = account.dayStartEquityUsd
  if (dayStart > 0) {
    const lostPct = ((dayStart - account.equityUsd) / dayStart) * 100
    if (lostPct >= settings.dailyLossLimitPct) {
      return veto('daily-loss', `day loss ${lostPct.toFixed(2)}% >= ${settings.dailyLossLimitPct}%`)
    }
  }

  const stopPct = cappedStopPct(strategy, settings)
  if (!(stopPct > 0)) return veto('stop', 'stop is not positive')

  const bank = account.startUsd
  const riskUsd = bank * (settings.riskPerTradePct / 100)
  const sizeUsd = Math.min(
    riskUsd / (stopPct / 100),
    bank * (settings.maxPositionPct / 100),
    account.cashUsd,
    candidate.liquidityUsd * 0.02,
  )

  if (!(sizeUsd > settings.fixedFeeUsd * 2)) {
    return veto('size', `size $${sizeUsd.toFixed(2)} cannot cover fees`)
  }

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

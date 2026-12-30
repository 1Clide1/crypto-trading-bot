import type {
  Candidate,
  ExitDecision,
  Fill,
  Position,
  PriceTick,
  Settings,
  StrategyId,
  Trade,
} from '../../shared/types.ts'
import { buyFillPrice, feeUsd, sellFillPrice } from './fills.ts'
import { cappedStopPct, strategyById } from './strategies.ts'

const STALE_MS = 60_000

export function buy(a: {
  strategy: StrategyId
  candidate: Candidate
  sizeUsd: number
  confidence: number | null
  decisionId: string | null
  settings: Settings
  now: number
  id: string
}): { position: Position; fill: Fill } {
  const { candidate: c, settings: s, now } = a
  const sizeUsd = a.sizeUsd
  const buyFee = feeUsd(sizeUsd, s.feePct, s.fixedFeeUsd)
  const grossUsd = Math.max(0, sizeUsd - buyFee)
  const { price, impactPct } = buyFillPrice(c.priceUsd, grossUsd, c.liquidityUsd)
  const tokens = price > 0 ? grossUsd / price : 0

  const fill: Fill = {
    side: 'buy',
    price,
    tokens,
    grossUsd,
    netUsd: sizeUsd,
    feeUsd: buyFee,
    impactPct,
    at: now,
  }

  const position: Position = {
    id: a.id,
    strategy: a.strategy,
    mint: c.mint,
    symbol: c.symbol,
    icon: c.icon,
    pairAddress: c.pairAddress,
    openedAt: now,
    entryPrice: price,
    costUsd: sizeUsd,
    tokens,
    tokensRemaining: tokens,
    realizedUsd: 0,
    feesUsd: buyFee,
    peakPrice: price,
    lastPrice: c.priceUsd,
    lastPriceAt: now,
    takeProfitsHit: 0,
    liquidityUsd: c.liquidityUsd,
    confidence: a.confidence,
    decisionId: a.decisionId,
  }

  return { position, fill }
}

export function mark(p: Position, tick: PriceTick): Position {
  if (tick.mint !== p.mint) return p
  const peak = Math.max(p.peakPrice, tick.priceUsd)
  return {
    ...p,
    lastPrice: tick.priceUsd,
    lastPriceAt: tick.at,
    peakPrice: peak,
    liquidityUsd: tick.liquidityUsd ?? p.liquidityUsd,
  }
}

const PCT_EPS = 1e-9

function gainPct(p: Position, price: number): number {
  if (!(p.entryPrice > 0)) return 0
  return ((price - p.entryPrice) / p.entryPrice) * 100
}

function tpSellFraction(p: Position, sellFractionOfOriginal: number): number {
  if (!(p.tokens > 0) || !(p.tokensRemaining > 0)) return 1
  if (sellFractionOfOriginal >= 0.999) return 1
  const want = p.tokens * sellFractionOfOriginal
  return Math.min(1, want / p.tokensRemaining)
}

export function exit(p: Position, s: Settings, now: number): ExitDecision | null {
  if (!(p.tokensRemaining > 0)) return null

  if (now - p.lastPriceAt >= STALE_MS) {
    return { sellFraction: 1, reason: 'stale-data', detail: `no fresh tick for ${Math.round((now - p.lastPriceAt) / 1000)}s` }
  }

  const plan = strategyById(p.strategy).exit
  const stopPct = Math.min(plan.stopPct, s.hardStopPct)
  const stopPrice = p.entryPrice * (1 - stopPct / 100)
  if (p.lastPrice <= stopPrice * (1 + PCT_EPS)) {
    const gapped = p.lastPrice < stopPrice
    return {
      sellFraction: 1,
      reason: 'stop',
      detail: gapped
        ? `gapped through stop: last ${p.lastPrice} < stop ${stopPrice}`
        : `stop ${stopPct}% hit at ${p.lastPrice}`,
    }
  }

  const g = gainPct(p, p.lastPrice)
  const nextTp = plan.takeProfits[p.takeProfitsHit]
  if (nextTp && g + PCT_EPS >= nextTp.atPct) {
    return {
      sellFraction: tpSellFraction(p, nextTp.sellFraction),
      reason: 'take-profit',
      detail: `take profit ${nextTp.atPct}% hit at ${g.toFixed(2)}%`,
    }
  }

  if (plan.trail) {
    const peakGain = gainPct(p, p.peakPrice)
    if (peakGain + PCT_EPS >= plan.trail.armPct) {
      const trailPrice = p.peakPrice * (1 - plan.trail.trailPct / 100)
      if (p.lastPrice <= trailPrice * (1 + PCT_EPS)) {
        return {
          sellFraction: 1,
          reason: 'trail',
          detail: `trailed ${plan.trail.trailPct}% from peak ${p.peakPrice}`,
        }
      }
    }
  }

  const heldMin = (now - p.openedAt) / 60_000
  if (heldMin >= plan.maxHoldMinutes) {
    return { sellFraction: 1, reason: 'time', detail: `held ${heldMin.toFixed(1)} min >= ${plan.maxHoldMinutes}` }
  }

  return null
}

export function liquidationValue(p: Position, s: Settings): number {
  if (!(p.tokensRemaining > 0) || !(p.lastPrice > 0)) return 0
  const midNotional = p.tokensRemaining * p.lastPrice
  const { price } = sellFillPrice(p.lastPrice, midNotional, p.liquidityUsd)
  const gross = p.tokensRemaining * price
  const fee = feeUsd(gross, s.feePct, s.fixedFeeUsd)
  return Math.max(0, gross - fee)
}

export function sell(
  p: Position,
  d: ExitDecision,
  s: Settings,
  now: number,
): { position: Position; fill: Fill; trade: Trade | null } {
  const frac = Math.max(0, Math.min(1, d.sellFraction))
  const tokensSold = frac >= 0.999 ? p.tokensRemaining : p.tokensRemaining * frac
  const midNotional = tokensSold * p.lastPrice
  const { price, impactPct } = sellFillPrice(p.lastPrice, midNotional, p.liquidityUsd)
  const grossUsd = tokensSold * price
  const fee = feeUsd(grossUsd, s.feePct, s.fixedFeeUsd)
  const netUsd = grossUsd - fee

  const fill: Fill = {
    side: 'sell',
    price,
    tokens: tokensSold,
    grossUsd,
    netUsd,
    feeUsd: fee,
    impactPct,
    at: now,
  }

  const remaining = Math.max(0, p.tokensRemaining - tokensSold)
  const closed = remaining <= p.tokens * 1e-12
  const position: Position = {
    ...p,
    tokensRemaining: closed ? 0 : remaining,
    realizedUsd: p.realizedUsd + netUsd,
    feesUsd: p.feesUsd + fee,
    takeProfitsHit: d.reason === 'take-profit' ? p.takeProfitsHit + 1 : p.takeProfitsHit,
  }

  let trade: Trade | null = null
  if (closed) {
    const proceedsUsd = position.realizedUsd
    const pnlUsd = proceedsUsd - p.costUsd
    trade = {
      id: p.id,
      strategy: p.strategy,
      mint: p.mint,
      symbol: p.symbol,
      openedAt: p.openedAt,
      closedAt: now,
      costUsd: p.costUsd,
      proceedsUsd,
      pnlUsd,
      pnlPct: p.costUsd > 0 ? (pnlUsd / p.costUsd) * 100 : 0,
      feesUsd: position.feesUsd,
      exitReason: d.reason,
      confidence: p.confidence,
    }
  }

  return { position, fill, trade }
}

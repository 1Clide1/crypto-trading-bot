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
import { RULES } from '../../shared/playbook.ts'
import { buyFillPrice, feeUsd, sellFillPrice } from './fills.ts'
import { planOf } from './strategies.ts'

/** A little more than measured. Real trades meet worse moments than a test does. */
const safeFeeUsd = (usd: number, { feePct, fixedFeeUsd }: Settings) =>
  RULES.costMargin * feeUsd(usd, feePct, fixedFeeUsd)

/** An older price says nothing about what a sale would bring now. */
export const STALE_MS = 60_000
/** After asking this long without any price, the coin is taken to be worth nothing. */
export const WRITE_OFF_MS = 24 * 60 * 60_000

export function buy(order: {
  strategy: StrategyId
  candidate: Candidate
  sizeUsd: number
  confidence: number | null
  decisionId: string | null
  settings: Settings
  now: number
  id: string
}): { position: Position; fill: Fill } {
  const { candidate: coin, settings: settings, now } = order
  const sizeUsd = order.sizeUsd
  const buyFee = safeFeeUsd(sizeUsd, settings)
  const grossUsd = Math.max(0, sizeUsd - buyFee)
  const { price, impactPct } = buyFillPrice(coin.priceUsd, grossUsd, coin.liquidityUsd)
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
    id: order.id,
    strategy: order.strategy,
    mint: coin.mint,
    symbol: coin.symbol,
    icon: coin.icon,
    pairAddress: coin.pairAddress,
    openedAt: now,
    entryPrice: price,
    costUsd: sizeUsd,
    tokens,
    tokensRemaining: tokens,
    realizedUsd: 0,
    feesUsd: buyFee,
    peakPrice: price,
    lowPrice: coin.priceUsd,
    lastPrice: coin.priceUsd,
    lastPriceAt: now,
    takeProfitsHit: 0,
    liquidityUsd: coin.liquidityUsd,
    confidence: order.confidence,
    decisionId: order.decisionId,
  }

  return { position, fill }
}

/** A pool that seems this empty at once, while the price holds, has to say so twice. */
const DRAINED = 0.1

/** The app asked and got no price. */
export const withoutPrice = (position: Position, askedForMs: number): Position => ({
  ...position,
  silentMs: (position.silentMs ?? 0) + askedForMs,
})

export function mark(old: Position, tick: PriceTick): Position {
  if (tick.mint !== old.mint || tick.at < old.lastPriceAt) return old
  const position = { ...old }
  delete position.silentMs
  delete position.doubtsLiquidity
  const seemsDrained =
    tick.liquidityUsd !== null && tick.liquidityUsd < position.liquidityUsd * DRAINED
  const doesPriceHold = tick.priceUsd > position.lastPrice / 2
  const isDoubtful = seemsDrained && doesPriceHold && !old.doubtsLiquidity
  const peak = Math.max(position.peakPrice, tick.priceUsd)
  return {
    ...position,
    lastPrice: tick.priceUsd,
    lastPriceAt: tick.at,
    peakPrice: peak,
    ...(position.lowPrice === undefined
      ? {}
      : { lowPrice: Math.min(position.lowPrice, tick.priceUsd) }),
    liquidityUsd: isDoubtful ? position.liquidityUsd : (tick.liquidityUsd ?? position.liquidityUsd),
    ...(isDoubtful ? { doubtsLiquidity: true } : {}),
  }
}

const PCT_EPS = 1e-9

function gainPct(position: Position, price: number): number {
  if (!(position.entryPrice > 0)) return 0
  return ((price - position.entryPrice) / position.entryPrice) * 100
}

function tpSellFraction(position: Position, sellFractionOfOriginal: number): number {
  if (!(position.tokens > 0) || !(position.tokensRemaining > 0)) return 1
  if (sellFractionOfOriginal >= 0.999) return 1
  const want = position.tokens * sellFractionOfOriginal
  return Math.min(1, want / position.tokensRemaining)
}

// Invert the paper fill: proceeds before fees are notional * depth / (depth + notional).
export function stakeFraction(
  position: Position,
  settings: Settings,
  price: number,
  profitPct: number,
) {
  const wanted = position.costUsd * (1 + profitPct / 100) - position.realizedUsd
  const netRate = 1 - (settings.feePct * RULES.costMargin) / 100
  const gross = (wanted + settings.fixedFeeUsd * RULES.costMargin) / netRate
  const depth = position.liquidityUsd / 2
  if (!(gross > 0 && depth > gross && netRate > 0)) return 1
  const fraction = gross / (1 - gross / depth) / (position.tokensRemaining * price)
  return fraction >= 0.999 ? 1 : fraction
}

export function exit(position: Position, settings: Settings, now: number): ExitDecision | null {
  if (!(position.tokensRemaining > 0)) return null

  // Selling at an old price would invent a result, so it waits for a real one.
  if ((position.silentMs ?? 0) >= WRITE_OFF_MS)
    return {
      sellFraction: 1,
      reason: 'stale-data',
      detail: 'no price for a whole day, so it counts as worth nothing',
    }
  if (now - position.lastPriceAt >= STALE_MS) return null

  const plan = planOf(position)
  const stopPct = Math.min(plan.stopPct, settings.hardStopPct)
  const stopPrice = position.entryPrice * (1 - stopPct / 100)
  if (position.lastPrice <= stopPrice * (1 + PCT_EPS)) {
    const gapped = position.lastPrice < stopPrice
    return {
      sellFraction: 1,
      reason: 'stop',
      detail: gapped
        ? `gapped through stop: last ${position.lastPrice} < stop ${stopPrice}`
        : `stop ${stopPct}% hit at ${position.lastPrice}`,
    }
  }

  const gain = gainPct(position, position.lastPrice)
  if (
    plan.stakeOutPct !== undefined &&
    plan.stakeProfitPct !== undefined &&
    position.takeProfitsHit === 0 &&
    gain + PCT_EPS >= plan.stakeOutPct
  ) {
    if (now - position.openedAt >= plan.maxHoldMinutes * 60000)
      return { sellFraction: 1, reason: 'time', detail: 'Reached the holding limit' }
    return {
      sellFraction: stakeFraction(position, settings, position.lastPrice, plan.stakeProfitPct),
      reason: 'take-profit',
      detail: `Recover stake plus ${plan.stakeProfitPct}% after costs`,
    }
  }
  const nextTp = plan.takeProfits[position.takeProfitsHit]
  if (nextTp && gain + PCT_EPS >= nextTp.atPct) {
    return {
      sellFraction: tpSellFraction(position, nextTp.sellFraction),
      reason: 'take-profit',
      detail: `take profit ${nextTp.atPct}% hit at ${gain.toFixed(2)}%`,
    }
  }

  if (plan.trail) {
    const peakGain = gainPct(position, position.peakPrice)
    if (peakGain + PCT_EPS >= plan.trail.armPct) {
      const distance =
        position.takeProfitsHit > 0
          ? (plan.afterStakeTrailPct ?? plan.trail.trailPct)
          : plan.trail.trailPct
      const trailPrice = position.peakPrice * (1 - distance / 100)
      if (position.lastPrice <= trailPrice * (1 + PCT_EPS)) {
        return {
          sellFraction: 1,
          reason: 'trail',
          detail: `trailed ${distance}% from peak ${position.peakPrice}`,
        }
      }
    }
  }

  const heldMin = (now - position.openedAt) / 60_000
  if (heldMin >= plan.maxHoldMinutes) {
    return {
      sellFraction: 1,
      reason: 'time',
      detail: `held ${heldMin.toFixed(1)} min >= ${plan.maxHoldMinutes}`,
    }
  }

  return null
}

export function liquidationValue(position: Position, settings: Settings): number {
  if (!(position.tokensRemaining > 0) || !(position.lastPrice > 0)) return 0
  const midNotional = position.tokensRemaining * position.lastPrice
  const { price } = sellFillPrice(position.lastPrice, midNotional, position.liquidityUsd)
  const gross = position.tokensRemaining * price
  const fee = safeFeeUsd(gross, settings)
  return Math.max(0, gross - fee)
}

export function sell(
  position: Position,
  decision: ExitDecision,
  settings: Settings,
  now: number,
): { position: Position; fill: Fill; trade: Trade | null } {
  if (!(position.tokensRemaining > 0)) {
    return {
      position,
      fill: {
        side: 'sell',
        price: position.lastPrice,
        tokens: 0,
        grossUsd: 0,
        netUsd: 0,
        feeUsd: 0,
        impactPct: 0,
        at: now,
      },
      trade: null,
    }
  }
  const frac = Math.max(0, Math.min(1, decision.sellFraction))
  const tokensSold = frac >= 0.999 ? position.tokensRemaining : position.tokensRemaining * frac
  const midNotional = tokensSold * position.lastPrice
  const isStop = decision.reason === 'stop' || decision.reason === 'trail'
  const reached = position.lastPrice * (isStop ? 1 - RULES.stopSlipPct / 100 : 1)
  const { price, impactPct } = sellFillPrice(reached, midNotional, position.liquidityUsd)
  const isWrittenOff = decision.reason === 'stale-data'
  const grossUsd = isWrittenOff ? 0 : tokensSold * price
  // A sale can bring nothing, but never less: nobody pays to sell a worthless coin.
  const fee =
    tokensSold > 0 && !isWrittenOff ? Math.min(grossUsd, safeFeeUsd(grossUsd, settings)) : 0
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

  const remaining = Math.max(0, position.tokensRemaining - tokensSold)
  const closed = remaining <= position.tokens * 1e-12
  const updated: Position = {
    ...position,
    tokensRemaining: closed ? 0 : remaining,
    realizedUsd: position.realizedUsd + netUsd,
    feesUsd: position.feesUsd + fee,
    takeProfitsHit:
      decision.reason === 'take-profit' && tokensSold > 0
        ? position.takeProfitsHit + 1
        : position.takeProfitsHit,
  }

  const trade: Trade | null = closed
    ? {
        id: position.id,
        strategy: position.strategy,
        mint: position.mint,
        symbol: position.symbol,
        openedAt: position.openedAt,
        closedAt: now,
        costUsd: position.costUsd,
        proceedsUsd: updated.realizedUsd,
        pnlUsd: updated.realizedUsd - position.costUsd,
        pnlPct:
          position.costUsd > 0
            ? ((updated.realizedUsd - position.costUsd) / position.costUsd) * 100
            : 0,
        feesUsd: updated.feesUsd,
        exitReason: decision.reason,
        confidence: position.confidence,
      }
    : null

  return { position: updated, fill, trade }
}

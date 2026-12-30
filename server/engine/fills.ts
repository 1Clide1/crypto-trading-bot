/** Pessimistic paper fills: impact against the trader, feePct each side, fixedFeeUsd each side. */

export function impactPct(sizeUsd: number, liquidityUsd: number): number {
  if (!(liquidityUsd > 0) || !(sizeUsd > 0)) return 25
  // One side of the pool is about half of reported liquidity. Cap so a bad print cannot invent a 100% fill.
  const oneSide = liquidityUsd / 2
  return Math.min(25, (sizeUsd / (oneSide + sizeUsd)) * 100)
}

export function feeUsd(notionalUsd: number, feePct: number, fixedFeeUsd: number): number {
  return notionalUsd * (feePct / 100) + fixedFeeUsd
}

export function buyFillPrice(
  mid: number,
  sizeUsd: number,
  liquidityUsd: number,
): { price: number; impactPct: number } {
  const impact = impactPct(sizeUsd, liquidityUsd)
  return { price: mid * (1 + impact / 100), impactPct: impact }
}

export function sellFillPrice(
  mid: number,
  sizeUsd: number,
  liquidityUsd: number,
): { price: number; impactPct: number } {
  const impact = impactPct(sizeUsd, liquidityUsd)
  return { price: mid * (1 - impact / 100), impactPct: impact }
}

/** Round-trip cost of a $sizeUsd buy sold in equal slices, price unchanged. */
export function clipRoundTripCostPct(
  slices: number,
  sizeUsd: number,
  liquidityUsd: number,
  feePct: number,
  fixedFeeUsd: number,
): number {
  if (!(slices >= 1) || !(sizeUsd > 0)) return 0
  const buyFee = feeUsd(sizeUsd, feePct, fixedFeeUsd)
  const grossUsd = Math.max(0, sizeUsd - buyFee)
  const bought = buyFillPrice(1, grossUsd, liquidityUsd)
  const tokens = bought.price > 0 ? grossUsd / bought.price : 0
  const each = tokens / slices
  const proceeds = Array.from({ length: slices }, () => {
    const sold = sellFillPrice(1, each, liquidityUsd)
    const sellGross = each * sold.price
    return sellGross - feeUsd(sellGross, feePct, fixedFeeUsd)
  }).reduce((sum, part) => sum + part, 0)
  return ((sizeUsd - proceeds) / sizeUsd) * 100
}

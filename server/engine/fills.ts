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

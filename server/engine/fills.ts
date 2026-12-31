/** Pessimistic paper fills: impact against the trader, feePct each side, fixedFeeUsd each side. */

export function impactPct(sizeUsd: number, liquidityUsd: number): number {
  if (!(sizeUsd > 0)) return 0
  // One side of the pool is about half of reported liquidity, and no sale can take out more than that.
  const oneSide = Math.max(0, liquidityUsd / 2)
  return (sizeUsd / (oneSide + sizeUsd)) * 100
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

/**
 * How much more than the price it was decided on a buy pays, in percent: what the price rose since,
 * and what the buy itself pushes it up. A price that fell since makes no room for a bigger push.
 */
export function buySlippagePct(
  decidedUsd: number,
  coin: { priceUsd: number; liquidityUsd: number },
  sizeUsd: number,
): number {
  const { price } = buyFillPrice(coin.priceUsd, sizeUsd, coin.liquidityUsd)
  return (price / Math.min(decidedUsd, coin.priceUsd) - 1) * 100
}

/** Some coins take a share of every transfer: of the buy and of the sale. null: not read yet. */
export const transferCostPct = (coin: { transferFeePct?: number | null }): number | null =>
  coin.transferFeePct == null ? null : 2 * coin.transferFeePct

/** About what buying and selling a coin costs. An estimate: only a live quote is a measurement. */
export const aboutCostPct = (
  coin: { liquidityUsd: number; transferFeePct?: number | null },
  sizeUsd: number,
  { feePct, fixedFeeUsd }: { feePct: number; fixedFeeUsd: number },
): number | null => {
  const transferPct = transferCostPct(coin)
  return transferPct === null
    ? null
    : clipRoundTripCostPct(1, sizeUsd, coin.liquidityUsd, feePct, fixedFeeUsd) + transferPct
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

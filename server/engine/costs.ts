import type { CostReport } from '../../shared/backtests.ts'
import { RULES } from '../../shared/playbook.ts'

/** What buying and selling a coin cost in real quotes and finished paper trades. */
export interface KnownCost {
  mint: string
  costPct: number
}
export interface CoinFacts {
  mint: string
  liquidityUsd: number | null
  transferFeePct: number | null
}
/** With fewer, a few cheap trades would make all others look cheap. */
const LEAST_KNOWN = 5
const middleOf = (values: number[]) =>
  values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)]!

/**
 * What a trade in each coin costs, a little more than measured. Where nothing was measured it is
 * estimated: what other coins really cost, what its market is too small for, and its own fee. It is
 * never less than the usual cost, because an estimate must not make a strategy look better.
 */
export function costsOf(
  known: KnownCost[],
  coins: CoinFacts[],
  usualPct: number,
  buyUsd: number,
): { costOf: (mint: string) => number; report: CostReport } {
  const measured = new Map(
    [...Map.groupBy(known, ({ mint }) => mint)].map(([mint, own]) => [
      mint,
      middleOf(own.map(({ costPct }) => costPct)) * RULES.costMargin,
    ]),
  )
  const middlePct =
    known.length >= LEAST_KNOWN ? middleOf(known.map(({ costPct }) => costPct)) : null
  const basePct = Math.max(usualPct, (middlePct ?? 0) * RULES.costMargin)
  const factsOf = new Map(coins.map((coin) => [coin.mint, coin]))
  const costOf = (mint: string): number => {
    const own = measured.get(mint)
    if (own !== undefined) return Math.max(own, usualPct)
    const { liquidityUsd = null, transferFeePct = null } = factsOf.get(mint) ?? {}
    // Half of the market is on either side, and both the buy and the sale move the price.
    const impactPct = liquidityUsd ? (2 * buyUsd * 100) / (liquidityUsd / 2) : 0
    return basePct + (impactPct + 2 * (transferFeePct ?? 0)) * RULES.costMargin
  }
  return {
    costOf,
    report: { knownTrades: known.length, knownCoins: measured.size, middlePct, basePct },
  }
}

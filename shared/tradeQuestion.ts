import type { ExitPlan } from './types.ts'

/** What a model is asked about a coin: whether it reaches a target before a stop, and how soon. */
export interface TradeQuestion {
  targetPct: number
  stopPct: number
  minutes: number
}
/** Used to compare models, and in every decision from before strategies had their own question. */
export const USUAL_QUESTION: TradeQuestion = { targetPct: 10, stopPct: 10, minutes: 60 }

/**
 * The first target counts: from there on a part is sold and the rest is protected. Without targets it
 * is the gain from which the price is followed, and without that one as large as the stop.
 */
export const questionOf = (
  { takeProfits, trail, stopPct, maxHoldMinutes }: ExitPlan,
  hardStopPct: number,
): TradeQuestion => ({
  targetPct: takeProfits.length
    ? Math.min(...takeProfits.map(({ atPct }) => atPct))
    : (trail?.armPct ?? Math.min(stopPct, hardStopPct)),
  stopPct: Math.min(stopPct, hardStopPct),
  minutes: maxHoldMinutes,
})

/** How often the target would come first if prices moved by chance alone. */
export const chanceOdds = ({ targetPct, stopPct }: TradeQuestion): number =>
  stopPct / (targetPct + stopPct)

/**
 * The odds a buy needs. The setting is meant for the usual question, where 60% is worth an expected
 * +2%. Every other question has to be worth the same, so a far target needs less and a wide stop more.
 */
export function neededOdds(usualOdds: number, { targetPct, stopPct }: TradeQuestion): number {
  const { targetPct: up, stopPct: down } = USUAL_QUESTION
  const worthPct = usualOdds * up - (1 - usualOdds) * down
  return Math.min(1, Math.max(0, (stopPct + worthPct) / (targetPct + stopPct)))
}

export const describeQuestion = ({ targetPct, stopPct }: TradeQuestion): string =>
  `+${targetPct}% before −${stopPct}%`

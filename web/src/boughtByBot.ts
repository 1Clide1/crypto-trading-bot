import type { Decision } from '../../shared/types.ts'

/** A model chose the coin, and no model was asked again for the trade. */
export function boughtByBot(
  decision: Pick<Decision, 'action' | 'answers' | 'failures' | 'confidence'>,
) {
  return (
    decision.action === 'buy' &&
    !decision.answers.length &&
    !decision.failures.length &&
    decision.confidence === null
  )
}

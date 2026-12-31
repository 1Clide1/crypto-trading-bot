import type { LookResult } from '../../shared/looks.ts'
import { ENOUGH_LOOKS, resultsOf, upShareOf } from '../../shared/looks.ts'
import { RULES } from '../../shared/playbook.ts'
import type { BriefingScore, GroupRecord, StrategyRecord, TrialScore } from '../../shared/types.ts'

/** About 400 tokens, which is the most a day trade may take. */
export const LONGEST_BRIEFING = 1_200
/** Answers of one model, with and without the briefing, before the difference decides anything. */
export const ENOUGH_BRIEFED = 50

/** Everything here is worked out beforehand, so a briefing never delays a trade. */
export interface BriefingFacts {
  pool: { strategy: string; failedPct: number | null; trades: number; limitPct: number }
  strategies: StrategyRecord[]
  /** The coin's launchpad, and its share held by linked wallets. */
  groups: { name: string; record: GroupRecord | undefined }[]
  /** What became of coins the desk thought the same of, and of those tracked wallets bought. */
  looks: { name: string; result: LookResult | undefined }[]
  /** How the model that is asked did itself. */
  own: Pick<TrialScore, 'graded' | 'error'> | undefined
}

const pct = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(1)}%`
const tooFew = (count: number) => `not enough data yet (${count} of ${RULES.enoughCoins} coins)`

function measured({ measured: count, avgPct, wonPct }: Omit<GroupRecord, 'label' | 'following'>) {
  return count < RULES.enoughCoins || avgPct === null || wonPct === null
    ? tooFew(count)
    : `${pct(avgPct)} on average after costs, ${Math.round(wonPct)}% won, ${count} coins`
}

/**
 * What the desk has measured itself, for the model to start from. Each number says how many results
 * it rests on. The most important lines come first, because the last ones go when it gets too long.
 */
export function briefingOf({ pool, strategies, groups, looks, own }: BriefingFacts): string {
  const failed =
    pool.failedPct === null
      ? 'none of its trades is finished yet'
      : `${Math.round(pool.failedPct)}% of its last ${pool.trades} trades failed, over ${Math.round(pool.limitPct)}% it is replaced`
  const lines = [
    `The pool trades ${pool.strategy}: ${failed}.`,
    ...groups.map(({ name, record }) => `${name}: ${record ? measured(record) : tooFew(0)}.`),
    ...looks.map(({ name, result }) => {
      const share = upShareOf(result)
      const known = result ? resultsOf(result) : 0
      return share === null
        ? `${name}: not enough data yet (${known} of ${ENOUGH_LOOKS}).`
        : `${name}: ${Math.round(share)}% of ${known} gained 10% before losing 10%.`
    }),
    ...(own
      ? [
          own.error === null || own.graded < RULES.enoughCoins
            ? `Your own answers: ${tooFew(own.graded)}.`
            : `Your own answers: error ${own.error.toFixed(2)} on ${own.graded} coins. Always saying 0.5 scores 0.25, less is better.`,
        ]
      : []),
    ...strategies.map((record) => `${record.strategy}, all coins it wanted: ${measured(record)}.`),
  ]
  const head =
    'What this desk has measured so far. It says how similar cases ended, not how this one will.'
  return lines.reduce(
    (text, line) => (text.length + line.length + 1 > LONGEST_BRIEFING ? text : `${text}\n${line}`),
    head,
  )
}

/** "sonnet" is any Sonnet, so of several versions the newest counts: it is the one that is asked. */
export function ownScore(scores: TrialScore[], model: string): TrialScore | undefined {
  return scores
    .filter((score) => score.model === model || score.model.includes(`-${model}-`))
    .toSorted((left, right) => left.model.localeCompare(right.model, 'en', { numeric: true }))
    .at(-1)
}

/** It stays in use until enough answers show that a model does worse with it. */
export const isBriefingWorse = (score: BriefingScore | null): boolean =>
  score !== null &&
  score.graded >= ENOUGH_BRIEFED &&
  score.withError !== null &&
  score.withoutError !== null &&
  score.withError > score.withoutError

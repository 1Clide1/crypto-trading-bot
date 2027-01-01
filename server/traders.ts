import { RULES } from '../shared/playbook.ts'
import { USUAL_QUESTION, neededOdds } from '../shared/tradeQuestion.ts'
import type { Decision, Settings, TraderRecord, Traders, Tryout } from '../shared/types.ts'
import { surelyBetterBy } from './engine/improve.ts'
import type { LabTrade } from './engine/lab.ts'

const MINUTE = 60_000
/** A model is asked about a coin when a rule wants it, or a little later. */
const ASKED_BEFORE_MS = 3 * MINUTE
const ASKED_AFTER_MS = 30 * MINUTE

const recordOf = (trades: LabTrade[]): TraderRecord => {
  const mean = (values: number[]) =>
    values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
  return {
    trades: trades.length,
    avgPct: mean(trades.map(({ resultPct }) => resultPct)),
    wonPct: mean(trades.map(({ resultPct }) => (resultPct > 0 ? 100 : 0))),
  }
}

/**
 * The bot buys every coin that the rules want. The models would have bought those of them they said
 * yes to. Both are followed without money, on the same coins, with the same stops and costs.
 */
export function tradersOf(
  tryouts: Tryout[],
  decisions: Pick<Decision, 'mint' | 'at' | 'confidence' | 'question'>[],
  { practiceBuys, minConfidence }: Pick<Settings, 'practiceBuys' | 'minConfidence'>,
): Traders {
  // The bar at which the models really buy on paper, before a strategy is proven.
  const bar = practiceBuys ? RULES.practiceConfidence : minConfidence
  const byMint = Map.groupBy(decisions, ({ mint }) => mint)
  const asked = tryouts.flatMap((tryout) => {
    const answer = byMint
      .get(tryout.mint)
      ?.toSorted((left, right) => left.at - right.at)
      .find(
        ({ at, confidence }) =>
          confidence !== null &&
          at >= tryout.at - ASKED_BEFORE_MS &&
          at <= tryout.at + ASKED_AFTER_MS,
      )
    if (!answer || tryout.resultPct === null || tryout.pick) return []
    const needed = neededOdds(bar, answer.question ?? USUAL_QUESTION)
    const trade: LabTrade = {
      ...{ mint: tryout.mint, openedAt: tryout.at, closedAt: tryout.checkedAt ?? tryout.at },
      resultPct: tryout.resultPct,
    }
    return [{ trade, isWanted: answer.confidence! >= needed }]
  })
  const all = asked.map(({ trade }) => trade)
  const wanted = asked.filter(({ isWanted }) => isWanted).map(({ trade }) => trade)
  const known = { bot: recordOf(all), ai: recordOf(wanted), asked: all.length }
  if (wanted.length < RULES.enoughCoins)
    return {
      ...known,
      verdict: 'needs more data',
      why: `The models said yes to ${wanted.length} of the ${RULES.enoughCoins} coins it takes to compare them. Until then the bot is recommended.`,
    }
  const isAiBetter =
    (known.ai.avgPct ?? 0) > (known.bot.avgPct ?? 0) && (surelyBetterBy(wanted, all) ?? 0) > 0
  return isAiBetter
    ? {
        ...known,
        verdict: 'ai',
        why: 'The coins the models said yes to did surely better than all coins the rules want.',
      }
    : {
        ...known,
        verdict: 'bot',
        why: 'It is not proven that the models choose better than the rules, so the bot is recommended. It uses no AI.',
      }
}

import { RULES } from '../shared/playbook.ts'
import { USUAL_QUESTION, neededOdds } from '../shared/tradeQuestion.ts'
import type { Decision, Settings, TraderRecord, Traders, Tryout } from '../shared/types.ts'
import { surelyBetterBy } from './engine/improve.ts'
import type { LabTrade } from './engine/lab.ts'

const MINUTE = 60_000
/** A model is asked about a coin when a rule wants it, or a little later. */
const ASKED_BEFORE_MS = 3 * MINUTE
const ASKED_AFTER_MS = 30 * MINUTE
/** As long as the bot waits with a coin that a model chose. */
const CHOSEN_FOR_MS = 6 * 60 * MINUTE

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
 * The bot buys a coin that the rules want when a model had chosen it out of the feed. Deciding
 * themselves, the models would have bought those they said yes to. All are followed without money, on
 * the same coins, with the same stops and costs.
 */
export function tradersOf(
  tryouts: Tryout[],
  picks: Pick<Tryout, 'mint' | 'at' | 'pick'>[],
  decisions: Pick<Decision, 'mint' | 'at' | 'confidence' | 'question'>[],
  { practiceBuys, minConfidence }: Pick<Settings, 'practiceBuys' | 'minConfidence'>,
): Traders {
  // The bar at which the models really buy on paper, before a strategy is proven.
  const bar = practiceBuys ? RULES.practiceConfidence : minConfidence
  const byMint = Map.groupBy(decisions, ({ mint }) => mint)
  const chosenAt = Map.groupBy(
    picks.filter(({ pick }) => pick),
    ({ mint }) => mint,
  )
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
    const isChosen = (chosenAt.get(tryout.mint) ?? []).some(
      ({ at }) => at >= tryout.at - CHOSEN_FOR_MS && at <= tryout.at + ASKED_BEFORE_MS,
    )
    return [{ trade, isChosen, isWanted: answer.confidence! >= needed }]
  })
  const all = asked.map(({ trade }) => trade)
  const wanted = asked.filter(({ isWanted }) => isWanted).map(({ trade }) => trade)
  const chosen = asked.filter(({ isChosen }) => isChosen).map(({ trade }) => trade)
  const known = {
    ...{ rules: recordOf(all), bot: recordOf(chosen), ai: recordOf(wanted), asked: all.length },
  }
  if (Math.min(wanted.length, chosen.length) < RULES.enoughCoins)
    return {
      ...known,
      verdict: 'needs more data',
      why: `It takes ${RULES.enoughCoins} coins on each side to compare them. So far the bot would have traded ${chosen.length} and the models ${wanted.length}. Until then the bot is recommended, because it needs less usage.`,
    }
  const isAiBetter =
    (known.ai.avgPct ?? 0) > (known.bot.avgPct ?? 0) && (surelyBetterBy(wanted, chosen) ?? 0) > 0
  return isAiBetter
    ? {
        ...known,
        verdict: 'ai',
        why: 'The trades the models decided did surely better than those of the bot.',
      }
    : {
        ...known,
        verdict: 'bot',
        why: 'It is not proven that the models trade better than the bot, so the bot is recommended. It needs less usage.',
      }
}

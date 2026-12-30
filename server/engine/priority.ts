import type { Candidate, RankedCoin, ScoredCandidate, Settings } from '../../shared/types.ts'
import { funnel, preEnrichFacts } from './funnel.ts'
import { scoreCandidate } from './score.ts'
import { signalsFor, strategyById } from './strategies.ts'

const strongest = ({ signals }: Pick<ScoredCandidate, 'signals'>) =>
  signals
    .filter((signal) => signal.enter)
    .toSorted((left, right) => right.strength - left.strength)[0]

/**
 * 0 to 100. A coin a strategy wants to buy now starts at 50, plus up to 30 for its quality and
 * up to 20 for how strong the signal is. Any other coin gets half its quality, so at most 50.
 */
export function priorityOf(scored: Pick<ScoredCandidate, 'score' | 'signals'>): number {
  const signal = strongest(scored)
  return signal ? 50 + scored.score.total * 0.3 + signal.strength * 20 : scored.score.total * 0.5
}

export interface Known {
  /** Coins in an open paper trade. */
  held: ReadonlySet<string>
  /** Coins that were ever bought. They are never bought again. */
  bought: ReadonlySet<string>
  /** Coins the desk is leaving alone for a while. */
  benched: ReadonlySet<string>
}

/** The one feed, best first. Coins that break a size or safety limit are left out. */
export function rankCoins(
  coins: Candidate[],
  settings: Settings,
  { held, bought, benched }: Known,
  now: number,
): RankedCoin[] {
  return coins
    .flatMap((coin): RankedCoin[] => {
      if (preEnrichFacts(coin, settings, now)) return []
      const { survivors, rejections } = funnel([coin], settings, new Set(), now)
      const check = rejections[0]?.check
      if (!survivors.length && check !== 'no-entry' && check !== 'min-score') return []
      const scored = { score: scoreCandidate(coin, settings), signals: signalsFor(coin) }
      const quality = scored.score.total
      const signal = strongest(scored)
      const isWanted = survivors.length > 0 && signal !== undefined
      const last = (why: string): RankedCoin[] => [
        { coin, status: 'done', isWanted, priority: quality * 0.1, why },
      ]
      if (held.has(coin.mint)) return last('In an open paper trade')
      if (bought.has(coin.mint)) return last('Already traded once')
      if (isWanted)
        return benched.has(coin.mint)
          ? last('Recently turned down')
          : [
              {
                coin,
                status: 'ready',
                isWanted,
                priority: priorityOf(scored),
                why: `${strategyById(signal.strategy).name}: ${signal.reason}`,
              },
            ]
      return [
        {
          coin,
          status: 'waiting',
          isWanted,
          priority: quality * 0.5,
          why:
            check === 'min-score'
              ? `Quality ${Math.round(quality)}, needs ${settings.minScore}`
              : 'Good quality, but no strategy wants to buy yet',
        },
      ]
    })
    .toSorted((left, right) => right.priority - left.priority)
}

import {
  JOIN_MCAP_USD,
  MIN_MCAP_USD,
  SMALL_LIQUIDITY_USD,
  accessOf,
  capGroupOf,
  listedOn,
} from '../../shared/coinRules.ts'
import { paysHolders } from '../../shared/market.ts'
import { FOCUS_GROUPS, TRAITS } from '../../shared/playbook.ts'
import type {
  Candidate,
  FeedPlan,
  RankedCoin,
  Score,
  ScoredCandidate,
  Settings,
} from '../../shared/types.ts'
import { funnel, preEnrichFacts, shownFacts } from './funnel.ts'
import { scoreCandidate } from './score.ts'
import { fitPctOf, isCloseEnough, signalsFor, strategyById } from './strategies.ts'

const NO_PLAN: FeedPlan = { style: 'any', prefer: [], launchpad: null }
/** Points for coming from the launchpad the agents ask for. */
const LAUNCHPAD_POINTS = 10
/** Points for every exchange that lists a coin: until the results say otherwise, it draws attention. */
const LISTING_POINTS = 2
const MOST_LISTING_POINTS = 10
/** Points for a coin whose project really pays its holders back. Also until results say otherwise. */
const GIVES_BACK_POINTS = 5
/** Points for every person on the wallet list who bought it and still holds it. A clue, so not many. */
const WALLET_POINTS = 3
const MOST_WALLET_POINTS = 9
function walletPoints({ wallets }: Candidate): number {
  if (!wallets) return 0
  // Well-known traders can sell to the people who follow them.
  return wallets.selling > wallets.holding
    ? 0
    : // Somebody who was found to make money counts twice.
      Math.min(MOST_WALLET_POINTS, (wallets.holding + wallets.confirmed) * WALLET_POINTS)
}
/** Points for a size that day trading looks at first. */
const FOCUS_POINTS = 5
/** How much more a trait counts when the agents ask for it. */
const PREFERRED_WEIGHT = 3

/** The quality score with the traits the agents asked for counting extra. Only for the order. */
function qualityFor({ total, parts }: Score, { prefer }: FeedPlan): number {
  const preferred = new Set(prefer.flatMap((trait) => TRAITS[trait].parts))
  if (!preferred.size || !parts.length) return total
  const weighted = (field: 'points' | 'max') =>
    parts.reduce(
      (sum, part) => sum + part[field] * (preferred.has(part.key) ? PREFERRED_WEIGHT : 1),
      0,
    )
  return (weighted('points') / weighted('max')) * 100
}

/** The signal of the strategy the agents look for, otherwise the strongest one. */
function bestSignal({ signals }: Pick<ScoredCandidate, 'signals'>, { style }: FeedPlan) {
  const wanting = signals
    .filter((signal) => signal.enter)
    .toSorted((left, right) => right.strength - left.strength)
  return wanting.find((signal) => signal.strategy === style) ?? wanting[0]
}

/**
 * 0 to 100. A coin a strategy wants to buy now starts at 50, plus up to 30 for its quality and
 * up to 20 for how strong the signal is. Any other coin gets half its quality, so at most 50.
 * While the agents look for one strategy, coins only the others want get at most 50 too.
 */
export function priorityOf(scored: ScoredCandidate, plan: FeedPlan = NO_PLAN): number {
  const { launchpad, mcapUsd } = scored.candidate
  const group = capGroupOf(mcapUsd)
  const extra =
    (launchpad !== null && launchpad === plan.launchpad ? LAUNCHPAD_POINTS : 0) +
    (group && FOCUS_GROUPS.includes(group) ? FOCUS_POINTS : 0) +
    (paysHolders(scored.candidate) ? GIVES_BACK_POINTS : 0) +
    walletPoints(scored.candidate) +
    Math.min(MOST_LISTING_POINTS, (listedOn(scored.candidate)?.length ?? 0) * LISTING_POINTS)
  const quality = qualityFor(scored.score, plan)
  const signal = bestSignal(scored, plan)
  if (!signal) return Math.min(50, quality * 0.5 + extra)
  const earned = quality * 0.3 + signal.strength * 20
  return plan.style === 'any' || plan.style === signal.strategy
    ? Math.min(100, 50 + earned + extra)
    : Math.min(50, earned + extra)
}

export interface Known {
  /** Coins in an open paper trade. */
  held: ReadonlySet<string>
  /** Coins that were ever bought. They are never bought again. */
  bought: ReadonlySet<string>
  /** Coins the desk is leaving alone for a while. */
  benched: ReadonlySet<string>
  /** Coins on screen now. They stay until they fall under the minimum; others join a little above it. */
  shown?: ReadonlySet<string>
}

/** Only to look at, below all others. */
const smallRow = (coin: Candidate, settings: Settings, isTest: boolean): RankedCoin => ({
  coin,
  status: 'small',
  wantedBy: [],
  isTest,
  fitPct: 0,
  priority: scoreCandidate(coin, settings).total * 0.1,
  why:
    coin.mcapUsd < MIN_MCAP_USD
      ? 'Under $1M: only shown, never bought'
      : 'Just over $1M: joins the coins above when it stays there',
})

/** The one feed, best first. Coins that break a size or safety limit are left out. */
export function rankCoins(
  coins: Candidate[],
  settings: Settings,
  { held, bought, benched, shown }: Known,
  now: number,
  plan: FeedPlan = NO_PLAN,
  excluded?: (coin: Candidate, reason: string) => void,
): RankedCoin[] {
  return coins
    .flatMap((coin): RankedCoin[] => {
      const isTest = accessOf(coin, settings) === 'test'
      const isJoining = shown !== undefined && !shown.has(coin.mint)
      const omit = (reason: string): RankedCoin[] => {
        excluded?.(coin, reason)
        return []
      }
      if (coin.mcapUsd < (isJoining ? JOIN_MCAP_USD : MIN_MCAP_USD)) {
        const problem = shownFacts(coin, settings, now)
        if (problem) return omit(problem.detail)
        return coin.liquidityUsd >= SMALL_LIQUIDITY_USD
          ? [smallRow(coin, settings, isTest)]
          : omit('Too little liquidity')
      }
      const facts = preEnrichFacts(coin, settings, now)
      if (facts) return omit(facts.detail)
      const { survivors, rejections } = funnel([coin], settings, new Set(), now)
      const check = rejections[0]?.check
      if (!survivors.length && check !== 'no-entry' && check !== 'min-score')
        return omit(rejections[0]?.detail ?? 'Did not pass the feed rules')
      const scored = {
        candidate: coin,
        score: scoreCandidate(coin, settings),
        signals: signalsFor(coin),
      }
      const quality = scored.score.total
      const anyFitPct = fitPctOf(scored, settings, 'any')
      const fitPct = fitPctOf(scored, settings, plan.style)
      const signal = survivors.length && anyFitPct === 100 ? bestSignal(scored, plan) : undefined
      const wantedBy = signal
        ? scored.signals.filter(({ enter }) => enter).map(({ strategy }) => strategy)
        : []
      const isForAnother =
        plan.style !== 'any' && !wantedBy.some((strategy) => strategy === plan.style)
      const last = (why: string): RankedCoin[] => [
        { coin, status: 'done', wantedBy, isTest, fitPct, priority: quality * 0.1, why },
      ]
      if (held.has(coin.mint)) return last('In an open paper trade')
      if (bought.has(coin.mint)) return last('Already traded once')
      if (signal)
        return benched.has(coin.mint)
          ? last('Recently turned down')
          : [
              {
                coin,
                // Another strategy may want it, but only the one in charge can buy.
                status: isForAnother ? 'waiting' : 'ready',
                wantedBy,
                isTest,
                fitPct,
                priority: priorityOf(scored, plan),
                why: isForAnother
                  ? `Only ${strategyById(signal.strategy).name} wants it: ${signal.reason}`
                  : `${strategyById(signal.strategy).name}: ${signal.reason}`,
              },
            ]
      const waiting = priorityOf({ ...scored, signals: [] }, plan)
      if (survivors.length && isCloseEnough(fitPct))
        return benched.has(coin.mint)
          ? last('Recently turned down')
          : [
              {
                ...{ coin, status: 'close', wantedBy, isTest, fitPct },
                // Between the coins that wait and those that are ready, and higher the closer it is.
                priority: Math.max(waiting, 50) * (fitPct / 100),
                why: `Meets ${fitPct}% of what ${plan.style === 'any' ? 'a strategy' : strategyById(plan.style).name} asks, quality ${Math.round(quality)}`,
              },
            ]
      return [
        {
          coin,
          status: 'waiting',
          wantedBy,
          isTest,
          fitPct,
          priority: Math.min(waiting, isCloseEnough(anyFitPct) ? waiting : 42),
          why:
            quality < settings.minScore
              ? `Quality ${Math.round(quality)} of the ${settings.minScore} it needs${fitPct ? `, ${fitPct}% of all rules met` : ''}`
              : fitPct
                ? `Good quality, but only ${fitPct}% of what a strategy asks`
                : 'Good quality, but nothing a strategy looks for',
        },
      ]
    })
    .toSorted(
      (left, right) =>
        Number(left.status === 'small') - Number(right.status === 'small') ||
        right.priority - left.priority,
    )
}

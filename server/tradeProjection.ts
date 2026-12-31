import { RULES } from '../shared/playbook.ts'
import type { Candidate, StrategyInfo, TradeProjection, Tryout } from '../shared/types.ts'
import { nameOfLaunchpad } from '../shared/launchpads.ts'
import { bandOf } from './tryouts.ts'

/** An average has to be this many of its own errors lower before it is called lower: 19 in 20 sure. */
const CLEARLY = 1.64

const mean = (values: number[]) => values.reduce((total, value) => total + value, 0) / values.length
/** The value that this share of the others lies under. */
function shareAt(sorted: number[], share: number): number {
  const place = (sorted.length - 1) * share
  const [below, above] = [sorted[Math.floor(place)]!, sorted[Math.ceil(place)]!]
  return below + (above - below) * (place - Math.floor(place))
}

/**
 * What became of similar coins the strategy wanted, with its own stop, targets and costs. The most
 * similar group with enough coins counts. null: there are too few of any kind. No model guesses.
 */
export function projectTrade(
  { id, exit }: Pick<StrategyInfo, 'id' | 'exit'>,
  coin: Pick<Candidate, 'launchpadId' | 'bundledPct'>,
  followed: Tryout[],
): TradeProjection | null {
  const own = followed.filter(({ strategy, resultPct }) => strategy === id && resultPct !== null)
  const { launchpadId } = coin
  const band = bandOf(coin.bundledPct)
  // Older records hold the label of Jupiter instead of the id, and the name is the same for both.
  const isPad = ({ launchpad }: Tryout) =>
    launchpadId !== null &&
    !!launchpad &&
    nameOfLaunchpad(launchpad) === nameOfLaunchpad(launchpadId)
  const isBand = ({ bundledPct }: Tryout) =>
    band !== 'unknown' && bandOf(bundledPct ?? null) === band
  const pad = launchpadId === null ? '' : `from ${nameOfLaunchpad(launchpadId)}`
  const held = `with ${band} held by linked wallets`
  const groups = [
    { alike: `${pad}, ${held}`, coins: own.filter((past) => isPad(past) && isBand(past)) },
    { alike: pad, coins: own.filter(isPad) },
    { alike: held, coins: own.filter(isBand) },
    { alike: 'of every kind', coins: own },
  ]
  const group = groups.find(({ coins }) => coins.length >= RULES.enoughCoins)
  if (!group) return null
  const results = group.coins
    .map(({ resultPct }) => resultPct!)
    .toSorted((left, right) => left - right)
  const targetPct = Math.min(...exit.takeProfits.map(({ atPct }) => atPct))
  const paths = group.coins.flatMap(({ peakPct, endPct }) =>
    typeof peakPct === 'number' && typeof endPct === 'number' ? [peakPct] : [],
  )
  const middlePct = mean(results)
  return {
    targetPct,
    targetFirstPct:
      paths.length < RULES.enoughCoins
        ? null
        : (paths.filter((peak) => peak >= targetPct).length / paths.length) * 100,
    // One huge winner can lift the average above nine in ten of the others.
    lowPct: Math.min(middlePct, shareAt(results, 0.1)),
    middlePct,
    highPct: Math.max(middlePct, shareAt(results, 0.9)),
    basedOn: results.length,
    alike: group.alike,
  }
}

/** Why a coin should be left alone, going by coins like it. null: nothing speaks against it. */
export function projectedTooLow(
  projection: TradeProjection | null,
  strategy: Pick<StrategyInfo, 'id'>,
  followed: Tryout[],
  isProven: boolean,
): string | null {
  if (!projection) return null
  const { middlePct, alike, basedOn } = projection
  const about = `${basedOn} coins ${alike} made ${middlePct.toFixed(1)}% on average`
  if (isProven)
    return middlePct < RULES.provenResultPct
      ? `Not bought. ${about}, and it takes at least ${RULES.provenResultPct}%.`
      : null
  const results = followed.flatMap(({ strategy: own, resultPct }) =>
    own === strategy.id && resultPct !== null ? [resultPct] : [],
  )
  const usual = mean(results)
  const spread = Math.sqrt(mean(results.map((result) => (result - usual) ** 2)))
  return middlePct + (CLEARLY * spread) / Math.sqrt(basedOn) < usual
    ? `Not bought. ${about}, clearly less than the ${usual.toFixed(1)}% this strategy usually makes.`
    : null
}

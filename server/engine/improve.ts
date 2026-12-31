import type { ExitPlan, TradeStyle } from '../../shared/types.ts'
import { looksAhead, randomFrom, replay } from './lab.ts'
import type { Entry, LabStrategy, LabTrade, Options, Period, Series } from './lab.ts'

const DAY_MINUTES = 24 * 60
const LONGEST_MINUTES: Record<TradeStyle, number> = {
  ...{ day: DAY_MINUTES, swing: 30 * DAY_MINUTES, hold: 365 * DAY_MINUTES },
}
const SMALLEST_PCT = 1

/** One change to when a strategy sells. */
export interface ExitIdea {
  label: string
  exit: ExitPlan
}
const rounded = (value: number) => Math.round(value * 10) / 10
const inDays = (minutes: number) =>
  minutes >= DAY_MINUTES ? `${rounded(minutes / DAY_MINUTES)} days` : `${minutes} minutes`

/**
 * Every single step from the way a strategy sells now. A stop never gets wider than the one its
 * author gave it, because that would raise the risk instead of improving the idea.
 *
 * How closely it follows the price is left alone. A candle does not say whether its high or its low
 * came first, and the replay takes the high, so a wider distance looks better than it really is.
 */
export function exitIdeas(now: ExitPlan, original: ExitPlan, style: TradeStyle): ExitIdea[] {
  const { stopPct, takeProfits, maxHoldMinutes } = now
  const stops = [0.7, 1.4]
    .map((times) => rounded(Math.min(original.stopPct, stopPct * times)))
    .map((next) => ({
      label: `a stop at ${next}% instead of ${stopPct}%`,
      exit: { ...now, stopPct: next },
    }))
  const targets = takeProfits.length
    ? [0.7, 1.4].map((times) => {
        const next = takeProfits.map((own) => ({ ...own, atPct: rounded(own.atPct * times) }))
        const say = (list: typeof next) => list.map(({ atPct }) => `${atPct}%`).join(', ')
        return {
          label: `targets at ${say(next)} instead of ${say(takeProfits)}`,
          exit: { ...now, takeProfits: next },
        }
      })
    : []
  const times = [0.5, 2]
    .map((share) => Math.min(LONGEST_MINUTES[style], Math.round(maxHoldMinutes * share)))
    .map((next) => ({
      label: `holding for ${inDays(next)} at most instead of ${inDays(maxHoldMinutes)}`,
      exit: { ...now, maxHoldMinutes: next },
    }))
  const isReal = ({ exit }: ExitIdea) =>
    JSON.stringify(exit) !== JSON.stringify(now) &&
    Math.min(exit.stopPct, ...exit.takeProfits.map(({ atPct }) => atPct)) >= SMALLEST_PCT
  return [...stops, ...targets, ...times].filter(isReal)
}

/** Remembers what a rule said, because ideas about selling ask about the same candles again. */
export function remembered(rule: Entry): Entry {
  const known = new WeakMap<object, Map<number, boolean>>()
  return (bars, index) => {
    const own = known.get(bars) ?? new Map<number, boolean>()
    known.set(bars, own)
    const answer = own.get(index) ?? rule(bars, index)
    own.set(index, answer)
    return answer
  }
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
const averageOf = (trades: LabTrade[]) => mean(trades.map(({ resultPct }) => resultPct))
/** So many draws have to lie beyond the limit, or the limit itself would be luck. */
const BEYOND = 50
const MOST_DRAWS = 40_000
/**
 * How often luck may pass. All ideas for one strategy are decided on the same prices, so each gets
 * less room than the one before. Together they stay under 5%, however many there are.
 */
export const luckFor = (tried: number): number => 0.05 / (tried * (tried + 1))

/** How much better the new results surely are, drawing whole coins. null: nothing to compare. */
export function surelyBetterBy(next: LabTrade[], now: LabTrade[], tried = 1): number | null {
  const sums = new Map<string, { after: number; afters: number; before: number; befores: number }>()
  const sumOf = (mint: string) => {
    const own = sums.get(mint) ?? { after: 0, afters: 0, before: 0, befores: 0 }
    sums.set(mint, own)
    return own
  }
  for (const { mint, resultPct } of next) {
    const own = sumOf(mint)
    own.after += resultPct
    own.afters++
  }
  for (const { mint, resultPct } of now) {
    const own = sumOf(mint)
    own.before += resultPct
    own.befores++
  }
  const coins = [...sums.values()]
  if (coins.length < 2) return null
  const luck = luckFor(tried)
  const draws = Math.min(MOST_DRAWS, Math.ceil(BEYOND / luck))
  const random = randomFrom(1)
  const gains = Array.from({ length: draws }, () => {
    const total = { after: 0, afters: 0, before: 0, befores: 0 }
    for (const own of coins.map(() => coins[Math.floor(random() * coins.length)]!)) {
      total.after += own.after
      total.afters += own.afters
      total.before += own.before
      total.befores += own.befores
    }
    return total.afters && total.befores
      ? total.after / total.afters - total.before / total.befores
      : 0
  }).toSorted((left, right) => left - right)
  return gains[Math.floor(draws * luck)]!
}

export interface Attempt extends ExitIdea {
  isBetter: boolean
  why: string
  /** On the prices nobody looked at while choosing. */
  averagePct: number | null
  beforePct: number | null
  trades: number
}
interface Trial {
  now: LabStrategy
  ideas: ExitIdea[]
  series: Series[]
  options: Options
  first: Period
  second: Period
  /** Trades it needs in the first and in the second period. */
  needed: [number, number]
  /** How many ideas this strategy had before. */
  triedBefore: number
}
/**
 * Picks the one idea that did best on the older prices, and lets newer ones decide. Only that one is
 * ever shown the newer prices. null: there are too few trades, or no idea did better.
 */
export function tryOne({
  now,
  ideas,
  series,
  options,
  first,
  second,
  needed,
  triedBefore,
}: Trial): Attempt | null {
  const strategy = { ...now, wants: remembered(now.wants) }
  const run = (exit: ExitPlan, period: Period) =>
    replay({ ...strategy, exit }, series, { ...options, period })
  const before = [run(now.exit, first), run(now.exit, second)] as const
  if (before[0].length < needed[0] || before[1].length < needed[1]) return null
  const best = ideas
    .map((idea) => ({ idea, trades: run(idea.exit, first) }))
    .filter(({ trades }) => trades.length >= needed[0])
    // Only counted, not looked at. An idea with too few trades there gets its turn later.
    .filter(({ idea }) => run(idea.exit, second).length >= needed[1])
    .toSorted((left, right) => averageOf(right.trades) - averageOf(left.trades))[0]
  if (!best || averageOf(best.trades) <= averageOf(before[0]) || looksAhead(now, series))
    return null
  const after = run(best.idea.exit, second)
  const known = {
    ...{ ...best.idea, trades: after.length, beforePct: averageOf(before[1]) },
    averagePct: averageOf(after),
  }
  const tried = triedBefore + 1
  const gain = surelyBetterBy(after, before[1], tried)
  if (known.averagePct <= known.beforePct)
    return {
      ...known,
      isBetter: false,
      why: 'It did better on older prices, but not on newer ones.',
    }
  return (gain ?? 0) > 0
    ? {
        ...known,
        isBetter: true,
        why: `Better on older and on newer prices, ${(100 * (1 - luckFor(tried))).toFixed(1)}% sure.`,
      }
    : { ...known, isBetter: false, why: 'It did better on newer prices too, but that may be luck.' }
}

/** Whether a change that was kept did worse than what it replaced, on prices from after it began. */
export function isRegretted(after: LabTrade[], before: LabTrade[], needed: number): boolean {
  if (after.length < needed || before.length < needed) return false
  return averageOf(after) <= averageOf(before)
}

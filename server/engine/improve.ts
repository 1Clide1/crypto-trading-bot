import type { ExitPlan, TradeStyle } from '../../shared/types.ts'
import { fixedLook, groupings, looksAhead, randomFrom, replay, shareOf, widened } from './lab.ts'
import type { Entry, LabStrategy, LabTrade, Options, Period, Series } from './lab.ts'

const DAY_MINUTES = 24 * 60
const LONGEST_MINUTES: Record<TradeStyle, number> = {
  ...{ day: DAY_MINUTES, swing: 30 * DAY_MINUTES, hold: 365 * DAY_MINUTES },
}
const SMALLEST_PCT = 1
const LARGEST_TARGET_PCT = 1_000
const SHORTEST_MINUTES = 5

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
  const steps: ExitPlan[] = [
    ...[0.7, 1.4].flatMap((times) => [
      { ...now, stopPct: rounded(Math.min(original.stopPct, stopPct * times)) },
      {
        ...now,
        takeProfits: takeProfits.map((own) => ({ ...own, atPct: rounded(own.atPct * times) })),
      },
    ]),
    ...[0.5, 2].map((times) => ({
      ...now,
      maxHoldMinutes: Math.min(LONGEST_MINUTES[style], Math.round(maxHoldMinutes * times)),
    })),
  ]
  return steps.flatMap((exit) => {
    const label = describeStep(now, original, style, exit)
    return label === null ? [] : [{ label, exit }]
  })
}

const targetsOf = ({ takeProfits }: ExitPlan) =>
  takeProfits.map(({ atPct }) => `${atPct}%`).join(', ')
/** What an idea changes, in words. null: nothing, several things at once, or something that may not change. */
export function describeStep(
  now: ExitPlan,
  original: ExitPlan,
  style: TradeStyle,
  next: ExitPlan,
): string | null {
  const isChanged = (part: keyof ExitPlan) =>
    JSON.stringify(now[part]) !== JSON.stringify(next[part])
  const parts = (['stopPct', 'takeProfits', 'trail', 'maxHoldMinutes'] as const).filter(isChanged)
  if (parts.length !== 1) return null
  const targets = next.takeProfits.map(({ atPct }) => atPct)
  switch (parts[0]!) {
    case 'stopPct':
      return next.stopPct >= SMALLEST_PCT && next.stopPct <= original.stopPct
        ? `a stop at ${next.stopPct}% instead of ${now.stopPct}%`
        : null
    case 'takeProfits':
      return targets.length === now.takeProfits.length &&
        next.takeProfits.every(
          ({ sellFraction }, index) => sellFraction === now.takeProfits[index]!.sellFraction,
        ) &&
        targets.every((target, index) => target > (targets[index - 1] ?? SMALLEST_PCT - 0.001)) &&
        targets.at(-1)! <= LARGEST_TARGET_PCT
        ? `targets at ${targetsOf(next)} instead of ${targetsOf(now)}`
        : null
    case 'maxHoldMinutes':
      return next.maxHoldMinutes >= SHORTEST_MINUTES &&
        next.maxHoldMinutes <= LONGEST_MINUTES[style]
        ? `holding for ${inDays(next.maxHoldMinutes)} at most instead of ${inDays(now.maxHoldMinutes)}`
        : null
    case 'trail':
      return null
  }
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
const MOST_DRAWS = 500_000
/** With fewer draws beyond the limit than this, nobody can say how sure it is. */
const LEAST_BEYOND = 10
/**
 * How often luck may pass. All ideas for one strategy are decided on the same prices, so each gets
 * less room than the one before. Together they stay under 5%, however many there are.
 */
export const luckFor = (tried: number): number => 0.05 * shareOf(tried)

/** How much better the new results surely are, drawing whole coins and whole days. null: nobody can tell. */
export function surelyBetterBy(next: LabTrade[], now: LabTrade[], tried = 1): number | null {
  const limits = groupings([...next, ...now]).map((groupOf) => limitBy(next, now, tried, groupOf))
  return limits.some((limit) => limit === null) ? null : Math.min(...limits.map((limit) => limit!))
}
function limitBy(
  next: LabTrade[],
  now: LabTrade[],
  tried: number,
  groupOf: (trade: LabTrade) => string,
): number | null {
  const sums = new Map<string, { after: number; afters: number; before: number; befores: number }>()
  const sumOf = (trade: LabTrade) => {
    const group = groupOf(trade)
    const own = sums.get(group) ?? { after: 0, afters: 0, before: 0, befores: 0 }
    sums.set(group, own)
    return own
  }
  for (const trade of next) {
    const own = sumOf(trade)
    own.after += trade.resultPct
    own.afters++
  }
  for (const trade of now) {
    const own = sumOf(trade)
    own.before += trade.resultPct
    own.befores++
  }
  const coins = [...sums.values()]
  if (coins.length < 2) return null
  const luck = luckFor(tried)
  const draws = Math.min(MOST_DRAWS, Math.ceil(BEYOND / luck))
  if (draws * luck < LEAST_BEYOND) return null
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
  return widened(averageOf(next) - averageOf(now), gains[Math.floor(draws * luck)]!, coins.length)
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
        // Rounded down, because nothing here is ever 100% sure.
        why: `Better on older and on newer prices, ${(Math.floor(1_000 * (1 - luckFor(tried))) / 10).toFixed(1)}% sure.`,
      }
    : { ...known, isBetter: false, why: 'It did better on newer prices too, but that may be luck.' }
}

function lastLook(after: LabTrade[], before: LabTrade[], needed: number) {
  const seen = fixedLook(Math.min(after.length, before.length), needed)
  if (!seen) return null
  const { size, look } = seen
  const endOf = (trades: LabTrade[]) =>
    trades.map(({ closedAt }) => closedAt).toSorted((left, right) => left - right)[size - 1]!
  const until = Math.max(endOf(after), endOf(before))
  const upTo = (trades: LabTrade[]) => trades.filter(({ closedAt }) => closedAt <= until)
  return { after: upTo(after), before: upTo(before), look }
}

/** Whether a change did worse than what it replaced, on prices from after it began. */
export function isRegretted(after: LabTrade[], before: LabTrade[], needed: number): boolean {
  const seen = lastLook(after, before, needed)
  return seen !== null && averageOf(seen.after) < averageOf(seen.before)
}

/**
 * Whether it makes money, and surely more than the other, on prices nobody had when it was found.
 * Each look gets less room for luck than the one before, so all of them together stay under 5%.
 */
export function isProvenBetter(after: LabTrade[], before: LabTrade[], needed: number): boolean {
  const seen = lastLook(after, before, needed)
  if (!seen || averageOf(seen.after) <= 0) return false
  return (surelyBetterBy(seen.after, seen.before, seen.look) ?? 0) > 0
}

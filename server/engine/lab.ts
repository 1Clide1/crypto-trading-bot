import type { ExitPlan } from '../../shared/types.ts'
import { replayGap } from './candles.ts'
import type { CandleBar } from './candles.ts'

/** The candles of one coin, oldest first. */
export interface Series {
  mint: string
  bars: CandleBar[]
}
/** Whether to buy after the candle at `index` has ended. It may only use candles up to that one. */
export type Entry = (bars: readonly CandleBar[], index: number) => boolean
export interface LabStrategy {
  name: string
  wants: Entry
  exit: ExitPlan
  /** When a coin may be bought at all. Random buying keeps to it too. */
  may?: Entry
  /** Sells at the start of the next candle, when neither the stop nor a target came first. */
  leaves?: Entry
}
export interface LabTrade {
  mint: string
  openedAt: number
  closedAt: number
  /** After costs. */
  resultPct: number
}
export interface Period {
  from: number
  to: number
}
export interface Options {
  /** What buying and selling again costs together. */
  costPct: number
  /** Day trades buy a coin once. Longer ones may come back after they sold it. */
  isOnce: boolean
  period?: Period
  /** The least share of winning trades, in percent. Missing: only the profit counts. */
  leastWonPct?: number
  /** How sure it has to be, in percent, that the average trade makes money. Missing: 95. */
  surePct?: number
}

const EVER: Period = { from: -Infinity, to: Infinity }
const MINUTE = 60_000

function tradeFrom(
  { mint, bars }: Series,
  index: number,
  { exit, leaves }: LabStrategy,
  { costPct, period = EVER }: Options,
): LabTrade | null {
  const entry = bars[index]
  // Nothing after the period may have a say, or a later test would no longer be new.
  const allowed = bars.slice(index).filter(({ t: at }) => at < period.to)
  const left = leaves ? allowed.findIndex((_bar, held) => leaves(bars, index + held)) : -1
  const leaving = left === -1 ? undefined : allowed[left + 1]
  const path = leaving ? allowed.slice(0, left + 1) : allowed
  const last = path.at(-1)
  if (!entry || !last) return null
  const { hits, remainingFraction } = replayGap(
    {
      entryPrice: entry.o,
      peakPrice: entry.o,
      openedAt: entry.t,
      stopPrice: entry.o * (1 - exit.stopPct / 100),
      targets: exit.takeProfits.map(({ atPct, sellFraction }) => ({
        ...{ price: entry.o * (1 + atPct / 100), fraction: sellFraction },
      })),
      trail: exit.trail,
      timeLimitMs: exit.maxHoldMinutes * MINUTE,
    },
    path,
  )
  const sold = hits.reduce((total, { price, fraction }) => total + price * fraction, 0)
  // What is still open when the candles end is worth its last price.
  const value = sold + remainingFraction * (leaving?.o ?? last.c)
  return {
    mint,
    openedAt: entry.t,
    closedAt: remainingFraction > 0 ? (leaving ?? last).t : hits.at(-1)!.at,
    resultPct: Math.max(-100, (value / entry.o - 1) * 100 - costPct),
  }
}

const isWanted = ({ wants, may }: LabStrategy, bars: readonly CandleBar[], index: number) =>
  (may?.(bars, index) ?? true) && wants(bars, index)

/** Buys at the start of the candle after the one that gave the signal, never at a price it saw. */
export function replay(strategy: LabStrategy, series: Series[], options: Options): LabTrade[] {
  const { from, to } = options.period ?? EVER
  return series.flatMap((own) => {
    const trades: LabTrade[] = []
    for (const [index, bar] of own.bars.entries()) {
      const next = own.bars[index + 1]
      const isFree = bar.t > (trades.at(-1)?.closedAt ?? -Infinity)
      if (!next || !isFree || bar.t < from || next.t >= to) continue
      if (!isWanted(strategy, own.bars, index)) continue
      const trade = tradeFrom(own, index + 1, strategy, options)
      if (trade) trades.push(trade)
      if (options.isOnce) break
    }
    return trades
  })
}

const PLACES_CHECKED = 200
/**
 * Finds a strategy that uses what comes later: its answer changes once the later candles are gone.
 * Checked at 200 places in every coin, spread evenly.
 */
export function looksAhead({ wants, may, leaves }: LabStrategy, series: Series[]): boolean {
  return series.some(({ bars }) => {
    const step = Math.ceil(bars.length / PLACES_CHECKED)
    return bars.some(
      (_bar, index) =>
        index % step === 0 &&
        [wants, may, leaves].some(
          (rule) => rule?.(bars, index) !== rule?.(bars.slice(0, index + 1), index),
        ),
    )
  })
}

/** The same row of numbers for the same start, so a test can be repeated exactly. */
export function randomFrom(seed: number): () => number {
  const state = { value: seed >>> 0 }
  return () => {
    state.value = (state.value + 0x6d2b79f5) >>> 0
    const first = Math.imul(state.value ^ (state.value >>> 15), state.value | 1)
    const second = (first + Math.imul(first ^ (first >>> 7), first | 61)) ^ first
    return ((second ^ (second >>> 14)) >>> 0) / 2 ** 32
  }
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length

export interface LabResult {
  trades: number
  coins: number
  averagePct: number | null
  wonPct: number | null
  /** The real average is above this 19 times out of 20, or as often as was asked for. */
  surelyAbovePct: number | null
}
const DRAWS = 1_000
const USUAL_SURE_PCT = 95

/**
 * Draws whole coins again and again, because trades in one coin move together. Counting them as
 * apart would make luck look like skill.
 */
export function measure(trades: LabTrade[], seed = 1, surePct: number = USUAL_SURE_PCT): LabResult {
  const byCoin = [...Map.groupBy(trades, ({ mint }) => mint).values()].map((own) =>
    own.map(({ resultPct }) => resultPct),
  )
  const results = byCoin.flat()
  const known = { trades: results.length, coins: byCoin.length }
  if (!results.length) return { ...known, averagePct: null, wonPct: null, surelyAbovePct: null }
  const random = randomFrom(seed)
  const averages = Array.from({ length: DRAWS }, () =>
    mean(byCoin.flatMap(() => byCoin[Math.floor(random() * byCoin.length)]!)),
  ).toSorted((left, right) => left - right)
  return {
    ...known,
    averagePct: mean(results),
    wonPct: (results.filter((result) => result > 0).length / results.length) * 100,
    surelyAbovePct:
      byCoin.length > 1 ? averages[Math.round((DRAWS * (100 - surePct)) / 100)]! : null,
  }
}

/** The same exits and about as many trades, but bought at a random moment. */
export function byChance(
  strategy: LabStrategy,
  series: Series[],
  options: Options,
  seed = 1,
): LabTrade[] {
  const random = randomFrom(seed)
  const count = (rule: Entry) =>
    series.reduce(
      (total, { bars }) => total + bars.filter((_bar, index) => rule(bars, index)).length,
      0,
    )
  const moments = count(strategy.may ?? (() => true))
  const signals = count((bars, index) => isWanted(strategy, bars, index))
  const chance = moments ? signals / moments : 0
  return replay({ ...strategy, wants: () => random() < chance }, series, options)
}

/** What holding something else made at exactly the same times, on average. */
export function insteadPct(trades: LabTrade[], { bars }: Series, costPct: number): number | null {
  const priceAt = (at: number) => bars.findLast(({ t: startedAt }) => startedAt <= at)?.o
  const results = trades.flatMap(({ openedAt, closedAt }) => {
    const [bought, sold] = [priceAt(openedAt), priceAt(closedAt)]
    return bought && sold ? [(sold / bought - 1) * 100 - costPct] : []
  })
  // A comparison over only some of the trades would be a different question.
  return trades.length && results.length === trades.length ? mean(results) : null
}

const monthsOf = (trades: LabTrade[]): Judgement['months'] =>
  [...Map.groupBy(trades, ({ openedAt }) => new Date(openedAt).toISOString().slice(0, 7))]
    .map(([month, own]) => ({
      ...{ month, trades: own.length, averagePct: mean(own.map(({ resultPct }) => resultPct)) },
    }))
    .toSorted((left, right) => left.month.localeCompare(right.month))

export interface Judgement extends LabResult {
  chancePct: number | null
  /** What each thing it is compared with made. */
  insteadPct: Record<string, number | null>
  /** By the month a trade was bought in, oldest first, so one lucky month shows. */
  months: { month: string; trades: number; averagePct: number }[]
  hasPassed: boolean
  /** False with too few trades: then it neither passed nor failed. */
  isKnown: boolean
  why: string
}
/** Passed only with enough trades, a profit that is hardly luck, and more than random buying made. */
export function judge(
  strategy: LabStrategy,
  series: Series[],
  options: Options,
  tradesNeeded: number,
  others: Series[] = [],
): Judgement {
  const trades = replay(strategy, series, options)
  const result = measure(trades, 1, options.surePct)
  const instead = Object.fromEntries(
    others.map((other) => [other.mint, insteadPct(trades, other, options.costPct)]),
  )
  const better = others.find(({ mint }) => (result.averagePct ?? 0) <= (instead[mint] ?? Infinity))
  const chance = measure(byChance(strategy, series, options))
  const problem = looksAhead(strategy, series)
    ? 'It uses prices from after the moment it buys.'
    : result.trades < tradesNeeded
      ? `Only ${result.trades} of the ${tradesNeeded} trades it needs.`
      : (result.averagePct ?? 0) <= 0
        ? 'It loses money after costs.'
        : (result.surelyAbovePct ?? 0) <= 0
          ? 'Its profit may be luck.'
          : (result.wonPct ?? 0) < (options.leastWonPct ?? 0)
            ? `Only ${result.wonPct!.toFixed(0)}% of its trades won, and it needs ${options.leastWonPct}%.`
            : (result.averagePct ?? 0) <= (chance.averagePct ?? -Infinity)
              ? 'Buying at random did as well.'
              : better
                ? `It did not beat holding ${better.mint}.`
                : null
  return {
    ...result,
    chancePct: chance.averagePct,
    insteadPct: instead,
    months: monthsOf(trades),
    hasPassed: problem === null,
    isKnown: result.trades >= tradesNeeded,
    why:
      problem ??
      `It made money after costs, and more than random buying. It is ${options.surePct ?? USUAL_SURE_PCT}% sure that this was not luck.`,
  }
}

/**
 * The oldest three quarters to tune on, the rest unchanged. It ends where the hidden prices begin:
 * counted from today, the second part would move into them day by day until nothing was left of it.
 */
export function stagesOf(from: number, hiddenFrom: number): { first: Period; second: Period } {
  const middle = from + (hiddenFrom - from) * 0.75
  return { first: { from, to: middle }, second: { from: middle, to: hiddenFrom } }
}

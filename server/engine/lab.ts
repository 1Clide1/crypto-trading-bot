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
}
export interface LabTrade {
  mint: string
  openedAt: number
  closedAt: number
  /** After costs. */
  resultPct: number
}
interface Period {
  from: number
  to: number
}
interface Options {
  /** What buying and selling again costs together. */
  costPct: number
  /** Day trades buy a coin once. Longer ones may come back after they sold it. */
  isOnce: boolean
  period?: Period
}

const EVER: Period = { from: -Infinity, to: Infinity }
const MINUTE = 60_000

function tradeFrom(
  { mint, bars }: Series,
  index: number,
  exit: ExitPlan,
  { costPct, period = EVER }: Options,
): LabTrade | null {
  const entry = bars[index]
  // Nothing after the period may have a say, or a later test would no longer be new.
  const path = bars.slice(index).filter(({ t: at }) => at < period.to)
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
  const value = sold + remainingFraction * last.c
  return {
    mint,
    openedAt: entry.t,
    closedAt: remainingFraction > 0 ? last.t : hits.at(-1)!.at,
    resultPct: Math.max(-100, (value / entry.o - 1) * 100 - costPct),
  }
}

/** Buys at the start of the candle after the one that gave the signal, never at a price it saw. */
export function replay(strategy: LabStrategy, series: Series[], options: Options): LabTrade[] {
  const { from, to } = options.period ?? EVER
  return series.flatMap((own) => {
    const trades: LabTrade[] = []
    for (const [index, bar] of own.bars.entries()) {
      const next = own.bars[index + 1]
      const isFree = bar.t > (trades.at(-1)?.closedAt ?? -Infinity)
      if (!next || !isFree || bar.t < from || next.t >= to) continue
      if (!strategy.wants(own.bars, index)) continue
      const trade = tradeFrom(own, index + 1, strategy.exit, options)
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
export function looksAhead({ wants }: LabStrategy, series: Series[]): boolean {
  return series.some(({ bars }) => {
    const step = Math.ceil(bars.length / PLACES_CHECKED)
    return bars.some(
      (_bar, index) =>
        index % step === 0 && wants(bars, index) !== wants(bars.slice(0, index + 1), index),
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
  /** 19 times out of 20 the real average is above this. */
  surelyAbovePct: number | null
}
const DRAWS = 1_000
const UNSURE = 0.05

/**
 * Draws whole coins again and again, because trades in one coin move together. Counting them as
 * apart would make luck look like skill.
 */
export function measure(trades: LabTrade[], seed = 1): LabResult {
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
    surelyAbovePct: byCoin.length > 1 ? averages[Math.floor(DRAWS * UNSURE)]! : null,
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
  const signals = series.reduce(
    (total, { bars }) => total + bars.filter((_bar, index) => strategy.wants(bars, index)).length,
    0,
  )
  const candles = series.reduce((total, { bars }) => total + bars.length, 0)
  const chance = candles ? signals / candles : 0
  return replay({ ...strategy, wants: () => random() < chance }, series, options)
}

export interface Judgement extends LabResult {
  chancePct: number | null
  hasPassed: boolean
  why: string
}
/** Passed only with enough trades, a profit that is hardly luck, and more than random buying made. */
export function judge(
  strategy: LabStrategy,
  series: Series[],
  options: Options,
  tradesNeeded: number,
): Judgement {
  const result = measure(replay(strategy, series, options))
  const chance = measure(byChance(strategy, series, options))
  const problem = looksAhead(strategy, series)
    ? 'It uses prices from after the moment it buys.'
    : result.trades < tradesNeeded
      ? `Only ${result.trades} of the ${tradesNeeded} trades it needs.`
      : (result.averagePct ?? 0) <= 0
        ? 'It loses money after costs.'
        : (result.surelyAbovePct ?? 0) <= 0
          ? 'Its profit may be luck.'
          : (result.averagePct ?? 0) <= (chance.averagePct ?? -Infinity)
            ? 'Buying at random did as well.'
            : null
  return {
    ...result,
    chancePct: chance.averagePct,
    hasPassed: problem === null,
    why: problem ?? 'It made money after costs, more than random buying, and hardly by luck.',
  }
}

/** Oldest 60% to tune on, the next 20% unchanged. The newest 20% is kept back for the blind test. */
export function stagesOf(from: number, to: number): { first: Period; second: Period } {
  const at = (share: number) => from + (to - from) * share
  return { first: { from, to: at(0.6) }, second: { from: at(0.6), to: at(0.8) } }
}

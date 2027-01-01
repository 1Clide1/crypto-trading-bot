import type { ExitPlan } from '../../shared/types.ts'
import { replayGap } from './candles.ts'
import type { CandleBar } from './candles.ts'

/** The candles of one coin, oldest first. */
export interface Series {
  mint: string
  bars: CandleBar[]
  supplyChanged?: boolean
  /** Up to when its candles were read. Missing: as far as those of any other coin. */
  readUntil?: number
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
  /** Future tests have no fixed end at which to liquidate open trades. */
  futureMinutes?: number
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
  { costPct, period = EVER, futureMinutes }: Options,
  unfinished: (deadline: number) => void,
): LabTrade | null {
  const entry = bars[index]
  if (!entry) return null
  // Nothing after the period may have a say, or a later test would no longer be new.
  const allowed = bars.slice(index).filter(({ t: at }) => at < period.to)
  const left = leaves ? allowed.findIndex((_bar, held) => leaves(bars, index + held)) : -1
  const leaving = left === -1 ? undefined : allowed[left + 1]
  const deadline = entry.t + exit.maxHoldMinutes * MINUTE
  const heldBars = leaving ? allowed.slice(0, left + 1) : allowed
  const path = futureMinutes ? heldBars.filter((bar) => bar.t < deadline) : heldBars
  const last = path.at(-1)
  if (!last) return null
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
      // A single remaining candle cannot tell replayGap how long a bar lasts.
      timeLimitMs: futureMinutes ? null : exit.maxHoldMinutes * MINUTE,
    },
    path,
  )
  const sold = hits.reduce((total, { price, fraction }) => total + price * fraction, 0)
  // Times without a trade have no candle. One from after the deadline proves that the coin lived on.
  const livedOn = allowed.some((bar) => bar.t >= deadline)
  const timedOut = futureMinutes && (livedOn || last.t + futureMinutes * MINUTE >= deadline)
  const sale = futureMinutes && leaving && leaving.t >= deadline ? undefined : leaving
  if (futureMinutes && remainingFraction > 0 && !sale && !timedOut) {
    unfinished(deadline)
    return null
  }
  const value = sold + remainingFraction * (sale?.o ?? last.c)
  return {
    mint,
    openedAt: entry.t,
    closedAt: remainingFraction > 0 ? (sale ?? last).t : hits.at(-1)!.at,
    resultPct: Math.max(-100, (value / entry.o - 1) * 100 - costPct),
  }
}

const isWanted = ({ wants, may }: LabStrategy, bars: readonly CandleBar[], index: number) =>
  (may?.(bars, index) ?? true) && wants(bars, index)

/** Buys at the start of the candle after the one that gave the signal, never at a price it saw. */
export function replay(strategy: LabStrategy, series: Series[], options: Options): LabTrade[] {
  return runTrades(strategy, series, options).finished
}

function runTrades(strategy: LabStrategy, series: Series[], options: Options) {
  const { from, to } = options.period ?? EVER
  const missing: LabTrade[] = []
  const counts = { pending: 0 }
  const marketEnd = options.futureMinutes
    ? series.reduce((latest, own) => Math.max(latest, own.bars.at(-1)?.t ?? -Infinity), -Infinity) +
      options.futureMinutes * MINUTE
    : -Infinity
  const finished = series.flatMap((own) => {
    const trades: LabTrade[] = []
    for (const [index, bar] of own.bars.entries()) {
      const next = own.bars[index + 1]
      const isFree = bar.t > (trades.at(-1)?.closedAt ?? -Infinity)
      if (!next || !isFree || bar.t < from || next.t >= to) continue
      if (!isWanted(strategy, own.bars, index)) continue
      const trade = tradeFrom(own, index + 1, strategy, options, (deadline) => {
        // A coin is read again once a week, so until then nobody knows what became of it.
        if ((own.readUntil ?? marketEnd) < deadline) counts.pending++
        // Coins that disappear may be the worst losses. Stress the verdict at the full
        // stop plus costs without reporting a hypothetical sale as a measured trade.
        else
          missing.push({
            mint: own.mint,
            openedAt: next.t,
            closedAt: deadline,
            resultPct: Math.max(-100, -strategy.exit.stopPct - options.costPct),
          })
      })
      if (trade) trades.push(trade)
      if (!trade || options.isOnce) break
    }
    return trades
  })
  return { finished, missing, pending: counts.pending }
}

/**
 * Both sides enter a checkpoint together, even when one sold earlier. A coin that vanished while only
 * one of them held it counts there as a full stop: left out, holding longer would look too good.
 */
export function pairedReplay(
  strategy: LabStrategy,
  other: ExitPlan,
  series: Series[],
  options: Options & { futureMinutes: number },
): [LabTrade[], LabTrade[]] {
  const entriesOf = (exit: ExitPlan) => {
    const { finished, missing } = runTrades({ ...strategy, exit }, series, options)
    return new Map(
      [...finished, ...missing].map((trade) => [`${trade.mint} ${trade.openedAt}`, trade]),
    )
  }
  const after: LabTrade[] = []
  const before: LabTrade[] = []
  const prior = entriesOf(other)
  for (const [entry, trade] of entriesOf(strategy.exit)) {
    const match = prior.get(entry)
    if (!match) continue
    const closedAt = Math.max(trade.closedAt, match.closedAt)
    after.push({ ...trade, closedAt })
    before.push({ ...match, closedAt })
  }
  return [after, before]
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
  const { finished, missing, pending } = runTrades(strategy, series, options)
  const chance = measure(byChance(strategy, series, options))
  const ahead = looksAhead(strategy, series)
  const grade = (trades: LabTrade[]): Judgement => {
    const result = measure(trades, 1, options.surePct)
    const instead = Object.fromEntries(
      others.map((other) => [other.mint, insteadPct(trades, other, options.costPct)]),
    )
    const better = others.find(
      ({ mint }) => (result.averagePct ?? 0) <= (instead[mint] ?? Infinity),
    )
    const problem = ahead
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
  const found = grade(finished)
  const failedStress =
    found.hasPassed && missing.length > 0 && !grade([...finished, ...missing]).hasPassed
  const changed = new Set(series.filter((own) => own.supplyChanged).map((own) => own.mint)).size
  const supply = series.some((own) => own.supplyChanged !== undefined)
    ? ` ${options.futureMinutes ? 'Supply uses observations available at the candle close.' : 'Older market caps are estimates using the first observed supply.'} Supply changed by over 5% for ${changed} coin${changed === 1 ? '' : 's'}.`
    : ''
  const status = options.futureMinutes
    ? ` ${pending} pending, ${missing.length} missing. Missing trades are tested as stop losses.`
    : ''
  const why = failedStress
    ? 'It failed when missing trades were charged the full stop and costs.'
    : found.why
  return { ...found, hasPassed: found.hasPassed && !failedStress, why: why + status + supply }
}

/**
 * The oldest three quarters to tune on, the rest unchanged. It ends where the hidden prices begin:
 * counted from today, the second part would move into them day by day until nothing was left of it.
 */
export function stagesOf(from: number, hiddenFrom: number): { first: Period; second: Period } {
  const middle = from + (hiddenFrom - from) * 0.75
  return { first: { from, to: middle }, second: { from: middle, to: hiddenFrom } }
}

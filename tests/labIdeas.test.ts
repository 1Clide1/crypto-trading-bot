import { describe, expect, it } from 'vitest'
import type { CandleBar } from '../server/engine/candles.ts'
import { looksAhead, replay } from '../server/engine/lab.ts'
import { IDEA_STRATEGIES, stretchOf } from '../server/labIdeas.ts'
import {
  CRASH_STRATEGIES,
  HOLD_STRATEGIES,
  SWING_STRATEGIES,
  sampleCoins,
  versionOf,
} from '../server/lab.ts'

const FIVE = 5 * 60_000
type Shape = [open: number, close: number, volume?: number]
/** Candles without wicks, one after another. */
const candles = (shapes: Shape[]): CandleBar[] =>
  shapes.map(([open, close, volume = 100], index) => ({
    ...{ t: index * FIVE, o: open, c: close, v: volume },
    ...{ h: Math.max(open, close), l: Math.min(open, close) },
  }))
const times = (count: number, shape: (index: number) => Shape) =>
  Array.from({ length: count }, (_, index) => shape(index))
const named = (name: string) => IDEA_STRATEGIES.find((idea) => idea.name.startsWith(name))!
const wantsLast = (name: string, bars: CandleBar[]) => named(name).wants(bars, bars.length - 1)

/** Seven hours between 100 and 110. */
const range = times(84, (index) => (index % 2 ? [110, 100] : [100, 110]))

describe('ideas in the lab', () => {
  it('a failed breakdown is bought when the price is back inside, and not before', () => {
    const fell: Shape[] = [...range, [100, 97], [97, 96]]
    expect(wantsLast('Reclaim', candles(fell))).toBe(false)
    expect(wantsLast('Reclaim', candles([...fell, [96, 99]]))).toBe(false)
    expect(wantsLast('Reclaim', candles([...fell, [96, 101]]))).toBe(true)
    // Once it has been inside for a while, the moment is over.
    expect(wantsLast('Reclaim', candles([...fell, [96, 101], [101, 102]]))).toBe(false)
    // Never really out of the range.
    expect(wantsLast('Reclaim', candles([...range, [100, 99.5], [99.5, 101]]))).toBe(false)
  })
  it('a dip to the average is bought in an uptrend, and not in a coin that goes nowhere', () => {
    const rise = times(84, (index): Shape => [100 + index * 0.3, 100.3 + index * 0.3])
    const average = stretchOf(candles([...rise, [125, 126]]), 84, 72 * FIVE)!.average!
    const dip: Shape[] = [...rise, [average * 0.999, average * 1.01]]
    expect(wantsLast('Average', candles(dip))).toBe(true)
    expect(wantsLast('Average', candles([...rise, [average * 1.05, average * 1.06]]))).toBe(false)
    expect(wantsLast('Average', candles([...rise, [average * 1.01, average * 0.99]]))).toBe(false)
    expect(wantsLast('Average', candles([...range, [104.9, 105.5]]))).toBe(false)
  })
  it('a breakout needs a new high and far more volume than usual', () => {
    const day = times(300, (index): Shape => (index % 2 ? [105, 100] : [100, 105]))
    expect(wantsLast('Breakout', candles([...day, [105, 108, 301]]))).toBe(true)
    expect(wantsLast('Breakout', candles([...day, [105, 108, 299]]))).toBe(false)
    expect(wantsLast('Breakout', candles([...day, [100, 104.9, 900]]))).toBe(false)
  })
  it('a coin without enough history is left alone', () => {
    const young = candles([...range.slice(0, 20), [100, 97], [97, 103, 9_999]])
    for (const { wants } of IDEA_STRATEGIES) expect(wants(young, young.length - 1)).toBe(false)
  })
  it('none of them knows the future, each really trades, and each has its own version', () => {
    const coins = sampleCoins(5)
    for (const idea of IDEA_STRATEGIES) {
      expect(looksAhead(idea, coins), idea.name).toBe(false)
      const trades = replay(idea, coins, { costPct: 1.6, isOnce: false })
      expect(trades.length, idea.name).toBeGreaterThan(5)
    }
    const versions = IDEA_STRATEGIES.map((idea) => versionOf('same', idea))
    expect(new Set(versions).size).toBe(IDEA_STRATEGIES.length)
  })
  it('adds up a stretch the same way as the obvious slow way', () => {
    const { bars } = sampleCoins(5)[0]!
    for (const index of [500, 1_200, 2_400]) {
      const now = bars[index]!.t
      const own = bars.filter(({ t: at }) => at >= now - 72 * FIVE && at < now - 6 * FIVE)
      const found = stretchOf(bars, index, 72 * FIVE, 6 * FIVE)!
      const volume = own.reduce((total, bar) => total + (bar.v ?? 0), 0)
      expect(found.candles).toBe(own.length)
      expect(found.high).toBe(Math.max(...own.map((bar) => bar.h)))
      expect(found.low).toBe(Math.min(...own.map((bar) => bar.l)))
      expect(found.volume).toBeCloseTo(volume, 6)
      const traded = own.reduce(
        (total, bar) => total + ((bar.h + bar.l + bar.c) / 3) * (bar.v ?? 0),
        0,
      )
      expect(found.average!).toBeCloseTo(traded / volume, 8)
    }
  })
})

describe('ideas for days and weeks', () => {
  const HOUR = 60 * 60_000
  const DAY = 24 * HOUR
  const longOnes = [
    ...[...CRASH_STRATEGIES, ...SWING_STRATEGIES].map((idea) => ({ idea, minutes: 60 })),
    ...HOLD_STRATEGIES.map((idea) => ({ idea, minutes: 1_440 })),
  ]
  const wants = (name: string, bars: CandleBar[]) =>
    longOnes.find(({ idea }) => idea.name.startsWith(name))!.idea.wants(bars, bars.length - 1)
  const leaves = (name: string, bars: CandleBar[]) =>
    longOnes.find(({ idea }) => idea.name.startsWith(name))!.idea.leaves!(bars, bars.length - 1)
  const row = (closes: number[], stepMs: number, volumes: number[] = []): CandleBar[] =>
    closes.map((close, index) => {
      const open = closes[index - 1] ?? close
      return {
        ...{ t: index * stepMs, o: open, c: close, v: volumes[index] ?? 100 },
        ...{ h: Math.max(open, close), l: Math.min(open, close) },
      }
    })

  it.each(longOnes)(
    '$idea.name does not know the future, and really trades',
    ({ idea, minutes }) => {
      const coins = sampleCoins(minutes)
      expect(looksAhead(idea, coins)).toBe(false)
      const trades = replay(idea, coins, { costPct: 1.6, isOnce: false })
      // Quiet days are rare in the made-up coins, and three trades still show every change of a rule.
      expect(trades.length).toBeGreaterThan(2)
    },
  )
  it('a small change of an exit or a rule gives a new version, also with few trades', () => {
    const terms = { minutes: 60, lowestUsd: 0, days: 0, isOnce: false }
    const range = SWING_STRATEGIES.find(({ name }) => name.startsWith('Range'))!
    const now = versionOf('range', range, terms)
    const tighter = { ...range, exit: { ...range.exit, stopPct: 11 } }
    const pickier: typeof range = {
      ...range,
      wants: (bars, index) => range.wants(bars, index) && bars[index]!.c > bars[index]!.o * 1.05,
    }
    expect(versionOf('range', range, terms)).toBe(now)
    expect(versionOf('range', tighter, terms)).not.toBe(now)
    expect(versionOf('range', pickier, terms)).not.toBe(now)
  })
  it('each has a version of its own', () => {
    const versions = longOnes.map(({ idea, minutes }) =>
      versionOf('same', idea, { minutes, lowestUsd: 0, days: 0, isOnce: false }),
    )
    expect(new Set(versions).size).toBe(longOnes.length)
  })
  it('Fifty wants a price above a rising average, and leaves under it', () => {
    const rising = Array.from({ length: 70 }, (_, day) => 100 + day)
    expect(wants('Fifty', row(rising, DAY))).toBe(true)
    expect(wants('Fifty', row(rising.slice(0, 50), DAY))).toBe(false)
    const falling = rising.toReversed()
    // Above its average for a day, while the average still falls.
    expect(wants('Fifty', row([...falling, 200], DAY))).toBe(false)
    expect(leaves('Fifty', row([...rising, 100], DAY))).toBe(true)
    expect(leaves('Fifty', row(rising, DAY))).toBe(false)
  })
  it('Range wants quiet days, a close above them, and twice the trading', () => {
    const quiet = Array.from({ length: 200 }, (_, hour) => (hour % 2 ? 100 : 115))
    const loud = [...quiet.map(() => 100), 250]
    expect(wants('Range', row([...quiet, 118], HOUR, loud))).toBe(true)
    expect(wants('Range', row([...quiet, 118], HOUR, [...loud.slice(0, -1), 190]))).toBe(false)
    expect(wants('Range', row([...quiet, 114], HOUR, loud))).toBe(false)
    const wild = quiet.map((price, hour) => (hour === 150 ? 70 : price))
    expect(wants('Range', row([...wild, 118], HOUR, loud))).toBe(false)
  })
  it('Crash wants a coin at the low of a week in which it lost 60%', () => {
    const before = Array.from({ length: 8 * 24 }, () => 100)
    expect(wants('Crash', row([...before, 60, 39], HOUR))).toBe(true)
    expect(wants('Crash', row([...before, 60, 41], HOUR))).toBe(false)
    // Half up from its low again: the chance is gone.
    expect(wants('Crash', row([...before, 60, 20, 30], HOUR))).toBe(false)
    // Younger than a week: nobody knows how high it was.
    expect(wants('Crash', row([...before.slice(0, 100), 60, 39], HOUR))).toBe(false)
  })
  it('Snapback wants a deep dip that turns, and never a coin that collapsed', () => {
    const calm = Array.from({ length: 31 * 24 }, (_, hour) => (hour % 2 ? 100 : 101))
    expect(wants('Snapback', row([...calm, 90, 91], HOUR))).toBe(true)
    expect(wants('Snapback', row([...calm, 91, 90], HOUR))).toBe(false)
    const collapsed = calm.map((price, hour) => (hour < 700 ? price * 2 : price))
    expect(wants('Snapback', row([...collapsed, 90, 91], HOUR))).toBe(false)
    expect(leaves('Snapback', row([...calm, 90, 91, 102], HOUR))).toBe(true)
    expect(leaves('Snapback', row([...calm, 90, 91], HOUR))).toBe(false)
  })
})

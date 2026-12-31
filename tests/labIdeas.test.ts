import { describe, expect, it } from 'vitest'
import type { CandleBar } from '../server/engine/candles.ts'
import { looksAhead, replay } from '../server/engine/lab.ts'
import { IDEA_STRATEGIES, stretchOf } from '../server/labIdeas.ts'
import { sampleCoins, versionOf } from '../server/lab.ts'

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

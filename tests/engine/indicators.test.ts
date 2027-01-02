import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { CandleBar } from '../../server/engine/candles.ts'
import {
  atr,
  bollinger,
  ema,
  macd,
  rsi,
  sma,
  volumeRatio,
  vwap,
} from '../../server/engine/indicators.ts'
import { looksAhead } from '../../server/engine/lab.ts'
import type { LabStrategy, Series } from '../../server/engine/lab.ts'
import { strategyById } from '../../server/engine/strategies.ts'
import { between, holds } from '../properties/check.ts'

const STEP_MS = 60_000
const START_MS = Date.UTC(2027, 0, 1, 0, 0, 0)

/** Builds valid OHLCV candles, optionally inserting time gaps and null volumes. */
const candleSeries = fc
  .array(
    fc.record({
      open: between(0.01, 1000),
      move: between(-0.15, 0.15),
      wickUp: between(0, 0.08),
      wickDown: between(0, 0.08),
      volume: fc.option(between(0, 100_000), { nil: null, freq: 8 }),
      gap: fc.integer({ min: 1, max: 11 }).map((roll) => (roll === 11 ? 3 : 1)),
    }),
    { minLength: 1, maxLength: 60 },
  )
  .map((rows): CandleBar[] => {
    const state = { time: START_MS }
    return rows.map((row, index) => {
      if (index > 0) state.time += row.gap * STEP_MS
      const close = Math.max(0.0001, row.open * (1 + row.move))
      const high = Math.max(row.open, close) * (1 + row.wickUp)
      const low = Math.max(0.0001, Math.min(row.open, close) * (1 - row.wickDown))
      return { t: state.time, o: row.open, h: high, l: low, c: close, v: row.volume }
    })
  })

/** Slow, obviously right helper: slices contiguous bars ending at index (only looking backward). */
function contiguousPrefix(
  bars: readonly CandleBar[],
  index: number,
  stepMs = STEP_MS,
): CandleBar[] {
  const collected: CandleBar[] = [bars[index]!]
  const state = { cursor: index }
  while (state.cursor > 0) {
    const diff = bars[state.cursor]!.t - bars[state.cursor - 1]!.t
    if (diff <= 0 || diff > stepMs * 1.5) break
    state.cursor -= 1
    collected.push(bars[state.cursor]!)
  }
  return collected.reverse()
}

function slowSmaAt(bars: readonly CandleBar[], index: number, period: number): number | null {
  const seg = contiguousPrefix(bars, index)
  if (seg.length < period) return null
  const slice = seg.slice(-period)
  return slice.reduce((sum, bar) => sum + bar.c, 0) / period
}

function slowEmaAt(bars: readonly CandleBar[], index: number, period: number): number | null {
  const seg = contiguousPrefix(bars, index)
  if (seg.length < period) return null
  const alpha = 2 / (period + 1)
  const seed = seg.slice(0, period).reduce((sum, bar) => sum + bar.c, 0) / period
  return seg.slice(period).reduce((prev, bar) => bar.c * alpha + prev * (1 - alpha), seed)
}

function slowRsiAt(bars: readonly CandleBar[], index: number, period: number): number | null {
  const seg = contiguousPrefix(bars, index)
  if (seg.length < period + 1) return null
  const changes = seg.slice(1).map((bar, offset) => bar.c - seg[offset]!.c)
  const initGain =
    changes.slice(0, period).reduce((sum, delta) => sum + (delta > 0 ? delta : 0), 0) / period
  const initLoss =
    changes.slice(0, period).reduce((sum, delta) => sum + (delta < 0 ? -delta : 0), 0) / period
  const { avgGain, avgLoss } = changes.slice(period).reduce(
    (acc, delta) => ({
      avgGain: (acc.avgGain * (period - 1) + (delta > 0 ? delta : 0)) / period,
      avgLoss: (acc.avgLoss * (period - 1) + (delta < 0 ? -delta : 0)) / period,
    }),
    { avgGain: initGain, avgLoss: initLoss },
  )
  if (avgLoss === 0 && avgGain === 0) return 50
  if (avgLoss === 0) return 100
  return 100 - 100 / (1 + avgGain / avgLoss)
}

function slowAtrAt(bars: readonly CandleBar[], index: number, period: number): number | null {
  const seg = contiguousPrefix(bars, index)
  if (seg.length < period + 1) return null
  const ranges = seg.slice(1).map((bar, offset) => {
    const prevClose = seg[offset]!.c
    return Math.max(bar.h - bar.l, Math.abs(bar.h - prevClose), Math.abs(bar.l - prevClose))
  })
  const seed = ranges.slice(0, period).reduce((sum, value) => sum + value, 0) / period
  return ranges.slice(period).reduce((prev, value) => (prev * (period - 1) + value) / period, seed)
}

function slowVolumeRatioAt(
  bars: readonly CandleBar[],
  index: number,
  period: number,
): number | null {
  const seg = contiguousPrefix(bars, index)
  if (seg.length < period) return null
  const slice = seg.slice(-period)
  if (slice.some((bar) => bar.v === null || bar.v < 0)) return null
  const avg = slice.reduce((sum, bar) => sum + bar.v!, 0) / period
  return avg > 0 ? slice.at(-1)!.v! / avg : null
}

function slowRollingVwapAt(
  bars: readonly CandleBar[],
  index: number,
  period: number,
): number | null {
  const seg = contiguousPrefix(bars, index)
  if (seg.length < period) return null
  const slice = seg.slice(-period)
  if (slice.some((bar) => bar.v === null || bar.v < 0)) return null
  const pv = slice.reduce((sum, bar) => sum + ((bar.h + bar.l + bar.c) / 3) * bar.v!, 0)
  const vol = slice.reduce((sum, bar) => sum + bar.v!, 0)
  return vol > 0 ? pv / vol : null
}

function expectCloseOrNull(actual: number | null, expected: number | null) {
  if (expected === null) expect(actual).toBeNull()
  else {
    expect(actual).not.toBeNull()
    expect(actual!).toBeCloseTo(expected, 8)
  }
}

describe('candle indicators', () => {
  it('matches slow reference calculations for SMA, EMA, RSI, MACD, Bollinger, ATR, volume ratio, and VWAP', async () => {
    const seen = { gaps: 0, nulls: 0, values: 0 }
    await holds(
      candleSeries,
      (bars) => {
        const sma5 = sma(bars, 5, STEP_MS)
        const ema5 = ema(bars, 5, STEP_MS)
        const rsi4 = rsi(bars, 4, STEP_MS)
        const macd363 = macd(bars, 3, 6, 3, STEP_MS)
        const boll5 = bollinger(bars, 5, 2, STEP_MS)
        const atr4 = atr(bars, 4, STEP_MS)
        const vol5 = volumeRatio(bars, 5, STEP_MS)
        const vwap5 = vwap(bars, 5, STEP_MS)

        for (const [index, bar] of bars.entries()) {
          if (index > 0 && bar.t - bars[index - 1]!.t > STEP_MS * 1.5) seen.gaps++

          const refSma = slowSmaAt(bars, index, 5)
          const refEma = slowEmaAt(bars, index, 5)
          const refRsi = slowRsiAt(bars, index, 4)
          const refAtr = slowAtrAt(bars, index, 4)
          const refVol = slowVolumeRatioAt(bars, index, 5)
          const refVwap = slowRollingVwapAt(bars, index, 5)

          expectCloseOrNull(sma5[index]!, refSma)
          expectCloseOrNull(ema5[index]!, refEma)
          expectCloseOrNull(rsi4[index]!, refRsi)
          expectCloseOrNull(atr4[index]!, refAtr)
          expectCloseOrNull(vol5[index]!, refVol)
          expectCloseOrNull(vwap5[index]!, refVwap)

          const refFast = slowEmaAt(bars, index, 3)
          const refSlow = slowEmaAt(bars, index, 6)
          const macdPoint = macd363[index] ?? null
          if (refFast === null || refSlow === null) {
            expect(macdPoint).toBeNull()
          } else {
            expect(macdPoint).not.toBeNull()
            if (macdPoint !== null) {
              expect(macdPoint.line).toBeCloseTo(refFast - refSlow, 8)
              if (macdPoint.signal !== null && macdPoint.histogram !== null)
                expect(macdPoint.histogram).toBeCloseTo(macdPoint.line - macdPoint.signal, 8)
            }
          }

          const bollPoint = boll5[index] ?? null
          if (refSma === null) {
            expect(bollPoint).toBeNull()
            seen.nulls++
          } else {
            seen.values++
            expect(bollPoint).not.toBeNull()
            if (bollPoint !== null) {
              expect(bollPoint.middle).toBeCloseTo(refSma, 8)
              expect(bollPoint.upper).toBeGreaterThanOrEqual(bollPoint.middle - 1e-12)
              expect(bollPoint.lower).toBeLessThanOrEqual(bollPoint.middle + 1e-12)
            }
          }
        }
      },
      120,
    )

    expect(seen.gaps).toBeGreaterThan(20)
    expect(seen.nulls).toBeGreaterThan(100)
    expect(seen.values).toBeGreaterThan(100)
  })

  it('never looks ahead at later candles (looksAhead)', () => {
    const bars: CandleBar[] = Array.from({ length: 80 }, (_unused, index) => {
      const gapOffset = index >= 40 ? 5 * STEP_MS : 0
      const base = 10 + Math.sin(index / 4) * 2 + index * 0.05
      return {
        t: START_MS + index * STEP_MS + gapOffset,
        o: base,
        h: base * 1.03,
        l: base * 0.97,
        c: base * (1 + (index % 3 === 0 ? 0.01 : -0.005)),
        v: index === 25 ? null : 1000 + index * 20,
      }
    })
    const series: Series[] = [{ mint: 'M1', bars }]
    const strategyOf = (name: string, wants: LabStrategy['wants']): LabStrategy => ({
      name,
      exit: strategyById('scalp').exit,
      wants,
    })

    const strategies: LabStrategy[] = [
      strategyOf('sma', (list, idx) => (sma(list, 5)[idx] ?? 0) > list[idx]!.c),
      strategyOf('ema', (list, idx) => (ema(list, 5)[idx] ?? 0) > list[idx]!.c),
      strategyOf('rsi', (list, idx) => (rsi(list, 14)[idx] ?? 50) < 30),
      strategyOf('macd', (list, idx) => (macd(list, 5, 10, 4)[idx]?.histogram ?? 0) > 0),
      strategyOf('bollinger', (list, idx) => list[idx]!.c < (bollinger(list, 10)[idx]?.lower ?? 0)),
      strategyOf('atr', (list, idx) => (atr(list, 10)[idx] ?? 0) > 0.5),
      strategyOf('volumeRatio', (list, idx) => (volumeRatio(list, 10)[idx] ?? 0) > 1.2),
      strategyOf('vwapRolling', (list, idx) => list[idx]!.c > (vwap(list, 10)[idx] ?? Infinity)),
      strategyOf('vwapSession', (list, idx) => list[idx]!.c > (vwap(list)[idx] ?? Infinity)),
    ]

    for (const strategy of strategies) {
      expect(looksAhead(strategy, series), strategy.name).toBe(false)
    }
  })

  it('returns null for short histories, gaps, and missing or zero volumes', () => {
    const short: CandleBar[] = [
      { t: START_MS, o: 10, h: 11, l: 9, c: 10, v: 100 },
      { t: START_MS + STEP_MS, o: 10, h: 12, l: 9.5, c: 11, v: 120 },
    ]
    expect(sma(short, 3)).toEqual([null, null])
    expect(ema(short, 3)).toEqual([null, null])
    expect(rsi(short, 2)).toEqual([null, null])
    expect(atr(short, 2)).toEqual([null, null])
    expect(bollinger(short, 3)).toEqual([null, null])
    expect(macd(short, 2, 3, 2)).toEqual([null, null])
    expect(volumeRatio(short, 3)).toEqual([null, null])
    expect(vwap(short, 3)).toEqual([null, null])

    const zeroVol: CandleBar[] = [
      { t: START_MS, o: 10, h: 11, l: 9, c: 10, v: 0 },
      { t: START_MS + STEP_MS, o: 10, h: 11, l: 9, c: 10, v: 0 },
    ]
    expect(volumeRatio(zeroVol, 2)).toEqual([null, null])
    expect(vwap(zeroVol)).toEqual([null, null])
  })
})

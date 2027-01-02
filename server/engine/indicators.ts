import type { CandleBar } from './candles.ts'

export interface MacdPoint {
  line: number
  signal: number | null
  histogram: number | null
}

export interface BollingerPoint {
  middle: number
  upper: number
  lower: number
  bandwidthPct: number | null
}

const GAP_FACTOR = 1.5

/**
 * Splits bars into contiguous segments causally (never looking at later candles).
 * For each index, returns the start index of the contiguous segment ending at that bar.
 */
function segmentStarts(bars: readonly CandleBar[], stepMs?: number): number[] {
  const state = { start: 0, knownStep: stepMs ?? null }
  return bars.map((bar, index) => {
    if (index === 0) return 0
    const prev = bars[index - 1]!
    const diff = bar.t - prev.t
    if (diff <= 0) {
      state.start = index
      return index
    }
    if (state.knownStep === null) {
      state.knownStep = diff
    } else if (stepMs === undefined && diff < state.knownStep) {
      state.knownStep = diff
    }
    if (diff > state.knownStep * GAP_FACTOR) {
      state.start = index
    }
    return state.start
  })
}

const isPositiveInt = (value: number) => Number.isInteger(value) && value >= 1

/** Simple moving average of close prices. null when history is too short or broken by a gap. */
export function sma(
  bars: readonly CandleBar[],
  period: number,
  stepMs?: number,
): (number | null)[] {
  if (!isPositiveInt(period)) return bars.map(() => null)
  const starts = segmentStarts(bars, stepMs)
  return bars.map((_bar, index) => {
    const segStart = starts[index]!
    if (index - segStart + 1 < period) return null
    const sum = bars.slice(index - period + 1, index + 1).reduce((acc, item) => acc + item.c, 0)
    return sum / period
  })
}

/** Exponential moving average of close prices, seeded with the first SMA in each contiguous segment. */
export function ema(
  bars: readonly CandleBar[],
  period: number,
  stepMs?: number,
): (number | null)[] {
  if (!isPositiveInt(period)) return bars.map(() => null)
  const starts = segmentStarts(bars, stepMs)
  const alpha = 2 / (period + 1)
  const state = { segStart: 0, sum: 0, value: null as number | null }
  return bars.map((bar, index) => {
    const segStart = starts[index]!
    if (segStart !== state.segStart) {
      state.segStart = segStart
      state.sum = 0
      state.value = null
    }
    const count = index - segStart + 1
    if (count < period) {
      state.sum += bar.c
      return null
    }
    if (count === period) {
      state.value = (state.sum + bar.c) / period
      return state.value
    }
    state.value = bar.c * alpha + state.value! * (1 - alpha)
    return state.value
  })
}

/** Wilder's Relative Strength Index (0..100). Needs period + 1 contiguous candles. */
export function rsi(bars: readonly CandleBar[], period = 14, stepMs?: number): (number | null)[] {
  if (!isPositiveInt(period)) return bars.map(() => null)
  const starts = segmentStarts(bars, stepMs)
  const state = {
    segStart: 0,
    gainSum: 0,
    lossSum: 0,
    avgGain: null as number | null,
    avgLoss: null as number | null,
  }
  const toRsi = (avgGain: number, avgLoss: number): number => {
    if (avgLoss === 0 && avgGain === 0) return 50
    if (avgLoss === 0) return 100
    const ratio = avgGain / avgLoss
    return 100 - 100 / (1 + ratio)
  }
  return bars.map((bar, index) => {
    const segStart = starts[index]!
    if (segStart !== state.segStart) {
      state.segStart = segStart
      state.gainSum = 0
      state.lossSum = 0
      state.avgGain = null
      state.avgLoss = null
    }
    const changes = index - segStart
    if (changes === 0) return null
    const delta = bar.c - bars[index - 1]!.c
    const gain = delta > 0 ? delta : 0
    const loss = delta < 0 ? -delta : 0
    if (changes < period) {
      state.gainSum += gain
      state.lossSum += loss
      return null
    }
    if (changes === period) {
      state.avgGain = (state.gainSum + gain) / period
      state.avgLoss = (state.lossSum + loss) / period
      return toRsi(state.avgGain, state.avgLoss)
    }
    state.avgGain = (state.avgGain! * (period - 1) + gain) / period
    state.avgLoss = (state.avgLoss! * (period - 1) + loss) / period
    return toRsi(state.avgGain, state.avgLoss)
  })
}

/** MACD line, signal line, and histogram. Resets across gaps. */
export function macd(
  bars: readonly CandleBar[],
  fast = 12,
  slow = 26,
  signalPeriod = 9,
  stepMs?: number,
): (MacdPoint | null)[] {
  if (!isPositiveInt(fast) || !isPositiveInt(slow) || !isPositiveInt(signalPeriod) || fast >= slow)
    return bars.map(() => null)
  const fastEma = ema(bars, fast, stepMs)
  const slowEma = ema(bars, slow, stepMs)
  const alpha = 2 / (signalPeriod + 1)
  const sig = { count: 0, sum: 0, value: null as number | null }
  return bars.map((_bar, index) => {
    const fastVal = fastEma[index] ?? null
    const slowVal = slowEma[index] ?? null
    if (fastVal === null || slowVal === null) {
      sig.count = 0
      sig.sum = 0
      sig.value = null
      return null
    }
    const line = fastVal - slowVal
    sig.count += 1
    if (sig.count < signalPeriod) {
      sig.sum += line
      return { line, signal: null, histogram: null }
    }
    if (sig.count === signalPeriod) {
      sig.value = (sig.sum + line) / signalPeriod
      return { line, signal: sig.value, histogram: line - sig.value }
    }
    sig.value = line * alpha + sig.value! * (1 - alpha)
    return { line, signal: sig.value, histogram: line - sig.value }
  })
}

/** Bollinger bands (middle SMA +/- stdDevs * population stddev). null on gaps or short history. */
export function bollinger(
  bars: readonly CandleBar[],
  period = 20,
  stdDevs = 2,
  stepMs?: number,
): (BollingerPoint | null)[] {
  if (!isPositiveInt(period) || !(stdDevs > 0) || !Number.isFinite(stdDevs))
    return bars.map(() => null)
  const starts = segmentStarts(bars, stepMs)
  const means = sma(bars, period, stepMs)
  return bars.map((_bar, index) => {
    const middle = means[index] ?? null
    if (middle === null || index - starts[index]! + 1 < period) return null
    const slice = bars.slice(index - period + 1, index + 1)
    const variance = slice.reduce((acc, item) => acc + (item.c - middle) ** 2, 0) / period
    const deviation = Math.sqrt(variance)
    const upper = middle + stdDevs * deviation
    const lower = middle - stdDevs * deviation
    const bandwidthPct = middle > 0 ? ((upper - lower) / middle) * 100 : null
    return { middle, upper, lower, bandwidthPct }
  })
}

/** Wilder's Average True Range. Needs period + 1 contiguous candles. */
export function atr(bars: readonly CandleBar[], period = 14, stepMs?: number): (number | null)[] {
  if (!isPositiveInt(period)) return bars.map(() => null)
  const starts = segmentStarts(bars, stepMs)
  const state = { segStart: 0, trSum: 0, value: null as number | null }
  return bars.map((bar, index) => {
    const segStart = starts[index]!
    if (segStart !== state.segStart) {
      state.segStart = segStart
      state.trSum = 0
      state.value = null
    }
    const count = index - segStart
    if (count === 0) return null
    const prevClose = bars[index - 1]!.c
    const trueRange = Math.max(
      bar.h - bar.l,
      Math.abs(bar.h - prevClose),
      Math.abs(bar.l - prevClose),
    )
    if (count < period) {
      state.trSum += trueRange
      return null
    }
    if (count === period) {
      state.value = (state.trSum + trueRange) / period
      return state.value
    }
    state.value = (state.value! * (period - 1) + trueRange) / period
    return state.value
  })
}

const isValidVolume = (volume: number | null): volume is number =>
  volume !== null && Number.isFinite(volume) && volume >= 0

/** Current bar's volume divided by its trailing average volume. null if any volume is unknown or zero average. */
export function volumeRatio(
  bars: readonly CandleBar[],
  period = 20,
  stepMs?: number,
): (number | null)[] {
  if (!isPositiveInt(period)) return bars.map(() => null)
  const starts = segmentStarts(bars, stepMs)
  return bars.map((bar, index) => {
    const segStart = starts[index]!
    if (index - segStart + 1 < period || !isValidVolume(bar.v)) return null
    const slice = bars.slice(index - period + 1, index + 1)
    if (slice.some((item) => !isValidVolume(item.v))) return null
    const average = slice.reduce((acc, item) => acc + (item.v as number), 0) / period
    return average > 0 ? bar.v / average : null
  })
}

const utcDay = (timestampMs: number) => Math.floor(timestampMs / 86_400_000)

/**
 * Volume-Weighted Average Price using typical price (high + low + close) / 3.
 * With a period: rolling VWAP over that many contiguous bars.
 * Without a period: session VWAP resetting at UTC midnight or on a gap.
 */
export function vwap(
  bars: readonly CandleBar[],
  period?: number,
  stepMs?: number,
): (number | null)[] {
  if (period !== undefined && !isPositiveInt(period)) return bars.map(() => null)
  const starts = segmentStarts(bars, stepMs)
  if (period !== undefined) {
    return bars.map((_bar, index) => {
      const segStart = starts[index]!
      if (index - segStart + 1 < period) return null
      const slice = bars.slice(index - period + 1, index + 1)
      if (slice.some((item) => !isValidVolume(item.v))) return null
      const pvSum = slice.reduce(
        (acc, item) => acc + ((item.h + item.l + item.c) / 3) * (item.v as number),
        0,
      )
      const volSum = slice.reduce((acc, item) => acc + (item.v as number), 0)
      return volSum > 0 ? pvSum / volSum : null
    })
  }

  const session = { segStart: -1, day: -1, pvSum: 0, volSum: 0, poisoned: false }
  return bars.map((bar, index) => {
    const segStart = starts[index]!
    const day = utcDay(bar.t)
    if (segStart !== session.segStart || day !== session.day) {
      session.segStart = segStart
      session.day = day
      session.pvSum = 0
      session.volSum = 0
      session.poisoned = false
    }
    if (!isValidVolume(bar.v)) {
      session.poisoned = true
      return null
    }
    const typical = (bar.h + bar.l + bar.c) / 3
    session.pvSum += typical * bar.v
    session.volSum += bar.v
    return session.poisoned || session.volSum <= 0 ? null : session.pvSum / session.volSum
  })
}

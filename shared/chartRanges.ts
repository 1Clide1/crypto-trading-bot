const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

/** How far back a coin's chart goes, and how long one candle is. */
export const CHART_RANGES = {
  hours: { label: '2 hours', candleMs: MIN, candles: 120, freshMs: 3 * MIN },
  day: { label: 'Day', candleMs: 5 * MIN, candles: 288, freshMs: 5 * MIN },
  week: { label: 'Week', candleMs: HOUR, candles: 168, freshMs: 20 * MIN },
  month: { label: 'Month', candleMs: 4 * HOUR, candles: 180, freshMs: HOUR },
  year: { label: 'Year', candleMs: DAY, candles: 365, freshMs: 3 * HOUR },
  all: { label: 'All time', candleMs: DAY, candles: 1_000, freshMs: 3 * HOUR },
} as const
export type ChartRange = keyof typeof CHART_RANGES
export const RANGE_NAMES = ['hours', 'day', 'week', 'month', 'year', 'all'] as const

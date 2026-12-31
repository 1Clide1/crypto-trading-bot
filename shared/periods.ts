export const PERIOD_UNITS = ['hour', 'day', 'month', 'year', 'all'] as const
export type PeriodUnit = (typeof PERIOD_UNITS)[number]
/** Paper trades with the pool, or coins that a strategy wanted and that were followed without money. */
export type PeriodSource = 'pool' | 'followed'

export interface PeriodResult {
  source: PeriodSource
  unit: PeriodUnit
  startsAt: number
  /** When the first and the last trade in it ended. */
  firstAt: number
  lastAt: number
  trades: number
  won: number
  /** After costs. */
  averagePct: number
  /** null: no money was used. */
  netUsd: number | null
}

const DAY_MS = 24 * 60 * 60_000
/** How many days a result really rests on, so a few weeks are never taken for a year. */
export const daysCovered = ({ firstAt, lastAt }: Pick<PeriodResult, 'firstAt' | 'lastAt'>) =>
  Math.max(1, Math.ceil((lastAt - firstAt) / DAY_MS))

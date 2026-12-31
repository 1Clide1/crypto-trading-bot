import { sql } from 'kysely'
import { PERIOD_UNITS } from '../../shared/periods.ts'
import type { PeriodResult, PeriodSource, PeriodUnit } from '../../shared/periods.ts'
import type { Database } from './connect.ts'

/** The newest of each unit that are shown. Everything older stays in the database. */
const MOST: Record<PeriodUnit, number> = { hour: 48, day: 60, month: 36, year: 50, all: 1 }

/**
 * Finished trades per hour, day, month and year, and over all time, by the moment they ended. Paper
 * trades with the pool and coins that were only followed are never added together. Every trade
 * counts, also of strategies and pools that are gone. Only a void trade does not.
 */
export async function periodResults(
  database: Database,
  /** Where a day begins, such as "Europe/Amsterdam". */
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): Promise<PeriodResult[]> {
  const units = sql.join(PERIOD_UNITS.map((unit) => sql`(${unit}::text)`))
  const { rows } = await sql<{
    source: PeriodSource
    unit: PeriodUnit
    start: Date
    first_at: Date
    last_at: Date
    trades: number
    won: number
    average_pct: number
    net_usd: number | null
    place: number
  }>`
    with finished as (
      select 'pool' as source, closed_at as at, pnl_pct as result_pct, pnl_usd
      from trades where status = 'closed' and picked_by is distinct from 'user'
      union all
      -- When it ended is not saved. It is over within hours, so the last look at its price is close.
      select 'followed', coalesce(checked_at, at), result_pct, null
      -- Picks of models are measured apart, and may be coins that a rule wanted as well.
      from background_trades where result_pct is not null and pick is null
    ), placed as (
      select finished.*, units.unit,
        case when units.unit = 'all' then min(at) over (partition by source, units.unit)
          else date_trunc(units.unit, at at time zone ${zone}) at time zone ${zone} end as start
      from finished cross join (values ${units}) as units (unit)
    ), summed as (
      select source, unit, start, min(at) as first_at, max(at) as last_at, count(*)::int as trades,
        count(*) filter (where result_pct > 0)::int as won,
        avg(result_pct)::float8 as average_pct, sum(pnl_usd)::float8 as net_usd
      from placed group by source, unit, start
    )
    select *, row_number() over (partition by source, unit order by start desc)::int as place
    from summed order by source, unit, start desc`.execute(database)
  return rows
    .filter(({ unit, place }) => place <= MOST[unit])
    .map((row) => ({
      source: row.source,
      unit: row.unit,
      startsAt: row.start.getTime(),
      firstAt: row.first_at.getTime(),
      lastAt: row.last_at.getTime(),
      trades: row.trades,
      won: row.won,
      averagePct: row.average_pct,
      netUsd: row.net_usd,
    }))
}

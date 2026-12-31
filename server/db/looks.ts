import { sql } from 'kysely'
import { LOOK_HOURS, LOOK_MOVE_PCT, isLookReason } from '../../shared/looks.ts'
import type { LookResult } from '../../shared/looks.ts'
import type { Database } from './connect.ts'

/** Prices that are still on their way are waited for. */
const SPARE_MINUTES = 15
/**
 * After a longer silence nothing is known, also when the coin had moved before it. Otherwise fast
 * coins would still count and slow ones would not.
 */
const LONGEST_GAP_MINUTES = 30

/**
 * Works out what became of every look whose time is over. None is settled sooner: coins that move
 * fast would then be counted before the ones that go nowhere. A move counts when two prices in a
 * row show it, so one wrong price decides nothing.
 */
export async function settleLooks(database: Database, now: number): Promise<void> {
  const [rise, fall] = [1 + LOOK_MOVE_PCT / 100, 1 - LOOK_MOVE_PCT / 100]
  const over = new Date(now - (LOOK_HOURS * 60 + SPARE_MINUTES) * 60_000)
  await sql`
    with due as (
      select * from coin_looks where outcome = 'pending' and at <= ${over}
    ), readings as (
      select due.mint, due.reason, due.at as look_at, due.price_usd as start_usd,
        prices.at, prices.price_usd,
        lead(prices.price_usd) over path as next_usd,
        prices.at - coalesce(lag(prices.at) over path, due.at) as silence
      from due join prices on prices.mint = due.mint
        and prices.at > due.at and prices.at <= due.at + make_interval(hours => ${LOOK_HOURS})
      window path as (partition by due.mint, due.reason, due.at order by prices.at)
    ), paths as (
      select mint, reason, look_at,
        min(at) filter (where least(price_usd, next_usd) >= start_usd * ${rise}::numeric
          and next_usd is not null) as up_at,
        min(at) filter (where greatest(price_usd, next_usd) <= start_usd * ${fall}::numeric
          and next_usd is not null) as down_at,
        min(at) filter (where silence > make_interval(mins => ${LONGEST_GAP_MINUTES})) as gap_at,
        max(at) as last_at,
        ((array_agg(price_usd order by at) filter (
          where at >= look_at + interval '60 minutes' and at < look_at + interval '75 minutes'
        ))[1] / min(start_usd) - 1) * 100 as hour_pct
      from readings group by mint, reason, look_at
    ), results as (
      select due.mint, due.reason, due.at, paths.hour_pct, case
        when gap_at is not null or last_at is null
          or last_at < due.at + make_interval(mins => ${LOOK_HOURS * 60 - LONGEST_GAP_MINUTES})
          then 'unknown'
        when up_at is null and down_at is null then 'neither'
        when up_at < coalesce(down_at, 'infinity') then 'up'
        else 'down'
      end as outcome
      from due left join paths
        on paths.mint = due.mint and paths.reason = due.reason and paths.look_at = due.at
    )
    update coin_looks set outcome = results.outcome, hour_pct = results.hour_pct
    from results
    where coin_looks.mint = results.mint and coin_looks.reason = results.reason
      and coin_looks.at = results.at`.execute(database)
}

export async function lookResults(database: Database): Promise<LookResult[]> {
  const rows = await database
    .selectFrom('coin_looks')
    .select(({ fn }) => ['reason', fn.count<string>('mint').distinct().as('coins')])
    .select([
      sql<string>`count(*) filter (where outcome = 'up')`.as('up'),
      sql<string>`count(*) filter (where outcome = 'down')`.as('down'),
      sql<string>`count(*) filter (where outcome = 'neither')`.as('neither'),
      sql<string>`count(*) filter (where outcome = 'unknown')`.as('unknown'),
      sql<string>`count(*) filter (where outcome = 'pending')`.as('pending'),
      sql<string | null>`avg(hour_pct)`.as('hour_pct'),
    ])
    .where('reason', '<>', 'trial')
    .groupBy('reason')
    .execute()
  return rows.flatMap(({ reason, hour_pct, ...counts }) =>
    isLookReason(reason)
      ? [
          {
            reason,
            coins: Number(counts.coins),
            up: Number(counts.up),
            down: Number(counts.down),
            neither: Number(counts.neither),
            unknown: Number(counts.unknown),
            pending: Number(counts.pending),
            hourPct: hour_pct === null ? null : Number(hour_pct),
          },
        ]
      : [],
  )
}

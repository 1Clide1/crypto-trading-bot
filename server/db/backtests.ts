import { sql } from 'kysely'
import type { BacktestRun, Horizon, TestedCoin } from '../../shared/backtests.ts'
import type { CoinCounts } from '../../shared/types.ts'
import type { LabTrade } from '../engine/lab.ts'
import type { Database } from './connect.ts'

export interface ListedCoin {
  mint: string
  symbol: string
  priority: number
}
/** Once on the list a coin stays, also when it falls or dies. Otherwise only winners were left. */
export async function listCoins(database: Database, coins: ListedCoin[], now: number) {
  if (!coins.length) return
  await sql`
    insert into backtest_coins (mint, symbol, listed_at, listed_priority, seen_at, priority)
    select mint, symbol, ${new Date(now)}, priority, ${new Date(now)}, priority
    from jsonb_to_recordset(${JSON.stringify(coins)}::jsonb)
      as coin (mint text, symbol text, priority double precision)
    on conflict (mint) do update set seen_at = excluded.seen_at, priority = excluded.priority,
      listed_priority = coalesce(backtest_coins.listed_priority, excluded.priority)
  `.execute(database)
}
export async function listedSince(database: Database): Promise<Map<string, number>> {
  const { rows } = await sql<{ mint: string; listed_at: Date }>`
    select mint, listed_at from backtest_coins`.execute(database)
  return new Map(rows.map(({ mint, listed_at }) => [mint, listed_at.getTime()]))
}

export async function coinCounts(database: Database): Promise<CoinCounts> {
  const { rows } = await sql<CoinCounts>`
    select (select count(*) from coins)::int as found,
      (select count(*) from backtest_coins)::int as kept,
      (select count(*) from backtest_coins where exists (
        select from candle_series where candle_series.mint = backtest_coins.mint))::int
        as "withHistory"`.execute(database)
  return rows[0]!
}
const BATCH = 2_000
export async function saveRun(
  database: Database,
  run: BacktestRun,
  trades: { strategy: string; horizon: Horizon; trades: LabTrade[] }[],
) {
  const rows = trades.flatMap(({ strategy, horizon, trades: own }) =>
    own.map(({ mint, openedAt, closedAt, resultPct }) => ({
      ...{ strategy, horizon, mint, opened: openedAt, closed: closedAt, result: resultPct },
    })),
  )
  await database.transaction().execute(async (change) => {
    // The same prices give the same trades, so only those of the newest run are kept.
    await sql`delete from backtest_trades`.execute(change)
    for (const start of Array.from({ length: Math.ceil(rows.length / BATCH) }, (_, at) => at))
      await sql`
        insert into backtest_trades (strategy, horizon, mint, opened_at, closed_at, result_pct)
        select strategy, horizon, mint, to_timestamp(opened / 1000), to_timestamp(closed / 1000), result
        from jsonb_to_recordset(${JSON.stringify(rows.slice(start * BATCH, (start + 1) * BATCH))}::jsonb)
          as trade (strategy text, horizon text, mint text, opened double precision, closed double precision,
            result double precision)`.execute(change)
    await sql`insert into backtest_runs (at, found)
      values (${new Date(run.at)}, ${JSON.stringify(run)}::jsonb)`.execute(change)
  })
}

export async function lastRun(database: Database): Promise<BacktestRun | null> {
  const { rows } = await sql<{ found: BacktestRun }>`
    select found from backtest_runs order by at desc limit 1`.execute(database)
  return rows[0]?.found ?? null
}
export async function testedCoins(database: Database): Promise<TestedCoin[]> {
  const { rows } = await sql<TestedCoin>`
    with each as (
      select mint, strategy, horizon, count(*)::int as trades, avg(result_pct) as average
      from backtest_trades group by mint, strategy, horizon
    )
    select coin.mint, coin.symbol, coin.priority,
      extract(epoch from coin.listed_at)::float8 * 1000 as "listedAt",
      coalesce(sum(each.trades), 0)::int as trades,
      sum(each.average * each.trades) / sum(each.trades) as "averagePct",
      (array_agg(each.strategy order by each.average desc) filter (where each.trades > 0))[1]
        as "bestStrategy",
      (array_agg(each.horizon order by each.average desc) filter (where each.trades > 0))[1]
        as "bestHorizon",
      max(each.average) as "bestPct"
    from backtest_coins coin left join each using (mint)
    group by coin.mint order by coin.priority desc nulls last, coin.mint`.execute(database)
  return rows
}

import { sql } from 'kysely'
import type { BacktestRun, HistoryProgress, Horizon, TestedCoin } from '../../shared/backtests.ts'
import type { CoinCounts } from '../../shared/types.ts'
import type { LabTrade } from '../engine/lab.ts'
import { barsOf } from '../engine/filterTest.ts'
import type { DecidedCoin } from '../engine/filterTest.ts'
import type { CoinFacts, KnownCost } from '../engine/costs.ts'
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

const FEWEST_BARS = 6
/**
 * The prices the app saw itself, from its first decision about a coin on. Kept means that it was
 * shown in the feed at some moment, and counts from then.
 */
export async function decidedCoins(database: Database): Promise<DecidedCoin[]> {
  const { rows } = await sql<{
    mint: string
    is_kept: boolean
    reason: string | null
    seen: [number, number][]
  }>`
    with decided as (
      select mint, bool_or(in_feed) as is_kept,
        coalesce(min(at) filter (where in_feed), min(at)) as since
      from prices where in_feed is not null group by mint
    )
    select prices.mint, decided.is_kept,
      (select coin_looks.reason from coin_looks where coin_looks.mint = prices.mint
        and coin_looks.reason not in ('trial', 'wallets', 'wanted')
        order by coin_looks.at limit 1) as reason,
      jsonb_agg(jsonb_build_array(extract(epoch from prices.at) * 1000, price_usd)
        order by prices.at) as seen
    from prices join decided using (mint) where prices.at >= decided.since
    group by prices.mint, decided.is_kept`.execute(database)
  return rows
    .map(({ mint, is_kept, reason, seen }) => ({
      ...{ mint, isKept: is_kept, reason },
      bars: barsOf(seen.map(([at, priceUsd]) => ({ at, priceUsd }))),
    }))
    .filter(({ bars }) => bars.length >= FEWEST_BARS)
}
export async function knownCosts(database: Database): Promise<KnownCost[]> {
  // The quote covers both ways. What was paid is used when that was more.
  const { rows } = await sql<KnownCost>`
    select mint, greatest(round_trip_pct, 100 * fees_usd / cost_usd)::float8 as "costPct"
    from trades where status = 'closed' and cost_usd > 0 and round_trip_pct is not null`.execute(
    database,
  )
  return rows
}
export async function coinFacts(database: Database): Promise<CoinFacts[]> {
  const { rows } = await sql<CoinFacts>`
    select coins.mint, coins.transfer_fee_pct::float8 as "transferFeePct",
      (select liquidity_usd::float8 from prices where prices.mint = coins.mint
        and liquidity_usd > 0 order by at desc limit 1) as "liquidityUsd"
    from coins`.execute(database)
  return rows
}
export async function saveLimit(database: Database, host: string, at: number, askAgainAt: number) {
  await sql`insert into source_limits (host, at, ask_again_at)
    values (${host}, ${new Date(at)}, ${new Date(Math.max(at, askAgainAt))})
    on conflict do nothing`.execute(database)
}
/** A coin counts as read once its days and hours are there. Minutes follow later. */
export async function historyProgress(database: Database): Promise<HistoryProgress> {
  const { rows } = await sql<{
    kept: number
    kept_read: number
    filtered: number
    filtered_read: number
    candles: number
    last_hour: number
    at: Date | null
    ask_again_at: Date | null
    today: number
  }>`
    with coin as (
      select coins.mint, tested.mint is not null as is_kept,
        (select count(*) from candle_series as series where series.mint = coins.mint
          and series.minutes in (60, 1440) and series.read_at is not null) = 2 as is_read
      from coins left join backtest_coins as tested using (mint)
      where tested.mint is not null or exists (select from prices where prices.mint = coins.mint)
    ), refused as (
      select * from source_limits where host = 'api.geckoterminal.com' order by at desc limit 1
    )
    select count(*) filter (where is_kept)::int as kept,
      count(*) filter (where is_kept and is_read)::int as kept_read,
      count(*) filter (where not is_kept)::int as filtered,
      count(*) filter (where not is_kept and is_read)::int as filtered_read,
      (select count(*) from candles)::int as candles,
      (select count(*) from candle_series where read_at > now() - interval '1 hour')::int as last_hour,
      (select at from refused) as at, (select ask_again_at from refused) as ask_again_at,
      (select count(*) from source_limits where host = 'api.geckoterminal.com'
        and at > now() - interval '24 hours')::int as today
    from coin`.execute(database)
  const row = rows[0]!
  return {
    kept: { coins: row.kept, read: row.kept_read },
    filtered: { coins: row.filtered, read: row.filtered_read },
    ...{ candles: row.candles, lastHour: row.last_hour },
    limit:
      row.at && row.ask_again_at
        ? { at: row.at.getTime(), askAgainAt: row.ask_again_at.getTime(), today: row.today }
        : null,
  }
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

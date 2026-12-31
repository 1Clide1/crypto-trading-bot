import { sql } from 'kysely'
import type { Database } from './connect.ts'
import { LAB_DONE } from './labResults.ts'

/** What the database holds of each part, to see whether it is still being filled. */
export interface Filled {
  candles: number
  candleCoins: number
  /** Minutes since a coin's history was last read, without Bitcoin and SOL. null: never. */
  candleMinutes: number | null
  /** Histories of coins that should have been read again by now. */
  candlesDue: number
  /** Coins met more than a day ago that still have no history at all. */
  coinsWaiting: number
  /** Minutes since the strategies were last tested to the end. null: never. */
  testMinutes: number | null
  /** Minutes since the newest one. null: there is none. */
  priceMinutes: number | null
  walletTrades: number
  bundlerChecks: number
  tests: number
}
export async function filled(database: Database): Promise<Filled> {
  const { rows } = await sql<Filled>`select
    (select count(*) from candles)::float8 as candles,
    (select count(distinct series_id) from candles)::int as "candleCoins",
    (select extract(epoch from now() - max(read_at)) / 60 from candle_series where mint is not null)::float8
      as "candleMinutes",
    -- A launchpad that was switched off since is never read again, so its coins are not late.
    (select count(*) from candle_series
      join coins on coins.mint = candle_series.mint
      left join launchpads on launchpads.id = coins.launchpad_id
      where read_at < now() - interval '8 days'
        and launchpads.access is distinct from 'off')::int as "candlesDue",
    -- The same coins that the reading itself looks for.
    (select count(*) from coins
      join launchpads on launchpads.id = coins.launchpad_id and launchpads.access <> 'off'
      where coins.first_seen_at < now() - interval '1 day'
        and exists (select from prices where prices.mint = coins.mint and mcap_usd >= 1000000)
        and not exists (select from candle_series
          where candle_series.mint = coins.mint and read_at is not null))::int as "coinsWaiting",
    (select extract(epoch from now() - changed_at) / 60 from settings where id = ${LAB_DONE})::float8 as "testMinutes",
    (select extract(epoch from now() - max(at)) / 60 from prices)::float8 as "priceMinutes",
    (select count(*) from wallet_trades)::float8 as "walletTrades",
    (select count(*) from bundler_checks)::float8 as "bundlerChecks",
    (select count(*) from backtests)::int as tests`.execute(database)
  return rows[0]!
}

/** The newest finished trade the app should show: of the pool, since the last start from zero. */
export async function newestTrade(
  database: Database,
): Promise<{ id: string; pnlUsd: number; hasCosts: boolean; hasDecision: boolean } | null> {
  const { rows } = await sql<{
    id: string
    pnlUsd: number
    hasCosts: boolean
    hasDecision: boolean
  }>`
    select trades.id, pnl_usd::float8 as "pnlUsd",
      (select count(distinct side) from trade_costs where trade_id = trades.id) = 2 as "hasCosts",
      decision_id is not null as "hasDecision"
    from trades join pools on pools.id = pool_id
    where trades.status = 'closed' and pools.kind = 'pool'
      and (pools.end_reason is null or pools.end_reason = 'empty')
    order by closed_at desc limit 1`.execute(database)
  return rows[0] ?? null
}

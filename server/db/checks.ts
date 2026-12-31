import { sql } from 'kysely'
import type { Database } from './connect.ts'

/** What the database holds of each part, to see whether it is still being filled. */
export interface Filled {
  candles: number
  candleCoins: number
  /** Minutes since a coin's history was last read, without Bitcoin and SOL. null: never. */
  candleMinutes: number | null
  /** Minutes since a test last ended. null: never. */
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
    (select extract(epoch from now() - max(at)) / 60 from backtests)::float8 as "testMinutes",
    (select extract(epoch from now() - max(at)) / 60 from prices)::float8 as "priceMinutes",
    (select count(*) from wallet_trades)::float8 as "walletTrades",
    (select count(*) from bundler_checks)::float8 as "bundlerChecks",
    (select count(*) from backtests)::int as tests`.execute(database)
  return rows[0]!
}

/** The newest finished trade the app should show: of the pool, since the last start from zero. */
export async function newestTrade(
  database: Database,
): Promise<{ id: string; pnlUsd: number; costs: number; hasDecision: boolean } | null> {
  const { rows } = await sql<{ id: string; pnlUsd: number; costs: number; hasDecision: boolean }>`
    select trades.id, pnl_usd::float8 as "pnlUsd",
      (select count(*) from trade_costs where trade_costs.trade_id = trades.id)::int as costs,
      decision_id is not null as "hasDecision"
    from trades join pools on pools.id = pool_id
    where trades.status = 'closed' and pools.kind = 'pool' and pools.end_reason is distinct from 'cleared'
    order by closed_at desc limit 1`.execute(database)
  return rows[0] ?? null
}

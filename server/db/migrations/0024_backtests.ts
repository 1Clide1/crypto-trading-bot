import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** Every coin that was good enough to be tested, every simulated trade, and what each run found. */
export const backtests: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`
      create table backtest_coins (
        mint text primary key,
        symbol text not null,
        listed_at timestamptz not null,
        -- Empty: met before the Priority was saved.
        listed_priority double precision,
        seen_at timestamptz not null check (seen_at >= listed_at),
        priority double precision
      )`.execute(db)
    await sql`
      insert into backtest_coins (mint, symbol, listed_at, seen_at)
      select prices.mint, coalesce(max(coins.symbol), '?'), min(prices.at), max(prices.at)
      from prices join coins using (mint) where prices.in_feed group by prices.mint`.execute(db)
    await sql`
      create table backtest_trades (
        strategy text not null,
        horizon text not null check (horizon in ('day', 'week', 'month', 'quarter', 'year')),
        mint text not null,
        opened_at timestamptz not null,
        closed_at timestamptz not null check (closed_at >= opened_at),
        result_pct double precision not null check (result_pct >= -100),
        primary key (strategy, horizon, mint, opened_at)
      )`.execute(db)
    await sql`create index on backtest_trades (mint)`.execute(db)
    await sql`
      create table backtest_runs (at timestamptz primary key, found jsonb not null)`.execute(db)
    await sql`do $$ begin
      if exists (select from pg_roles where rolname = 'desk_agents') then
        grant select on backtest_coins, backtest_trades, backtest_runs to desk_agents;
      end if;
    end $$`.execute(db)
  },
}

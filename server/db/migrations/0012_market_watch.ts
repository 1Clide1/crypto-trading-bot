import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

const WATCH = `
create table market_moods (
  at timestamptz primary key,
  fear_greed integer check (fear_greed between 0 and 100),
  btc_share_pct numeric check (btc_share_pct between 0 and 100),
  total_usd numeric check (total_usd >= 0),
  beat_btc_pct numeric check (beat_btc_pct between 0 and 100),
  watched jsonb not null
);
create table coin_earnings (
  mint text not null references coins,
  checked_at timestamptz not null,
  name text not null,
  revenue_30d_usd numeric,
  to_holders_30d_usd numeric,
  primary key (mint, checked_at)
);
do $$ begin
  if exists (select from pg_roles where rolname = 'desk_agents') then
    grant select on market_moods, coin_earnings to desk_agents;
  end if;
end $$;
`

/** The state of the whole market over time, and what the projects behind coins earn. */
export const marketWatch: Migration = {
  async up(db: Kysely<unknown>) {
    await sql.raw(WATCH).execute(db)
  },
}

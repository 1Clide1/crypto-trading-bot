import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

const LOOKS = `
create table coin_looks (
  mint text not null references coins,
  at timestamptz not null,
  reason text not null,
  price_usd numeric not null check (price_usd > 0),
  outcome text not null default 'pending'
    check (outcome in ('pending', 'up', 'down', 'neither', 'unknown')),
  hour_pct numeric check (hour_pct >= -100),
  primary key (mint, reason, at)
);
create index coin_looks_pending on coin_looks (at) where outcome = 'pending';
do $$ begin
  if exists (select from pg_roles where rolname = 'desk_agents') then
    grant select on coin_looks to desk_agents;
  end if;
end $$;
`

/** Every coin the desk looked at, bought or not, and what became of it. */
export const coinLooks: Migration = {
  async up(db: Kysely<unknown>) {
    await sql.raw(LOOKS).execute(db)
  },
}

import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

const LISTINGS = `
alter table coins add column listings_checked_at timestamptz;
create table exchange_listings (
  mint text not null references coins,
  exchange text not null,
  first_seen_at timestamptz not null,
  -- False when it was already there at the first look, so its real age is not known.
  is_new boolean not null,
  primary key (mint, exchange)
);
alter table background_trades
  add column listings integer check (listings >= 0),
  add column newest_listing_days numeric check (newest_listing_days >= 0);
do $$ begin
  if exists (select from pg_roles where rolname = 'desk_agents') then
    grant select on exchange_listings to desk_agents;
  end if;
end $$;
`

export const exchangeListings: Migration = {
  async up(db: Kysely<unknown>) {
    await sql.raw(LISTINGS).execute(db)
  },
}

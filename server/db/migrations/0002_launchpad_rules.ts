import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/**
 * The database refuses a buy the app should never have made: a coin under $1M, from a launchpad
 * that is not fully on, or whose origin is unknown. Saving a trade it already has is not a buy, so
 * open trades are kept up to date after their launchpad is switched off.
 */
const RULE = `
create table launchpad_switches (
  launchpad_id text not null references launchpads,
  at timestamptz not null,
  was text not null check (was in ('off', 'test', 'full')),
  access text not null check (access in ('off', 'test', 'full')),
  primary key (launchpad_id, at)
);
create function check_new_trade() returns trigger language plpgsql as $$
declare
  pad text := (select launchpad_id from coins where coins.mint = new.mint);
  launchpad_access text;
begin
  if exists (select 1 from trades where id = new.id) then
    return new;
  end if;
  -- What the switch said when the coin was bought, however late the trade arrives.
  launchpad_access := coalesce(
    (select access from launchpad_switches
      where launchpad_id = pad and at <= new.opened_at order by at desc limit 1),
    (select was from launchpad_switches where launchpad_id = pad order by at limit 1),
    (select access from launchpads where launchpads.id = pad),
    'unknown');
  if launchpad_access <> 'full' then
    raise exception 'This launchpad may not be bought from (%).', launchpad_access;
  end if;
  if new.entry_mcap_usd is null or new.entry_mcap_usd < 1000000 then
    raise exception 'A coin under $1,000,000 may not be bought.';
  end if;
  return new;
end $$;
create trigger check_new_trade before insert on trades
  for each row when (new.status = 'open') execute function check_new_trade();
create index prices_mint_at on prices (mint, at desc);
`

export const launchpadRules: Migration = {
  async up(db: Kysely<unknown>) {
    await sql.raw(RULE).execute(db)
  },
}

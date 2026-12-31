import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** A coin worth $1M about an hour after it was made is treated as a scam, and never bought. */
const RULE = `
alter table coins
  add column early_rise text check (early_rise in ('fine', 'jumped')),
  add column early_peak_usd numeric check (early_peak_usd >= 0),
  add column early_checked_at timestamptz,
  add check ((early_rise is null) = (early_checked_at is null));
create function check_early_rise() returns trigger language plpgsql as $$
begin
  if exists (select 1 from trades where id = new.id) then
    return new;
  end if;
  if exists (
    select 1 from coins
    where coins.mint = new.mint and early_rise = 'jumped' and early_checked_at <= new.opened_at
  ) then
    raise exception 'A coin that was worth $1,000,000 about an hour after it was made may not be bought.';
  end if;
  return new;
end $$;
create trigger check_early_rise before insert on trades
  for each row when (new.status = 'open') execute function check_early_rise();
`

export const earlyRise: Migration = {
  async up(db: Kysely<unknown>) {
    await sql.raw(RULE).execute(db)
  },
}

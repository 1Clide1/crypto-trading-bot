import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** One balance for the whole app. The four old ones and their trades stay as history. */
const POOL = `
do $$ begin
  if exists (
    select 1 from trades join pools on pools.id = trades.pool_id
    where pools.kind = 'bank' and trades.status = 'open'
  ) then
    raise exception 'A trade of an old balance is still open. Close it with the earlier version first.';
  end if;
end $$;
alter table pools
  add column number integer unique check (number > 0),
  add column end_reason text check (end_reason in ('empty', 'cleared', 'archived')),
  add column active_version_id text references strategy_versions,
  add column strategy_since timestamptz,
  add column strategy_start_usd numeric check (strategy_start_usd >= 0),
  add column peak_usd numeric check (peak_usd >= 0);
update pools set status = 'closed', ended_at = now(), end_reason = 'archived'
  where kind = 'bank' and status <> 'closed';
alter table pools
  add check (kind <> 'pool' or num_nulls(
    number, active_version_id, strategy_since, strategy_start_usd, peak_usd) = 0),
  add check (kind <> 'pool' or (status = 'closed') = (end_reason is not null));
`

export const onePool: Migration = {
  async up(db: Kysely<unknown>) {
    await sql.raw(POOL).execute(db)
  },
}

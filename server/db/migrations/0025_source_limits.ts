import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** When a free source refused because it was asked too often, and when it was asked again. */
export const sourceLimits: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`
      create table source_limits (
        host text not null,
        at timestamptz not null,
        ask_again_at timestamptz not null check (ask_again_at >= at),
        primary key (host, at)
      )`.execute(db)
    await sql`do $$ begin
      if exists (select from pg_roles where rolname = 'desk_agents') then
        grant select on source_limits to desk_agents;
      end if;
    end $$`.execute(db)
  },
}

import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** Trades the user chose. They never count as a result of a strategy or a model. */
export const userTrades: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table trades drop constraint trades_picked_by_check`.execute(db)
    await sql`alter table trades add constraint trades_picked_by_check
      check (picked_by in ('rule', 'agents', 'both', 'user'))`.execute(db)
  },
}

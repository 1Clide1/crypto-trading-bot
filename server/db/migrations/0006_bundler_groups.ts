import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** How many wallets each group has and what it holds, largest first. */
export const bundlerGroups: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table bundler_checks add column group_shares jsonb`.execute(db)
  },
}

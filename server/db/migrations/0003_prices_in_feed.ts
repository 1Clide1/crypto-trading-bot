import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** Whether the coin was in the lists at that moment, or only followed after it left. */
export const pricesInFeed: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table prices add column in_feed boolean`.execute(db)
  },
}

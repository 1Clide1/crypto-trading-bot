import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** How a followed coin is sold, when the loop had changed that. Empty: as the author wrote it. */
export const wayOfSelling: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table background_trades add column exit_plan jsonb`.execute(db)
  },
}

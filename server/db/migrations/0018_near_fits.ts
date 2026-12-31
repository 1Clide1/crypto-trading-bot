import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** How close a bought coin was to what the rules ask. Empty: it met them all, or it was not measured. */
export const nearFits: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table trades add column fit_pct numeric check (fit_pct between 0 and 100)`.execute(
      db,
    )
  },
}

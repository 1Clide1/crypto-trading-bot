import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** A listing that disappears is kept with its first date, so that coming back does not look new. */
export const listingsGone: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table exchange_listings add column gone_at timestamptz`.execute(db)
  },
}

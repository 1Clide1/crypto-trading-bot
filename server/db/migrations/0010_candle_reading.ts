import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** When a history was last read, and how far back it went. */
export const candleReading: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table candle_series add column read_at timestamptz, add column note text`.execute(
      db,
    )
  },
}

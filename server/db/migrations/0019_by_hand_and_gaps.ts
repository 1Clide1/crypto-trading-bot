import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/**
 * What the user had won or lost by hand when a strategy took over, so only the change since then is
 * taken off its result. And when a wallet was not watched, because its sales then are unknown.
 */
export const byHandAndGaps: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table pools add column strategy_start_by_hand_usd numeric not null default 0`.execute(
      db,
    )
    await sql`alter table tracked_wallets add column gaps jsonb not null default '[]'`.execute(db)
  },
}

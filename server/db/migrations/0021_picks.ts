import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** Coins a model picked out of the feed by itself. Empty: the rule of the strategy wanted it. */
export const agentPicks: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table background_trades add column pick jsonb`.execute(db)
  },
}

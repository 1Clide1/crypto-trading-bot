import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** Which model did which job, and what it cost. Calls from before keep these unknown. */
export const modelCosts: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`
      alter table usage_calls
        add column model text,
        add column job text,
        add column tokens_in integer check (tokens_in >= 0),
        add column tokens_out integer check (tokens_out >= 0),
        add column cost_usd numeric check (cost_usd >= 0)`.execute(db)
  },
}

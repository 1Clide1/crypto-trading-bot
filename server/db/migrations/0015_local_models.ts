import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

const TABLES = ['briefings', 'model_answers', 'usage_calls', 'model_trials'] as const

/** Models on this computer answer the same questions as the others, and are saved the same way. */
export const localModels: Migration = {
  async up(db: Kysely<unknown>) {
    for (const table of TABLES) {
      const name = sql.raw(`${table}_provider_check`)
      await sql`alter table ${sql.raw(table)} drop constraint ${name}`.execute(db)
      await sql`alter table ${sql.raw(table)} add constraint ${name}
        check (provider in ('claude', 'grok', 'gemini', 'openai', 'local'))`.execute(db)
    }
  },
}

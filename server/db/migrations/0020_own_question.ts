import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** What the models were asked. Empty: whether it gains 10% before it loses 10%, within an hour. */
export const ownQuestion: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table decisions
      add column target_pct numeric check (target_pct > 0),
      add column stop_pct numeric check (stop_pct > 0),
      add column within_minutes integer check (within_minutes > 0),
      add constraint decisions_question_whole check (
        (target_pct is null) = (stop_pct is null) and (stop_pct is null) = (within_minutes is null)
      )`.execute(db)
  },
}

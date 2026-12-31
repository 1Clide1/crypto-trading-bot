import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** A test on prices from after the rules were fixed, next to the ones on older prices. */
export const futureTests: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table backtests drop constraint backtests_stage_check`.execute(db)
    await sql`alter table backtests add constraint backtests_stage_check
      check (stage in ('backtest-1', 'backtest-2', 'blind', 'future', 'system'))`.execute(db)
  },
}

import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { z } from 'zod'
import type { ExitPlan, Improvement } from '../../shared/types.ts'
import type { Attempt } from '../engine/improve.ts'
import type { Database } from './connect.ts'

const exitPlan = z.strictObject({
  stopPct: z.number().positive().max(100),
  takeProfits: z.array(
    z.strictObject({ atPct: z.number().positive(), sellFraction: z.number().positive().max(1) }),
  ),
  trail: z
    .strictObject({ armPct: z.number().positive(), trailPct: z.number().positive() })
    .nullable(),
  maxHoldMinutes: z.number().positive(),
})
const change = z.looseObject({ exit: exitPlan, before: exitPlan })

export interface Kept {
  id: string
  exit: ExitPlan
  /** What it replaced. */
  before: ExitPlan
  /** Prices from after this moment are new to it. */
  since: number
}
/** The newest change to a strategy that still holds. A strategy that was rewritten has none. */
export async function keptChange(database: Database, root: string): Promise<Kept | null> {
  const row = await database
    .selectFrom('improvements')
    .select(['id', 'change', 'at'])
    .where('status', '=', 'kept')
    .where(sql<string>`change ->> 'root'`, '=', root)
    .orderBy('at', 'desc')
    .executeTakeFirst()
  if (!row) return null
  const { exit, before } = change.parse(row.change)
  return { id: row.id, exit, before, since: row.at.getTime() }
}

/** Which of these were tried before, whatever came of it. */
export async function triedBefore(database: Database, versions: string[]): Promise<Set<string>> {
  if (!versions.length) return new Set()
  const rows = await database
    .selectFrom('improvements')
    .select('fingerprint')
    .where('fingerprint', 'in', versions)
    .execute()
  return new Set(rows.map(({ fingerprint }) => fingerprint))
}
/** How many ideas a strategy had so far, whatever came of them. */
export async function triesOf(database: Database, root: string): Promise<number> {
  const { tries } = await database
    .selectFrom('improvements')
    .select(({ fn }) => fn.countAll<string>().as('tries'))
    .where(sql<string>`change ->> 'root'`, '=', root)
    .executeTakeFirstOrThrow()
  return Number(tries)
}
export async function triesSince(database: Database, from: number): Promise<number> {
  const { tries } = await database
    .selectFrom('improvements')
    .select(({ fn }) => fn.countAll<string>().as('tries'))
    .where('at', '>=', new Date(from))
    .executeTakeFirstOrThrow()
  return Number(tries)
}

export async function saveAttempt(
  database: Database,
  own: { root: string; fromVersion: string; toVersion: string; before: ExitPlan },
  attempt: Attempt,
  now: number,
): Promise<void> {
  const { label, exit, averagePct, beforePct, trades, isBetter, why } = attempt
  await database
    .insertInto('improvements')
    .values({
      ...{ id: randomUUID(), at: new Date(now), area: 'exit', idea: label },
      change: JSON.stringify({
        ...{ root: own.root, exit, before: own.before, averagePct, beforePct, trades },
      }),
      ...{ fingerprint: own.toVersion, status: isBetter ? 'kept' : 'rejected', reason: why },
      ...{ from_version: own.fromVersion, to_version: isBetter ? own.toVersion : null },
      finished_at: new Date(now),
    })
    .execute()
}
export async function undo(database: Database, id: string, why: string, now: number) {
  await database
    .updateTable('improvements')
    .set({ status: 'undone', reason: why, finished_at: new Date(now) })
    .where('id', '=', id)
    .where('status', '=', 'kept')
    .execute()
}

/** The newest first, for the analytics. */
export async function improvements(database: Database, most = 50): Promise<Improvement[]> {
  const { rows } = await sql<Omit<Improvement, 'at'> & { at: Date }>`
    select improvements.id, improvements.at, strategies.name as strategy, idea,
      improvements.status, coalesce(improvements.reason, '') as why,
      (change ->> 'averagePct')::float8 as "averagePct",
      (change ->> 'beforePct')::float8 as "beforePct"
    from improvements
    join strategy_versions on strategy_versions.id = from_version
    join strategies on strategies.id = strategy_id
    where area = 'exit'
    order by improvements.at desc limit ${most}`.execute(database)
  return rows.map((row) => ({ ...row, at: row.at.getTime() }))
}

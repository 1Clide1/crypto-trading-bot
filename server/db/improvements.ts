import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { z } from 'zod'
import type { Adopted, ExitPlan, Improvement } from '../../shared/types.ts'
import type { Attempt } from '../engine/improve.ts'
import type { Database } from './connect.ts'
import { exitPlan } from './records.ts'

const change = z.looseObject({
  ...{ root: z.string(), exit: exitPlan, before: exitPlan },
  /** When it had also won on prices from after it. The paper pool uses it from then on. */
  adoptedAt: z.number().optional(),
  /** What the paper pool used until then. */
  instead: exitPlan.optional(),
})

export interface Kept {
  id: string
  exit: ExitPlan
  /** What it replaced. */
  before: ExitPlan
  /** Prices from after this moment are new to it. */
  since: number
  /** Since when the paper pool uses it, and what it used before. null: it does not. */
  inUse: { since: number; instead: ExitPlan } | null
}
/** The changes to a strategy that still hold, the newest first. A rewritten strategy has none. */
export async function keptChanges(database: Database, root: string): Promise<Kept[]> {
  const rows = await database
    .selectFrom('improvements')
    .select(['id', 'change', 'at'])
    .where('status', '=', 'kept')
    .where(sql<string>`change ->> 'root'`, '=', root)
    .orderBy('at', 'desc')
    .execute()
  return rows.map(({ id, at, change: saved }) => {
    const { exit, before, adoptedAt, instead = before } = change.parse(saved)
    const inUse = adoptedAt === undefined ? null : { since: adoptedAt, instead }
    return { id, exit, before, since: at.getTime(), inUse }
  })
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
/**
 * How many ideas were decided on the prices of now, whatever came of them. Once hidden prices became
 * normal ones, ideas are decided on new prices, and the count begins anew.
 */
export async function triesOf(database: Database, root: string): Promise<number> {
  const { tries } = await database
    .selectFrom('improvements')
    .select(({ fn }) => fn.countAll<string>().as('tries'))
    .where(sql<string>`change ->> 'root'`, '=', root)
    .where(
      sql<boolean>`at > coalesce((select max(opened_at) from blind.blocks), '-infinity'::timestamptz)`,
    )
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

/** The paper pool uses it from now on, instead of what it used until now. */
export async function adopt(
  database: Database,
  id: string,
  instead: ExitPlan,
  why: string,
  now: number,
) {
  await database
    .updateTable('improvements')
    .set({
      change: sql`change || jsonb_build_object('adoptedAt', ${now}::float8, 'instead', ${JSON.stringify(instead)}::jsonb)`,
      ...{ reason: why, finished_at: new Date(now) },
    })
    .where('id', '=', id)
    .where('status', '=', 'kept')
    .execute()
}
export interface AdoptedChange extends Omit<Adopted, 'strategy'> {
  /** The strategy as it was written. After a rewrite the change no longer belongs to it. */
  root: string
}
/** The newest change of each strategy that the paper pool may use. */
export async function adoptedChanges(database: Database): Promise<AdoptedChange[]> {
  const rows = await database
    .selectFrom('improvements')
    .select(['change', 'reason'])
    .where('status', '=', 'kept')
    .where(sql<boolean>`change ? 'adoptedAt'`)
    .orderBy('at', 'desc')
    .execute()
  const found = rows.map(({ change: saved, reason }) => {
    const { root, exit, adoptedAt } = change.parse(saved)
    return { root, exit, since: adoptedAt!, why: reason ?? '' }
  })
  return [...new Map(found.toReversed().map((own) => [own.root, own])).values()]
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

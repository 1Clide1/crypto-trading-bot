import { sql } from 'kysely'
import { z } from 'zod'
import type { VersionResults } from '../../shared/resultVersions.ts'
import type { Database } from './connect.ts'

const PREFIX = 'results-'
const row = z.object({
  ...{ name: z.string(), measured: z.number().int().nonnegative() },
  ...{ averagePct: z.number().nullable(), wonPct: z.number().nullable() },
  verdict: z.enum(['makes money', 'loses money', 'needs more data']),
})
const saved = z.array(z.object({ title: z.string(), rows: z.array(row) }))

/** Written over on every day of the same version, so each keeps what was known on its last one. */
export async function saveVersion(
  database: Database,
  { version, at, groups }: VersionResults,
): Promise<void> {
  const values = { value: JSON.stringify(groups), changed_at: new Date(at) }
  await database
    .insertInto('settings')
    .values({ id: PREFIX + version, ...values })
    .onConflict((conflict) => conflict.column('id').doUpdateSet(values))
    .execute()
}

/** The newest version first. */
export async function resultVersions(database: Database): Promise<VersionResults[]> {
  const rows = await database
    .selectFrom('settings')
    .select(['id', 'value', 'changed_at'])
    .where(sql<boolean>`starts_with(id, ${PREFIX})`)
    .orderBy('changed_at', 'desc')
    .execute()
  return rows.flatMap(({ id, value, changed_at }) => {
    const groups = saved.safeParse(value)
    return groups.success
      ? [{ version: id.slice(PREFIX.length), at: changed_at.getTime(), groups: groups.data }]
      : []
  })
}

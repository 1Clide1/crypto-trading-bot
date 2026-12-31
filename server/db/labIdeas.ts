import { z } from 'zod'
import type { LabInfo, ModelIdea } from '../agents/ideas.ts'
import type { Database } from './connect.ts'
import { exitPlan } from './records.ts'

/** What the lab and the app tell each other. The lab runs in a process of its own. */
const [STRATEGIES_ID, IDEAS_ID] = ['lab-strategies', 'lab-ideas']
const infos = z.array(
  z.object({
    ...{ name: z.string(), style: z.enum(['day', 'swing', 'hold']) },
    ...{ exit: exitPlan, original: exitPlan },
  }),
)
const ideas = z.array(z.object({ strategy: z.string(), label: z.string(), exit: exitPlan }))

async function write(database: Database, id: string, value: unknown, now: number) {
  const values = { value: JSON.stringify(value), changed_at: new Date(now) }
  await database
    .insertInto('settings')
    .values({ id, ...values })
    .onConflict((conflict) => conflict.column('id').doUpdateSet(values))
    .execute()
}
const read = (database: Database, id: string) =>
  database
    .selectFrom('settings')
    .select(['value', 'changed_at'])
    .where('id', '=', id)
    .executeTakeFirst()

export const saveLabInfos = (database: Database, own: LabInfo[], now: number) =>
  write(database, STRATEGIES_ID, own, now)
export async function labInfos(database: Database): Promise<LabInfo[]> {
  const found = infos.safeParse((await read(database, STRATEGIES_ID))?.value)
  return found.success ? found.data : []
}
export const saveIdeas = (database: Database, own: ModelIdea[], now: number) =>
  write(database, IDEAS_ID, own, now)
/** The newest ideas of a model, and when it was asked. null: never. */
export async function modelIdeas(
  database: Database,
): Promise<{ at: number; ideas: ModelIdea[] } | null> {
  const row = await read(database, IDEAS_ID)
  if (!row) return null
  const found = ideas.safeParse(row.value)
  return { at: row.changed_at.getTime(), ideas: found.success ? found.data : [] }
}

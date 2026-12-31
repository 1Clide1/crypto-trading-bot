import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { ExamResult } from '../../shared/exams.ts'
import type { ProviderId } from '../../shared/types.ts'
import type { Database } from './connect.ts'

/** Every exam is kept, so it shows whether a change to the harness helped. */
export async function saveExam(
  database: Database,
  provider: ProviderId,
  { model, job, together, asked, right, unusable, usualMs, slowMs, at, example }: ExamResult,
): Promise<void> {
  const whole = (value: number | null) => (value === null ? null : Math.round(value))
  await database
    .insertInto('agent_exams')
    .values({
      ...{ id: randomUUID(), at: new Date(at), provider, model, job, together, asked, unusable },
      ...{ right_answers: right, usual_ms: whole(usualMs), slow_ms: whole(slowMs), example },
    })
    .execute()
}
/** The newest result of each model, job and number at once. */
export async function examResults(database: Database): Promise<ExamResult[]> {
  const { rows } = await sql<Omit<ExamResult, 'at'> & { at: Date }>`
    select distinct on (model, job, together) model, job, together, asked,
      right_answers as "right", unusable, usual_ms as "usualMs", slow_ms as "slowMs", at, example
    from agent_exams order by model, job, together, at desc`.execute(database)
  return rows.map((row) => ({ ...row, at: row.at.getTime() }))
}

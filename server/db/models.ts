import { sql } from 'kysely'
import type { ModelScore } from '../../shared/types.ts'
import type { Database } from './connect.ts'

/** What each model costs for each job, how fast it is, and how often it was right. */
export async function modelScores(database: Database): Promise<ModelScore[]> {
  const { rows } = await sql<{
    provider: string
    model: string
    job: string
    calls: number
    failed: number
    usual_ms: number | null
    slow_ms: number | null
    tokens: number | null
    cost_usd: number | null
    graded: number
    error: number | null
  }>`
    with accuracy as (
      select provider, model, count(*)::int as graded,
        avg(power(p_up_first - outcome::int, 2))::float8 as error
      from model_answers join decisions on decisions.id = decision_id
      where outcome is not null and p_up_first is not null
      group by provider, model
    ), work as (
      select provider, model, job, count(*)::int as calls,
        count(*) filter (where not is_ok)::int as failed,
        percentile_cont(0.5) within group (order by latency_ms) filter (where is_ok) as usual_ms,
        percentile_cont(0.9) within group (order by latency_ms) filter (where is_ok) as slow_ms,
        (avg(tokens) filter (where is_ok))::float8 as tokens,
        avg(cost_usd)::float8 as cost_usd
      from usage_calls where model is not null and job is not null
      group by provider, model, job
    )
    select work.*, coalesce(graded, 0) as graded, error
    from work left join accuracy on accuracy.provider = work.provider
      and accuracy.model = work.model and work.job in ('judge', 'check')
    order by calls desc, provider, model, job`.execute(database)
  return rows.map((row) => ({
    provider: row.provider,
    model: row.model,
    job: row.job,
    calls: row.calls,
    failed: row.failed,
    usualMs: row.usual_ms,
    slowMs: row.slow_ms,
    tokens: row.tokens,
    costUsd: row.cost_usd,
    graded: row.graded,
    error: row.error,
  }))
}

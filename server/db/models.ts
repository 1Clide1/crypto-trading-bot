import { sql } from 'kysely'
import type { ModelPair, ModelPrice } from '../../shared/modelAdvice.ts'
import { BRIEFED } from '../../shared/modelNames.ts'
import type { BriefingScore, ModelScore, TrialScore } from '../../shared/types.ts'
import type { TrialQuestion } from '../agents/judges.ts'
import type { Database } from './connect.ts'

/**
 * A failure is saved with the short name that was asked for, such as "haiku", and an answer with the
 * full one. This gives a failure the full name of the model that last answered to it.
 */
const named = (table: string) =>
  sql.raw(`names as (
    select asked.provider, asked.model, (
      select answered.model from ${table} as answered
      where answered.provider = asked.provider and answered.model like '%-' || asked.model || '-%'
        and answered.model not like '%${BRIEFED}'
      order by answered.at desc limit 1
    ) as full_model
    from (select distinct provider, model from ${table}) as asked
  ), named as (
    select own.*, coalesce(names.full_model, own.model) as full_model
    from ${table} as own left join names using (provider, model)
  )`)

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
    guessing: number | null
  }>`
    with accuracy as (
      select provider, model, count(*)::int as graded,
        avg(power(p_up_first - outcome::int, 2))::float8 as error,
        avg(power(coalesce(stop_pct / (target_pct + stop_pct), 0.5) - outcome::int, 2))::float8
          as guessing
      from model_answers join decisions on decisions.id = decision_id
      where outcome is not null and p_up_first is not null
      group by provider, model
    ), ${named('usage_calls')}, work as (
      select provider, full_model as model, job, count(*)::int as calls,
        count(*) filter (where not is_ok)::int as failed,
        percentile_cont(0.5) within group (order by latency_ms) filter (where is_ok) as usual_ms,
        percentile_cont(0.9) within group (order by latency_ms) filter (where is_ok) as slow_ms,
        (avg(tokens) filter (where is_ok))::float8 as tokens,
        avg(cost_usd)::float8 as cost_usd
      from named where model is not null and job is not null
      group by provider, full_model, job
    )
    select work.*, coalesce(graded, 0) as graded, error, guessing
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
    guessing: row.guessing,
  }))
}

/**
 * How models did on questions they were asked at the same time. Each is graded on what it answered
 * itself, next to what the cloud model that judges scored on exactly those questions. Models that
 * joined later are then still compared fairly.
 */
export async function trialScores(database: Database): Promise<TrialScore[]> {
  const { rows } = await sql<TrialScore>`
    with ${named('model_trials')}, graded as (
      select named.mint, named.at, full_model, provider,
        power(p_up_first - (coin_looks.outcome = 'up')::int, 2) as error
      from named join coin_looks on coin_looks.mint = named.mint and coin_looks.at = named.at
        and coin_looks.reason = 'trial' and coin_looks.outcome in ('up', 'down')
      where named.error is null and full_model not like ${`%${BRIEFED}`}
    ), best_cloud as (
      -- The cloud model with the most graded answers, and the better one of two.
      select full_model from graded where provider <> 'local'
      group by full_model order by count(*) desc, avg(error) limit 1
    ), grades as (
      select graded.full_model, count(*)::int as graded, avg(graded.error)::float8 as error,
        count(rival.error)::int as shared,
        avg(graded.error) filter (where rival.error is not null)::float8 as shared_error,
        avg(rival.error)::float8 as rival_error
      from graded left join graded as rival on rival.mint = graded.mint and rival.at = graded.at
        and rival.full_model = (select full_model from best_cloud)
        and rival.full_model <> graded.full_model
      group by graded.full_model
    )
    select named.full_model as model, count(*)::int as asked,
      count(*) filter (where named.error is not null)::int as failed,
      percentile_cont(0.5) within group (order by latency_ms) filter (where named.error is null)
        as "usualMs",
      percentile_cont(0.9) within group (order by latency_ms) filter (where named.error is null)
        as "slowMs",
      avg(cost_usd)::float8 as "costUsd",
      coalesce(max(grades.graded), 0)::int as graded,
      max(grades.error) as error, coalesce(max(grades.shared), 0)::int as shared,
      max(grades.shared_error) as "sharedError", max(grades.rival_error) as "rivalError"
    from named left join grades on grades.full_model = named.full_model
    where named.full_model not like ${`%${BRIEFED}`}
    group by named.full_model order by named.full_model`.execute(database)
  return rows
}

/** Whether the desk's own results help a model: the same questions, with and without them. */
export async function briefingScore(database: Database): Promise<BriefingScore> {
  const { rows } = await sql<BriefingScore>`
    select count(*)::int as graded,
      avg(power(briefed.p_up_first - (look.outcome = 'up')::int, 2))::float8 as "withError",
      avg(power(plain.p_up_first - (look.outcome = 'up')::int, 2))::float8 as "withoutError"
    from model_trials as briefed
    join model_trials as plain on plain.mint = briefed.mint and plain.at = briefed.at
      and plain.provider = briefed.provider and briefed.model = plain.model || ${BRIEFED}
    join coin_looks as look on look.mint = briefed.mint and look.at = briefed.at
      and look.reason = 'trial' and look.outcome in ('up', 'down')
    where briefed.error is null and plain.error is null`.execute(database)
  return rows[0]!
}

/** Every two models on the questions both answered, the cheaper one first. Local ones cost nothing. */
export async function modelPairs(
  database: Database,
): Promise<{ pairs: ModelPair[]; prices: ModelPrice[] }> {
  const { rows: prices } = await sql<ModelPrice>`
    with ${named('model_trials')}
    select full_model as model,
      case when provider = 'local' then 0 else avg(cost_usd)::float8 end as "costUsd"
    from named where error is null and full_model not like ${`%${BRIEFED}`}
    group by full_model, provider
    having provider = 'local' or avg(cost_usd) is not null`.execute(database)
  const { rows: pairs } = await sql<ModelPair & { left: string; right: string }>`
    with ${named('model_trials')}, graded as (
      select named.mint, named.at, full_model,
        power(p_up_first - (coin_looks.outcome = 'up')::int, 2)::float8 as error
      from named join coin_looks on coin_looks.mint = named.mint and coin_looks.at = named.at
        and coin_looks.reason = 'trial' and coin_looks.outcome in ('up', 'down')
      where named.error is null and full_model not like ${`%${BRIEFED}`}
    )
    select one.full_model as "left", two.full_model as "right", count(*)::int as shared,
      avg(one.error)::float8 as "cheaperError", avg(two.error)::float8 as "dearerError",
      coalesce(stddev_samp(one.error - two.error), 0)::float8 as spread
    from graded as one join graded as two using (mint, at)
    where one.full_model < two.full_model
    group by one.full_model, two.full_model`.execute(database)
  const { rows: work } = await sql<{ model: string; ms: number | null; failed: number }>`
    with ${named('model_trials')}
    select full_model as model,
      percentile_cont(0.5) within group (order by latency_ms) filter (where error is null) as ms,
      (100.0 * avg((error is not null)::int))::float8 as failed
    from named where full_model not like ${`%${BRIEFED}`} group by full_model`.execute(database)
  const workOf = (cheaper: string, dearer: string): Partial<ModelPair> => {
    const [small, large] = [cheaper, dearer].map((name) => work.find(({ model }) => model === name))
    return {
      ...(small?.ms == null ? {} : { cheaperMs: small.ms, cheaperFailedPct: small.failed }),
      ...(large?.ms == null ? {} : { dearerMs: large.ms, dearerFailedPct: large.failed }),
    }
  }
  const priceOf = (model: string) => prices.find((own) => own.model === model)?.costUsd
  return {
    prices,
    pairs: pairs.flatMap(({ left, right, shared, cheaperError, dearerError, spread }) => {
      const [first, second] = [priceOf(left), priceOf(right)]
      // Without a price nobody knows which one is dearer, and two free ones need no advice.
      if (first === undefined || second === undefined || first === second) return []
      return first < second
        ? [
            {
              ...{ cheaper: left, dearer: right, shared, cheaperError, dearerError, spread },
              ...workOf(left, right),
            },
          ]
        : [
            {
              ...workOf(right, left),
              ...{ cheaper: right, dearer: left, shared, spread },
              ...{ cheaperError: dearerError, dearerError: cheaperError },
            },
          ]
    }),
  }
}

/** Questions whose answer is known by now and that this model was never asked, the newest first. */
export async function openQuestions(
  database: Database,
  model: string,
  most: number,
): Promise<TrialQuestion[]> {
  const rows = await database
    .selectFrom('model_questions as asked')
    .innerJoin('coin_looks as look', (join) =>
      join.onRef('look.mint', '=', 'asked.mint').onRef('look.at', '=', 'asked.at'),
    )
    .select(['asked.mint', 'asked.at', 'asked.prompt'])
    .where('look.reason', '=', 'trial')
    .where('look.outcome', 'in', ['up', 'down'])
    .where((build) =>
      build.not(
        build.exists(
          build
            .selectFrom('model_trials as answer')
            .select('answer.model')
            .whereRef('answer.mint', '=', 'asked.mint')
            .whereRef('answer.at', '=', 'asked.at')
            .where('answer.model', '=', model),
        ),
      ),
    )
    .orderBy('asked.at', 'desc')
    .limit(most)
    .execute()
  return rows.map(({ mint, at, prompt }) => ({ mint, at: at.getTime(), prompt }))
}

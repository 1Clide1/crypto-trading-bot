import { sql } from 'kysely'
import { z } from 'zod'
import type { Database } from './connect.ts'

const provider = z.enum(['claude', 'grok', 'openai', 'gemini', 'local'])
const percent = z.number().nullable()
const at = z.number().int().positive()
/** What is refused here never reaches the database. */
export const MODEL_WORK = {
  round: z.object({
    ...{ id: z.string().min(1), packageId: z.string().min(1), provider, model: z.string().min(1) },
    ...{ version: z.string().min(1), enter: z.boolean(), strategy: z.string().nullable() },
    ...{ note: z.string().max(2_000), resultPct: percent, error: z.string().max(500).nullable() },
    ...{ latencyMs: z.number().int().nonnegative(), at },
  }),
  strategy: z.object({
    ...{ version: z.string().min(1), name: z.string().min(1).max(120) },
    spec: z.record(z.string(), z.unknown()),
    origin: z.record(z.string(), z.unknown()),
    status: z.enum(['testing', 'active', 'retired', 'rejected']),
    ...{ trades: z.number().int().nonnegative(), expectedPct: percent, wonPct: percent },
    ...{ verdict: z.enum(['promising', 'unclear', 'losing', 'early']), at },
  }),
  budget: z.object({
    ...{ provider, weekStart: at, usedPct: z.number().nonnegative(), at },
  }),
  prompt: z.object({
    ...{ id: z.string().min(1), job: z.string().min(1), variantId: z.string().min(1) },
    ...{ kept: z.boolean(), gainPct: percent, reason: z.string().max(1_000), at },
  }),
}
export type ModelRound = z.infer<typeof MODEL_WORK.round>
export type OwnStrategy = z.infer<typeof MODEL_WORK.strategy>
export type BudgetUse = z.infer<typeof MODEL_WORK.budget>
export type PromptChange = z.infer<typeof MODEL_WORK.prompt>

export async function saveModelRound(database: Database, record: ModelRound) {
  const own = MODEL_WORK.round.parse(record)
  await sql`insert into model_backtest_results (id, package_id, provider, model, version, enter,
      strategy, note, result_pct, latency_ms, error, created_at)
    values (${own.id}, ${own.packageId}, ${own.provider}, ${own.model}, ${own.version}, ${own.enter},
      ${own.strategy}, ${own.note}, ${own.resultPct}, ${own.latencyMs}, ${own.error},
      ${new Date(own.at)})
    on conflict do nothing`.execute(database)
}
export async function modelRounds(database: Database): Promise<ModelRound[]> {
  const { rows } = await sql<Omit<ModelRound, 'at'> & { at: Date }>`
    select id, package_id as "packageId", provider, model, version, enter, strategy, note,
      result_pct as "resultPct", latency_ms as "latencyMs", error, created_at as at
    from model_backtest_results order by created_at desc, id limit 5000`.execute(database)
  return rows.map((row) => ({ ...row, at: row.at.getTime() }))
}
/** The same version again only brings its results up to date. What it is never changes. */
export async function saveOwnStrategy(database: Database, record: OwnStrategy) {
  const own = MODEL_WORK.strategy.parse(record)
  await sql`insert into own_strategies (version, name, spec, origin, status, trades, expected_pct,
      won_pct, verdict, created_at)
    values (${own.version}, ${own.name}, ${JSON.stringify(own.spec)}::jsonb,
      ${JSON.stringify(own.origin)}::jsonb, ${own.status}, ${own.trades}, ${own.expectedPct},
      ${own.wonPct}, ${own.verdict}, ${new Date(own.at)})
    on conflict (version) do update set status = excluded.status, trades = excluded.trades,
      expected_pct = excluded.expected_pct, won_pct = excluded.won_pct,
      verdict = excluded.verdict`.execute(database)
}
export async function ownStrategies(database: Database): Promise<OwnStrategy[]> {
  const { rows } = await sql<Omit<OwnStrategy, 'at'> & { at: Date }>`
    select version, name, spec, origin, status, trades, expected_pct as "expectedPct",
      won_pct as "wonPct", verdict, created_at as at
    from own_strategies order by created_at, version`.execute(database)
  return rows.map((row) => ({ ...row, at: row.at.getTime() }))
}
/** Use only grows within a week, so a late copy never takes some of it back. */
export async function saveBudgetUse(database: Database, record: BudgetUse) {
  const own = MODEL_WORK.budget.parse(record)
  await sql`insert into loop_budget_usage (provider, week_start, used_pct, updated_at)
    values (${own.provider}, ${new Date(own.weekStart)}, ${own.usedPct}, ${new Date(own.at)})
    on conflict (provider, week_start) do update set
      used_pct = greatest(loop_budget_usage.used_pct, excluded.used_pct),
      updated_at = greatest(loop_budget_usage.updated_at, excluded.updated_at)`.execute(database)
}
export async function budgetUse(database: Database): Promise<BudgetUse[]> {
  const { rows } = await sql<Omit<BudgetUse, 'at' | 'weekStart'> & { week: Date; at: Date }>`
    select provider, week_start as week, used_pct as "usedPct", updated_at as at
    from loop_budget_usage order by week_start desc, provider limit 100`.execute(database)
  return rows.map(({ week, at: seen, ...own }) => ({
    ...own,
    ...{ weekStart: week.getTime(), at: seen.getTime() },
  }))
}
export async function savePromptChange(database: Database, record: PromptChange) {
  const own = MODEL_WORK.prompt.parse(record)
  await sql`insert into prompt_changes (id, job, variant_id, kept, gain_pct, reason, tried_at)
    values (${own.id}, ${own.job}, ${own.variantId}, ${own.kept}, ${own.gainPct}, ${own.reason},
      ${new Date(own.at)}) on conflict do nothing`.execute(database)
}
export async function promptChanges(database: Database): Promise<PromptChange[]> {
  const { rows } = await sql<Omit<PromptChange, 'at'> & { at: Date }>`
    select id, job, variant_id as "variantId", kept, gain_pct as "gainPct", reason, tried_at as at
    from prompt_changes order by tried_at desc, id limit 500`.execute(database)
  return rows.map((row) => ({ ...row, at: row.at.getTime() }))
}

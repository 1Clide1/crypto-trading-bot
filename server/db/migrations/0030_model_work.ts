import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** What models did besides trading: rounds on the same data, invented strategies, tried wordings. */
export const modelWork: Migration = {
  async up(db: Kysely<unknown>) {
    const provider = sql`provider in ('claude', 'grok', 'openai', 'gemini', 'local')`
    await sql`
      create table model_backtest_results (
        id text primary key,
        package_id text not null,
        provider text not null check (${provider}),
        model text not null,
        version text not null,
        enter boolean not null,
        strategy text,
        note text not null,
        result_pct double precision check (result_pct >= -100),
        latency_ms integer not null check (latency_ms >= 0),
        error text,
        created_at timestamptz not null,
        unique (package_id, provider, model, version)
      )`.execute(db)
    await sql`
      create table own_strategies (
        version text primary key,
        name text not null,
        spec jsonb not null,
        origin jsonb not null,
        status text not null check (status in ('testing', 'active', 'retired', 'rejected')),
        trades integer not null default 0 check (trades >= 0),
        expected_pct double precision,
        won_pct double precision check (won_pct between 0 and 100),
        verdict text not null default 'early'
          check (verdict in ('promising', 'unclear', 'losing', 'early')),
        created_at timestamptz not null
      )`.execute(db)
    await sql`
      create table loop_budget_usage (
        provider text not null check (${provider}),
        week_start timestamptz not null,
        used_pct double precision not null check (used_pct >= 0),
        updated_at timestamptz not null,
        primary key (provider, week_start)
      )`.execute(db)
    await sql`
      create table prompt_changes (
        id text primary key,
        job text not null,
        variant_id text not null,
        kept boolean not null,
        gain_pct double precision,
        reason text not null,
        tried_at timestamptz not null
      )`.execute(db)
    await sql`do $$ begin
      if exists (select from pg_roles where rolname = 'desk_agents') then
        grant select on model_backtest_results, own_strategies, loop_budget_usage, prompt_changes
          to desk_agents;
      end if;
    end $$`.execute(db)
  },
}

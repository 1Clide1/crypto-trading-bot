import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

const TRIALS = `
create table model_trials (
  mint text not null references coins,
  at timestamptz not null,
  provider text not null check (provider in ('claude', 'grok', 'gemini', 'openai')),
  model text not null,
  p_up_first numeric check (p_up_first between 0 and 1),
  latency_ms integer not null check (latency_ms >= 0),
  cost_usd numeric check (cost_usd >= 0),
  error text,
  primary key (mint, at, model),
  check ((error is null) = (p_up_first is not null))
);
do $$ begin
  if exists (select from pg_roles where rolname = 'desk_agents') then
    grant select on model_trials to desk_agents;
  end if;
end $$;
`

/** The same question to several models. What the coin did is in coin_looks, with the same time. */
export const modelTrials: Migration = {
  async up(db: Kysely<unknown>) {
    await sql.raw(TRIALS).execute(db)
  },
}

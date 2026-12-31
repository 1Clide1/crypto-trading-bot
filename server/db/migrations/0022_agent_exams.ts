import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

/** How well each model did each job of an agent, on made-up situations with a known answer. */
export const agentExams: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`
      create table agent_exams (
        id text primary key,
        at timestamptz not null,
        provider text not null
          check (provider in ('claude', 'grok', 'gemini', 'openai', 'local')),
        model text not null,
        job text not null
          check (job in ('judge', 'check', 'pick', 'strategy', 'feed', 'screen', 'ideas')),
        together integer not null check (together > 0),
        asked integer not null check (asked > 0),
        right_answers integer not null check (right_answers between 0 and asked),
        unusable integer not null check (unusable between 0 and asked - right_answers),
        usual_ms integer check (usual_ms >= 0),
        slow_ms integer check (slow_ms >= 0),
        example text
      )`.execute(db)
    await sql`create index on agent_exams (model, job, at desc)`.execute(db)
    await sql`do $$ begin
      if exists (select from pg_roles where rolname = 'desk_agents') then
        grant select on agent_exams to desk_agents;
      end if;
    end $$`.execute(db)
  },
}

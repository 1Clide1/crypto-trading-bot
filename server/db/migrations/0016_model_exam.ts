import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

const EXAM = `
create table model_questions (
  mint text not null references coins,
  at timestamptz not null,
  prompt text not null check (prompt <> ''),
  primary key (mint, at)
);
alter table model_trials add column is_later boolean not null default false;
do $$ begin
  if exists (select from pg_roles where rolname = 'desk_agents') then
    grant select on model_questions to desk_agents;
  end if;
end $$;
`

/**
 * Keeps what the models were asked, word for word. A model on this computer can then answer it
 * later as well, when it is already known what the coin did. The question itself never says so.
 */
export const modelExam: Migration = {
  async up(db: Kysely<unknown>) {
    await sql.raw(EXAM).execute(db)
  },
}

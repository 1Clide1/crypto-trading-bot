import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { ExitPlan, TestResult, TestStage } from '../../shared/types.ts'
import type { Judgement } from '../engine/lab.ts'
import type { Database } from './connect.ts'

export type Stage = TestStage
export interface LabVersion {
  strategyId: string
  name: string
  style: 'day' | 'swing' | 'hold'
  /** Changes with every change to the rules, so a new idea never inherits an old result. */
  versionId: string
}
/** The same hidden prices tell more each time they are used, so only this many ideas may see them. */
export const MOST_VERSIONS = 5

/** What a version changed about the one before. Missing: it is as its author wrote it. */
interface Origin {
  exit: ExitPlan
  parent: string
  reason: string
}
/** Saved once. From this moment on its rules are fixed. */
export async function addVersion(
  database: Database,
  { strategyId, name, style, versionId }: LabVersion,
  origin?: Origin,
): Promise<void> {
  await database
    .insertInto('strategies')
    .values({ id: strategyId, name, style, evidence: null })
    .onConflict((conflict) => conflict.doNothing())
    .execute()
  const { latest } = await database
    .selectFrom('strategy_versions')
    .select(({ fn }) => fn.max('version').as('latest'))
    .where('strategy_id', '=', strategyId)
    .executeTakeFirstOrThrow()
  await database
    .insertInto('strategy_versions')
    .values({
      ...{ id: versionId, strategy_id: strategyId, version: ((latest as number | null) ?? 0) + 1 },
      settings: JSON.stringify(origin ? { exit: origin.exit } : {}),
      ...{
        parent_id: origin?.parent ?? null,
        created_by: 'the lab',
        reason: origin?.reason ?? null,
      },
    })
    .onConflict((conflict) => conflict.column('id').doNothing())
    .execute()
}

export async function saveResult(
  database: Database,
  version: LabVersion,
  stage: Stage,
  result: Judgement,
  now: number,
): Promise<void> {
  await addVersion(database, version)
  const { versionId } = version
  await database
    .insertInto('backtests')
    .values({
      ...{ id: randomUUID(), at: new Date(now), strategy_version_id: versionId, stage },
      ...{ trades: result.trades, average_pct: result.averagePct, won_pct: result.wonPct },
      has_passed: result.hasPassed,
      details: JSON.stringify(result),
    })
    .execute()
}

export interface BlindTurn {
  from: number
  to: number
  /** Written down before anyone looked. The result may not be worse. */
  lowPct: number
}

export const LAB_DONE = 'lab-finished'
/** Written at the very end, so a run that broke off does not count as today's. */
export async function finishRun(database: Database, now: number): Promise<void> {
  const row = { value: '{}', changed_at: new Date(now) }
  await database
    .insertInto('settings')
    .values({ id: LAB_DONE, ...row })
    .onConflict((conflict) => conflict.column('id').doUpdateSet(row))
    .execute()
}
/** When all strategies were last tested to the end. null: never. */
export async function testedAt(database: Database): Promise<number | null> {
  const row = await database
    .selectFrom('settings')
    .select('changed_at')
    .where('id', '=', LAB_DONE)
    .executeTakeFirst()
  return row?.changed_at.getTime() ?? null
}

/** From when on prices are new to a version: the moment its rules were first saved. */
export async function fixedSince(database: Database, versionId: string): Promise<number | null> {
  const row = await database
    .selectFrom('strategy_versions')
    .select('created_at')
    .where('id', '=', versionId)
    .executeTakeFirst()
  return row?.created_at.getTime() ?? null
}

/** The latest of each test, for the version of every strategy that is in use. */
export async function testResults(database: Database): Promise<TestResult[]> {
  const { rows } = await sql<{
    name: string
    style: TestResult['style']
    stage: Stage
    at: Date
    has_passed: boolean
    trades: number
    average_pct: number | null
    is_known: boolean
    why: string
  }>`
    with newest as (
      -- The one that was tested last: after a change is undone, that is an older version again.
      select distinct on (strategy_id) strategy_versions.id, strategy_id
      from strategy_versions join backtests on backtests.strategy_version_id = strategy_versions.id
      where created_by = 'the lab' order by strategy_id, backtests.at desc, version desc
    )
    select distinct on (strategies.style, strategies.name, stage) strategies.name, strategies.style,
      stage, at, has_passed, trades, average_pct::float8,
      coalesce((details ->> 'isKnown')::boolean, false) as is_known, details ->> 'why' as why
    from backtests join newest on newest.id = strategy_version_id
    join strategies on strategies.id = newest.strategy_id
    order by strategies.style, strategies.name, stage, at desc`.execute(database)
  return rows.map((row) => ({
    ...{ strategy: row.name, style: row.style, stage: row.stage, at: row.at.getTime() },
    hasPassed: row.is_known ? row.has_passed : null,
    ...{ trades: row.trades, averagePct: row.average_pct, why: row.why },
  }))
}

const STAGES: Stage[] = ['backtest-1', 'backtest-2', 'blind', 'future']
/** Whether the newest result of every test was a pass. */
export async function hasPassedAll(database: Database, versionId: string): Promise<boolean> {
  const { rows } = await sql<{ stage: Stage; has_passed: boolean }>`
    select distinct on (stage) stage, has_passed from backtests
    where strategy_version_id = ${versionId} order by stage, at desc`.execute(database)
  return STAGES.every((stage) => rows.some((row) => row.stage === stage && row.has_passed))
}

/**
 * Gives a version its only try at the hidden prices, or says why not. The try is used up and the
 * expectation is saved before the prices are read, so a crash cannot give a second one.
 */
export async function takeBlindTurn(
  database: Database,
  versionId: string,
  expected: { lowPct: number; middlePct: number; highPct: number; trades: number },
  now: number,
): Promise<BlindTurn | { refused: string }> {
  return database.transaction().execute(async (trx) => {
    const block = await trx
      .selectFrom('blind.blocks')
      .selectAll()
      .where('opened_at', 'is', null)
      .orderBy('from_at')
      .forUpdate()
      .executeTakeFirst()
    if (!block) return { refused: 'No prices are hidden yet.' }
    const { rows } = await sql<{ stage: Stage; has_passed: boolean }>`
      select distinct on (stage) stage, has_passed from backtests
      where strategy_version_id = ${versionId} order by stage, at desc`.execute(trx)
    const hasPassed = (stage: Stage) => rows.find((row) => row.stage === stage)?.has_passed === true
    if (!hasPassed('backtest-1') || !hasPassed('backtest-2'))
      return { refused: 'It has to pass both backtests first.' }
    const before = await trx
      .selectFrom('projections')
      .select('id')
      .where('strategy_version_id', '=', versionId)
      .where('kind', '=', 'backtest')
      .executeTakeFirst()
    if (before) return { refused: 'It had its only try at the blind test.' }
    if (block.versions_tested >= MOST_VERSIONS)
      return { refused: `${MOST_VERSIONS} versions have used these hidden prices.` }
    await trx
      .updateTable('blind.blocks')
      .set({ versions_tested: block.versions_tested + 1 })
      .where('id', '=', block.id)
      .execute()
    await trx
      .insertInto('projections')
      .values({
        ...{ id: `blind:${versionId}`, at: new Date(now), kind: 'backtest' },
        ...{ decision_id: null, pool_id: null, strategy_version_id: versionId, days: null },
        ...{ target_first: null, low: expected.lowPct, middle: expected.middlePct },
        ...{ high: expected.highPct, based_on: expected.trades, actual: null, resolved_at: null },
      })
      .execute()
    const from = block.from_at.getTime()
    return { from, to: block.to_at.getTime(), lowPct: expected.lowPct }
  })
}

/**
 * What is known afterwards: passed or not. How much it made is only in the backtests, which the
 * agents may not read: with that number they could work out what the hidden prices did.
 */
export async function finishBlindTurn(
  database: Database,
  version: LabVersion,
  { lowPct }: BlindTurn,
  result: Judgement,
  now: number,
): Promise<boolean> {
  const isAsExpected = result.averagePct !== null && result.averagePct >= lowPct
  const hasPassed = result.hasPassed && isAsExpected
  await saveResult(database, version, 'blind', { ...result, hasPassed }, now)
  return hasPassed
}

/**
 * Once as much time was recorded since, the hidden prices become normal ones and the newer ones are
 * hidden instead. Also when few versions saw them: otherwise the loop would never get newer prices.
 */
export async function moveOnWhenReady(database: Database, now: number): Promise<boolean> {
  return database.transaction().execute(async (trx) => {
    const block = await trx
      .selectFrom('blind.blocks')
      .selectAll()
      .where('opened_at', 'is', null)
      .orderBy('from_at')
      .forUpdate()
      .executeTakeFirst()
    if (!block) return false
    // Too short a time holds too few trades, and would waste the only try of every version.
    const [from, to] = [block.from_at.getTime(), block.to_at.getTime()]
    if (now - to < to - from) return false
    await trx
      .updateTable('blind.blocks')
      .set({ opened_at: new Date(now) })
      .where('id', '=', block.id)
      .execute()
    await trx
      .insertInto('blind.blocks')
      .values({
        ...{ id: randomUUID(), from_at: block.to_at, to_at: new Date(now), opened_at: null },
      })
      .execute()
    await sql`
      with moved as (delete from blind.candles where at < ${block.to_at} returning *)
      insert into candles select * from moved on conflict do nothing`.execute(trx)
    return true
  })
}

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { sql } from 'kysely'
import pg from 'pg'
import { openDatabase } from './connect.ts'
import type { Database, DatabaseConfig } from './connect.ts'
import { CANDLE_SOURCES, PRICE_SOURCE } from './tables.ts'

const KEEP_BACKUPS = 14
const PROGRAMS = 'C:/Program Files/PostgreSQL'
const RESTORE_DATABASE = 'trading_desk_restore_test'
/** Above this share of a day's records failing, nothing may be learned from that day. */
export const MOST_FAILED = 0.01

export interface Mismatch {
  poolId: number
  name: string
  cashUsd: number
  /** What the cash should be: the start, plus every finished trade, minus what is still in trades. */
  expectedUsd: number
}

/** Works out every open balance again from its trades. An empty list means they all add up. */
export async function recheckBalances(database: Database): Promise<Mismatch[]> {
  const { rows } = await sql<{ id: number; name: string; cash: string; expected: string }>`
    select pools.id, coalesce(pools.strategy_id, 'pool') as name, pools.cash_usd as cash,
      pools.start_usd
        + coalesce(sum(trades.pnl_usd) filter (where trades.status = 'closed'), 0)
        - coalesce(sum(trades.cost_usd - trades.realized_usd) filter (where trades.status = 'open'), 0)
        as expected
    from pools left join trades on trades.pool_id = pools.id
    where pools.status <> 'closed'
    group by pools.id
    having abs(pools.cash_usd - (
      pools.start_usd
        + coalesce(sum(trades.pnl_usd) filter (where trades.status = 'closed'), 0)
        - coalesce(sum(trades.cost_usd - trades.realized_usd) filter (where trades.status = 'open'), 0)
    )) > 0.0001`.execute(database)
  return rows.map(({ id, name, cash, expected }) => ({
    poolId: id,
    name,
    cashUsd: Number(cash),
    expectedUsd: Number(expected),
  }))
}

const PRICE_SOURCES = [PRICE_SOURCE]

/** In words, without the kinds that were not there. */
const counted = (kinds: [string | bigint, string][]): string[] =>
  kinds.flatMap(([count, what]) => (Number(count) ? [`${count} ${what}`] : []))

/** Records that cannot be real. An empty list means none were found. */
export async function findMadeUp(database: Database): Promise<string[]> {
  const total = (query: string) => sql<string>`(${sql.raw(query)})`
  const listed = (sources: readonly string[]) => sources.map((source) => `'${source}'`).join(', ')
  const { rows } = await sql<{ coins: string; prices: string; candles: string }>`select
    ${total("select count(*) from coins where mint !~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'")} as coins,
    ${total(`select count(*) from prices where source not in (${listed(PRICE_SOURCES)})`)} as prices,
    ${total(`select count(*) from candle_series where source not in (${listed(CANDLE_SOURCES)})`)}
      as candles`.execute(database)
  const [found] = rows
  return counted([
    [found!.coins, 'coins without a real address'],
    [found!.prices, 'prices from an unknown source'],
    [found!.candles, 'price histories from an unknown source'],
  ])
}

const ISSUES_KEPT_DAYS = 30
/**
 * Removes what is proven to be wrong: prices and candles from a source that is not real, and records
 * that failed a check a month ago. Coins, trades and everything that may be right stay.
 */
export async function purgeWrong(database: Database, now = Date.now()): Promise<string[]> {
  return database.transaction().execute(async (trx) => {
    const prices = await trx
      .deleteFrom('prices')
      .where('source', 'not in', PRICE_SOURCES)
      .executeTakeFirst()
    const wrong = trx.selectFrom('candle_series').where('source', 'not in', CANDLE_SOURCES)
    for (const table of ['candles', 'blind.candles'] as const)
      await trx.deleteFrom(table).where('series_id', 'in', wrong.select('id')).execute()
    const histories = await trx
      .deleteFrom('candle_series')
      .where('source', 'not in', CANDLE_SOURCES)
      .executeTakeFirst()
    const issues = await trx
      .deleteFrom('data_issues')
      .where('at', '<', new Date(now - ISSUES_KEPT_DAYS * 24 * 60 * 60_000))
      .executeTakeFirst()
    return counted([
      [prices.numDeletedRows, 'prices from an unknown source'],
      [histories.numDeletedRows, 'price histories from an unknown source'],
      [issues.numDeletedRows, 'refused records older than 30 days'],
    ])
  })
}

/** The share of a day's records that failed a check. null: nothing was recorded that day. */
export async function failedShare(database: Database, day: Date): Promise<number | null> {
  const next = new Date(day.getTime() + 24 * 60 * 60_000)
  const { rows } = await sql<{ failed: string; saved: string }>`
    select
      (select count(*) from data_issues where at >= ${day} and at < ${next}) as failed,
      (select count(*) from decisions where at >= ${day} and at < ${next})
        + (select count(*) from trades where opened_at >= ${day} and opened_at < ${next})
        + (select count(*) from background_trades where at >= ${day} and at < ${next})
        + (select count(*) from feed_picks where at >= ${day} and at < ${next})
        + (select count(*) from prices where at >= ${day} and at < ${next}) as saved`.execute(
    database,
  )
  const [failed, saved] = [Number(rows[0]!.failed), Number(rows[0]!.saved)]
  return failed + saved ? failed / (failed + saved) : null
}

const compareVersions = (left: string, right: string) => Number(right) - Number(left)
function toolPath(name: string): string {
  const versions = existsSync(PROGRAMS) ? readdirSync(PROGRAMS).toSorted(compareVersions) : []
  const found = versions
    .map((version) => join(PROGRAMS, version, 'bin', `${name}.exe`))
    .find((file) => existsSync(file))
  return found ?? name
}

/** The password goes in the environment, where other programs cannot read it from a list. */
function runTool(
  name: string,
  config: DatabaseConfig,
  role: 'app' | 'admin',
  args: string[],
): Promise<void> {
  const { user, password } = config[role]
  const place = ['--host', config.host, '--port', String(config.port), '--username', user]
  return new Promise((resolve, reject) => {
    const run = spawn(toolPath(name), [...place, '--no-password', ...args], {
      env: { ...process.env, PGPASSWORD: password },
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    const problems: string[] = []
    run.stderr.on('data', (part: Buffer) => problems.push(part.toString()))
    run.on('error', reject)
    run.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`${name} failed: ${problems.join('').slice(0, 300)}`)),
    )
  })
}

const nameFor = (day: Date) => `desk-${day.toISOString().slice(0, 10)}.dump`

/** Saves the whole database to one file per day, and keeps the last two weeks. */
export async function backUp(
  config: DatabaseConfig,
  database: string,
  folder: string,
  day = new Date(),
): Promise<string> {
  mkdirSync(folder, { recursive: true })
  const file = join(folder, nameFor(day))
  // Only a whole one gets its name. One that was cut off is written over by the next.
  const unfinished = join(folder, 'unfinished.part')
  await runTool('pg_dump', config, 'app', ['--format=custom', '--file', unfinished, database])
  renameSync(unfinished, file)
  const old = readdirSync(folder)
    .filter((name) => /^desk-\d{4}-\d{2}-\d{2}\.dump$/.test(name))
    .toSorted()
    .slice(0, -KEEP_BACKUPS)
  for (const name of old) rmSync(join(folder, name))
  return file
}

async function countRows(database: Database): Promise<Record<string, number>> {
  const { rows: tables } = await sql<{ name: string }>`
    select format('%I.%I', schemaname, tablename) as name from pg_tables
    where schemaname in ('public', 'blind') order by 1`.execute(database)
  const counts = await Promise.all(
    tables.map(async ({ name }) => {
      const { rows } = await sql<{
        total: string
      }>`select count(*) as total from ${sql.raw(name)}`.execute(database)
      return [name, Number(rows[0]!.total)] as const
    }),
  )
  return Object.fromEntries(counts)
}

/** Restores a backup into an empty database of its own and counts what came back. */
export async function testRestore(
  config: DatabaseConfig,
  file: string,
): Promise<Record<string, number>> {
  const admin = new pg.Client({ ...config.admin, host: config.host, port: config.port })
  await admin.connect()
  const name = admin.escapeIdentifier(`${RESTORE_DATABASE}_${process.pid}`)
  try {
    await admin.query(`drop database if exists ${name} with (force)`)
    await admin.query(`create database ${name}`)
    const plainName = `${RESTORE_DATABASE}_${process.pid}`
    await runTool('pg_restore', config, 'admin', ['--exit-on-error', '--dbname', plainName, file])
    const restored = openDatabase(config, 'admin', plainName)
    try {
      return await countRows(restored)
    } finally {
      await restored.destroy()
    }
  } finally {
    await admin.query(`drop database if exists ${name} with (force)`)
    await admin.end()
  }
}

export interface DailyReport {
  mismatches: Mismatch[]
  madeUp: string[]
  failedYesterday: number | null
  backup: string | null
  /** What was removed because it is proven wrong. */
  purged: string[]
  /** null when everything went well. */
  problem: string | null
}

/** Once a day: add up the balances again, save a backup and prove that it can be restored. */
export async function lookAfterDatabase(
  database: Database,
  config: DatabaseConfig,
  name: string,
  folder = 'data/backups',
  tools = { backUp, testRestore },
): Promise<DailyReport> {
  const mismatches = await recheckBalances(database)
  const madeUp = await findMadeUp(database)
  const yesterday = new Date(Date.now() - 24 * 60 * 60_000)
  yesterday.setHours(0, 0, 0, 0)
  const failedYesterday = await failedShare(database, yesterday)
  try {
    const backup = await tools.backUp(config, name, folder)
    const restored = await tools.testRestore(config, backup)
    const isEmpty = !Object.values(restored).some((rows) => rows > 0)
    return {
      mismatches,
      madeUp,
      // Only with a backup that is known to work, so nothing is ever lost by mistake.
      purged: isEmpty ? [] : await purgeWrong(database),
      failedYesterday,
      backup,
      problem: isEmpty ? 'The backup came back empty.' : null,
    }
  } catch (error) {
    return {
      mismatches,
      madeUp,
      purged: [],
      failedYesterday,
      backup: null,
      problem: (error as Error).message,
    }
  }
}

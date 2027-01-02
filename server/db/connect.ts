import { readFileSync } from 'node:fs'
import { Kysely, PostgresDialect } from 'kysely'
import { Migrator } from 'kysely/migration'
import type { Migration } from 'kysely/migration'
import pg from 'pg'
import { z } from 'zod'
import { records } from './migrations/0001_records.ts'
import { launchpadRules } from './migrations/0002_launchpad_rules.ts'
import { pricesInFeed } from './migrations/0003_prices_in_feed.ts'
import { earlyRise } from './migrations/0004_early_rise.ts'
import { onePool } from './migrations/0005_one_pool.ts'
import { bundlerGroups } from './migrations/0006_bundler_groups.ts'
import { exchangeListings } from './migrations/0007_exchange_listings.ts'
import { listingsGone } from './migrations/0008_listings_gone.ts'
import { coinLooks } from './migrations/0009_coin_looks.ts'
import { candleReading } from './migrations/0010_candle_reading.ts'
import { modelCosts } from './migrations/0011_model_costs.ts'
import { marketWatch } from './migrations/0012_market_watch.ts'
import { modelTrials } from './migrations/0013_model_trials.ts'
import { futureTests } from './migrations/0014_future_tests.ts'
import { localModels } from './migrations/0015_local_models.ts'
import { modelExam } from './migrations/0016_model_exam.ts'
import { userTrades } from './migrations/0017_user_trades.ts'
import { nearFits } from './migrations/0018_near_fits.ts'
import { byHandAndGaps } from './migrations/0019_by_hand_and_gaps.ts'
import { ownQuestion } from './migrations/0020_own_question.ts'
import { agentPicks } from './migrations/0021_picks.ts'
import { agentExams } from './migrations/0022_agent_exams.ts'
import { wayOfSelling } from './migrations/0023_way_of_selling.ts'
import { backtests } from './migrations/0024_backtests.ts'
import { sourceLimits } from './migrations/0025_source_limits.ts'
import { modelWork } from './migrations/0030_model_work.ts'
import type { Tables } from './tables.ts'

export type Database = Kysely<Tables>

const login = z.object({ user: z.string(), password: z.string() })
const configSchema = z.object({
  host: z.literal('127.0.0.1'),
  port: z.number(),
  admin: login,
  app: login,
  agents: login,
  test: login,
})
export type DatabaseConfig = z.infer<typeof configSchema>
export type Role = 'admin' | 'app' | 'agents' | 'test'

const CONNECT_MS = 3_000
/** A stuck statement must not hold up everything waiting behind it. */
const STATEMENT_MS = 20_000

/** null when the file is not there. It holds passwords, so git ignores it. */
export function databaseConfig(file = 'database.local.json'): DatabaseConfig | null {
  try {
    return configSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    // The original error can quote the file, and the file holds passwords.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(`${file} could not be read as database settings.`)
  }
}

export function openDatabase(config: DatabaseConfig, role: Role, database: string): Database {
  const pool = new pg.Pool({
    ...config[role],
    host: config.host,
    port: config.port,
    database,
    max: 5,
    connectionTimeoutMillis: CONNECT_MS,
    statement_timeout: STATEMENT_MS,
  })
  // Without a listener, a server that goes away while a connection rests would end the app.
  pool.on('error', () => {})
  return new Kysely<Tables>({ dialect: new PostgresDialect({ pool }) })
}

/** Applied in this order, each exactly once. Never edit one that has been used: add the next. */
export const MIGRATIONS = {
  '0001_records': records,
  '0002_launchpad_rules': launchpadRules,
  '0003_prices_in_feed': pricesInFeed,
  '0004_early_rise': earlyRise,
  '0005_one_pool': onePool,
  '0006_bundler_groups': bundlerGroups,
  '0007_exchange_listings': exchangeListings,
  '0008_listings_gone': listingsGone,
  '0009_coin_looks': coinLooks,
  '0010_candle_reading': candleReading,
  '0011_model_costs': modelCosts,
  '0012_market_watch': marketWatch,
  '0013_model_trials': modelTrials,
  '0014_future_tests': futureTests,
  '0015_local_models': localModels,
  '0016_model_exam': modelExam,
  '0017_user_trades': userTrades,
  '0018_near_fits': nearFits,
  '0019_by_hand_and_gaps': byHandAndGaps,
  '0020_own_question': ownQuestion,
  '0021_picks': agentPicks,
  '0022_agent_exams': agentExams,
  '0023_way_of_selling': wayOfSelling,
  '0024_backtests': backtests,
  '0025_source_limits': sourceLimits,
  '0030_model_work': modelWork,
}

export async function migrate(
  database: Database,
  migrations: Record<string, Migration> = MIGRATIONS,
): Promise<string[]> {
  const migrator = new Migrator({
    db: database,
    provider: { getMigrations: () => Promise.resolve(migrations) },
    // Threads that build at the same time add tables, and a lower number may come in later.
    allowUnorderedMigrations: true,
  })
  const { error, results } = await migrator.migrateToLatest()
  if (error) throw error instanceof Error ? error : new Error('A migration failed.')
  return (results ?? []).map(({ migrationName }) => migrationName)
}

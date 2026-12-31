import pg from 'pg'
import { databaseConfig, migrate, openDatabase } from './connect.ts'
import type { DatabaseConfig } from './connect.ts'

export const APP_DATABASE = 'trading_desk'
export const TEST_DATABASE = 'trading_desk_test'

/** Creates the logins and both databases. Safe to run again: it only adds what is missing. */
export async function setUpDatabases(config: DatabaseConfig) {
  const admin = new pg.Client({ ...config.admin, host: config.host, port: config.port })
  await admin.connect()
  try {
    for (const role of ['app', 'agents', 'test'] as const) {
      const { user, password } = config[role]
      const name = admin.escapeIdentifier(user)
      const { rowCount } = await admin.query('select from pg_roles where rolname = $1', [user])
      if (!rowCount) await admin.query(`create role ${name} login`)
      await admin.query(`alter role ${name} password ${admin.escapeLiteral(password)}`)
    }
    // The agents only ever read, whatever else they are allowed to see.
    await admin.query(`alter role ${config.agents.user} set default_transaction_read_only = on`)
    for (const [database, owner] of [
      [APP_DATABASE, config.app.user],
      [TEST_DATABASE, config.test.user],
    ] as const) {
      const { rowCount } = await admin.query('select from pg_database where datname = $1', [
        database,
      ])
      if (!rowCount) await admin.query(`create database ${database} owner ${owner}`)
      await admin.query(`revoke all on database ${database} from public`)
      await admin.query(`grant connect on database ${database} to ${config.agents.user}`)
    }
  } finally {
    await admin.end()
  }
  const app = openDatabase(config, 'app', APP_DATABASE)
  try {
    return await migrate(app)
  } finally {
    await app.destroy()
  }
}

if (import.meta.main) {
  const config = databaseConfig()
  if (!config) throw new Error('database.local.json is missing.')
  console.info('Applied:', (await setUpDatabases(config)).join(', ') || 'nothing new')
}

import { PGlite } from '@electric-sql/pglite'
import type { Transaction } from '@electric-sql/pglite'
import { Kysely, PGliteDialect } from 'kysely'
import { migrate } from '../server/db/connect.ts'
import type { Database } from '../server/db/connect.ts'

/** What goes wrong with a connection, decided by the test. */
export interface Trouble {
  isAway: boolean
  /** Goes away after this many more statements. */
  statementsLeft: number
  /** Fails once, on the first statement that matches. */
  once: { matches: RegExp; error: Error } | null
}
type Asked = Pick<Transaction, 'query' | 'exec'>
const hasSeveral = (statement: string) => statement.trim().replace(/;$/, '').includes(';')

/** A real PostgreSQL in memory. It needs no password, so these tests run on any computer. */
export class MemoryDatabase {
  #server = new PGlite()
  async start() {
    await migrate(this.connect().database)
    return this
  }
  async empty() {
    await this.#server.exec(
      'truncate launchpads, coins, strategies, pools, usage_calls, uptime, data_issues, settings, live_ledgers cascade',
    )
  }
  async run(statement: string) {
    await this.#server.exec(statement)
  }
  async count(what: string): Promise<number> {
    const { rows } = await this.#server.query<{ total: number }>(
      `select count(*)::int as total from ${what}`,
    )
    return rows[0]!.total
  }
  connect(): { database: Database; trouble: Trouble } {
    const trouble: Trouble = { isAway: false, statementsLeft: Infinity, once: null }
    const refuse = (statement: string) => {
      trouble.statementsLeft--
      if (trouble.statementsLeft < 0) trouble.isAway = true
      if (trouble.isAway) throw new Error('connect ECONNREFUSED')
      const { once } = trouble
      if (!once?.matches.test(statement)) return
      trouble.once = null
      throw once.error
    }
    const guarded = (on: Asked) =>
      ({
        query: async (statement: string, values?: unknown[], options?: object) => {
          refuse(statement)
          if (values?.length || !hasSeveral(statement)) return on.query(statement, values, options)
          await on.exec(statement)
          return { rows: [], fields: [], affectedRows: 0 }
        },
      }) as Asked
    const link = {
      ...guarded(this.#server),
      waitReady: this.#server.waitReady,
      transaction: (work: (on: Transaction) => Promise<unknown>) =>
        this.#server.transaction((on) =>
          work({ ...guarded(on), rollback: () => on.rollback() } as Transaction),
        ),
      close: () => Promise.resolve(),
      closed: false,
      ready: true,
    } as unknown as PGlite
    return { trouble, database: new Kysely({ dialect: new PGliteDialect({ pglite: link }) }) }
  }
  stop() {
    return this.#server.close()
  }
}

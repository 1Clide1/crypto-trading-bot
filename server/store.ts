import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Account, Decision, EquityPoint, Position, Settings, Trade } from '../shared/types.ts'

export interface UsageCall {
  at: number
  provider: string
  tokens: number
  latencyMs: number
  ok: boolean
}

export class Store {
  #db: DatabaseSync
  constructor(file = 'data/desk.db') {
    if (file !== ':memory:') mkdirSync('data', { recursive: true })
    this.#db = new DatabaseSync(file)
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS docs(kind TEXT, id TEXT, at INTEGER, json TEXT, PRIMARY KEY(kind, id));
      CREATE INDEX IF NOT EXISTS docs_at ON docs(kind, at);
      CREATE TABLE IF NOT EXISTS bench(mint TEXT PRIMARY KEY, until INTEGER);
    `)
  }
  #put(kind: string, id: string, at: number, v: unknown) {
    this.#db
      .prepare('INSERT OR REPLACE INTO docs VALUES (?,?,?,?)')
      .run(kind, id, at, JSON.stringify(v))
  }
  #list<T>(kind: string, since = 0, limit = 1_000_000): T[] {
    const rows = this.#db
      .prepare('SELECT json FROM docs WHERE kind=? AND at>=? ORDER BY at DESC LIMIT ?')
      .all(kind, since, limit)
    return rows.map((r) => JSON.parse(String(r['json'])) as T).reverse()
  }
  settings(): Settings {
    return { ...DEFAULT_SETTINGS, ...this.#list<Partial<Settings>>('settings')[0] }
  }
  saveSettings(s: Settings) {
    this.#put('settings', 'main', 0, s)
  }
  accounts() {
    return this.#list<Account>('account')
  }
  saveAccount(a: Account) {
    this.#put('account', a.strategy, 0, a)
  }
  positions() {
    return this.#list<Position>('position')
  }
  savePosition(p: Position) {
    this.#put('position', p.id, p.openedAt, p)
  }
  dropPosition(id: string) {
    this.#db.prepare("DELETE FROM docs WHERE kind='position' AND id=?").run(id)
  }
  trades(limit?: number) {
    return this.#list<Trade>('trade', 0, limit)
  }
  addTrade(t: Trade) {
    this.#put('trade', t.id, t.closedAt, t)
  }
  decisions(limit?: number) {
    return this.#list<Decision>('decision', 0, limit)
  }
  saveDecision(d: Decision) {
    this.#put('decision', d.id, d.at, d)
  }
  equity(since = 0) {
    return this.#list<EquityPoint>('equity', since)
  }
  addEquity(e: EquityPoint) {
    this.#put('equity', `${e.strategy}:${e.at}`, e.at, e)
  }
  addCall(c: UsageCall) {
    this.#put('call', `${c.provider}:${c.at}:${Math.random()}`, c.at, c)
  }
  calls(since: number) {
    return this.#list<UsageCall>('call', since)
  }
  bench(mint: string, until: number) {
    this.#db.prepare('INSERT OR REPLACE INTO bench VALUES (?,?)').run(mint, until)
  }
  benched(now: number): Set<string> {
    this.#db.prepare('DELETE FROM bench WHERE until<=?').run(now)
    return new Set(
      this.#db
        .prepare('SELECT mint FROM bench')
        .all()
        .map((r) => String(r['mint'])),
    )
  }
  /** Clears paper results so a new experiment starts clean. Settings and usage history stay. */
  resetPaper() {
    this.#db.exec(
      "DELETE FROM docs WHERE kind IN ('account','position','trade','decision','equity'); DELETE FROM bench;",
    )
  }
  close() {
    this.#db.close()
  }
}

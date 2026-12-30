import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import type { LiveLedger } from './live/broker.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type {
  Account,
  Decision,
  EquityPoint,
  FeedPick,
  Position,
  Settings,
  Trade,
  Tryout,
} from '../shared/types.ts'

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
  #put(kind: string, id: string, at: number, content: unknown) {
    this.#db
      .prepare('INSERT OR REPLACE INTO docs VALUES (?,?,?,?)')
      .run(kind, id, at, JSON.stringify(content))
  }
  #list<Row>(kind: string, since = 0, limit = 1_000_000): Row[] {
    const rows = this.#db
      .prepare('SELECT json FROM docs WHERE kind=? AND at>=? ORDER BY at DESC LIMIT ?')
      .all(kind, since, limit)
    return rows.map((row) => JSON.parse(String(row['json'])) as Row).reverse()
  }
  settings(): Settings {
    return { ...DEFAULT_SETTINGS, ...this.#list<Partial<Settings>>('settings')[0] }
  }
  saveSettings(settings: Settings) {
    this.#put('settings', 'main', 0, settings)
  }
  accounts() {
    return this.#list<Account>('account')
  }
  saveAccount(account: Account) {
    this.#put('account', account.strategy, 0, account)
  }
  positions() {
    return this.#list<Position>('position')
  }
  savePosition(position: Position) {
    this.#put('position', position.id, position.openedAt, position)
  }
  dropPosition(id: string) {
    this.#db.prepare("DELETE FROM docs WHERE kind='position' AND id=?").run(id)
  }
  trades(limit?: number) {
    return this.#list<Trade>('trade', 0, limit)
  }
  addTrade(trade: Trade) {
    this.#put('trade', trade.id, trade.closedAt, trade)
  }
  decisions(limit?: number) {
    return this.#list<Decision>('decision', 0, limit)
  }
  saveDecision(decision: Decision) {
    this.#put('decision', decision.id, decision.at, decision)
  }
  equity(since = 0) {
    return this.#list<EquityPoint>('equity', since)
  }
  addEquity(point: EquityPoint) {
    this.#put('equity', `${point.strategy}:${point.at}`, point.at, point)
  }
  addCall(call: UsageCall) {
    this.#put('call', `${call.provider}:${call.at}:${Math.random()}`, call.at, call)
  }
  calls(since: number) {
    return this.#list<UsageCall>('call', since)
  }
  picks() {
    return this.#list<FeedPick>('pick')
  }
  savePick(pick: FeedPick) {
    this.#put('pick', `${pick.group}:${pick.mint}:${pick.at}`, pick.at, pick)
  }
  tryouts() {
    return this.#list<Tryout>('tryout')
  }
  saveTryout(tryout: Tryout) {
    this.#put('tryout', tryout.id, tryout.at, tryout)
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
        .map((row) => String(row['mint'])),
    )
  }
  /** Model calls are only needed for today's totals. */
  dropCallsBefore(time: number) {
    this.#db.prepare("DELETE FROM docs WHERE kind='call' AND at<?").run(time)
  }
  /** Real trades survive clearing paper results. The wallet key is never stored. */
  liveLedger(): LiveLedger {
    return (
      this.#list<LiveLedger>('live')[0] ?? { address: null, buying: null, holdings: [], trades: [] }
    )
  }
  saveLiveLedger(ledger: LiveLedger) {
    this.#put('live', 'ledger', 0, ledger)
  }
  /** Clears paper results so a new experiment starts clean. Settings and usage history stay. */
  resetPaper() {
    this.#db.exec(
      "DELETE FROM docs WHERE kind IN ('account','position','trade','decision','equity','pick','tryout'); DELETE FROM bench;",
    )
  }
  close() {
    this.#db.close()
  }
}

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export interface Waiting {
  seq: number
  revision: number
  kind: string
  id: string
  json: string
}

/**
 * A small file on disk that is written before anything else and never waits for PostgreSQL. It
 * holds records on their way to the database, and what the app needs to look after open trades.
 */
export class LocalQueue {
  #db: DatabaseSync
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
    this.#db = new DatabaseSync(file)
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS waiting(
        seq INTEGER PRIMARY KEY AUTOINCREMENT, revision INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, UNIQUE(kind, id));
      CREATE TABLE IF NOT EXISTS state(
        kind TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(kind, id));
      CREATE TABLE IF NOT EXISTS bench(mint TEXT PRIMARY KEY, until INTEGER NOT NULL);
    `)
  }

  /** Several changes together, so a crash leaves all of them or none. */
  together(work: () => void) {
    this.#db.exec('BEGIN')
    try {
      work()
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }
  /** A newer copy of a record replaces the one still waiting, and keeps its place in the line. */
  add(kind: string, id: string, record: unknown) {
    this.#db
      .prepare(
        `INSERT INTO waiting(kind, id, json) VALUES (?, ?, ?)
         ON CONFLICT(kind, id) DO UPDATE SET json = excluded.json, revision = revision + 1`,
      )
      .run(kind, id, JSON.stringify(record))
  }
  next(limit: number): Waiting[] {
    return this.#db
      .prepare('SELECT seq, revision, kind, id, json FROM waiting ORDER BY seq LIMIT ?')
      .all(limit) as unknown as Waiting[]
  }
  /** Leaves it in the queue when it changed while it was being saved. */
  done({ seq, revision }: Waiting) {
    this.#db.prepare('DELETE FROM waiting WHERE seq = ? AND revision = ?').run(seq, revision)
  }
  get length(): number {
    return Number(this.#db.prepare('SELECT count(*) AS total FROM waiting').get()?.['total'] ?? 0)
  }

  keep(kind: string, id: string, record: unknown) {
    this.#db
      .prepare('INSERT OR REPLACE INTO state VALUES (?, ?, ?)')
      .run(kind, id, JSON.stringify(record))
  }
  drop(kind: string, id?: string) {
    if (id === undefined) this.#db.prepare('DELETE FROM state WHERE kind = ?').run(kind)
    else this.#db.prepare('DELETE FROM state WHERE kind = ? AND id = ?').run(kind, id)
  }
  kept(kind: string): unknown[] {
    return this.#db
      .prepare('SELECT json FROM state WHERE kind = ? ORDER BY rowid')
      .all(kind)
      .map((row) => JSON.parse(String(row['json'])) as unknown)
  }

  bench(mint: string, until: number) {
    this.#db.prepare('INSERT OR REPLACE INTO bench VALUES (?, ?)').run(mint, until)
  }
  benched(now: number): Set<string> {
    this.#db.prepare('DELETE FROM bench WHERE until <= ?').run(now)
    const rows = this.#db.prepare('SELECT mint FROM bench').all()
    return new Set(rows.map((row) => String(row['mint'])))
  }
  clearBench() {
    this.#db.exec('DELETE FROM bench')
  }
  close() {
    this.#db.close()
  }
}

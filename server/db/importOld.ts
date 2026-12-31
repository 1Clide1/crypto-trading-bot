import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import { engine } from '../engine/index.ts'
import { Store } from '../store.ts'
import { databaseConfig, openDatabase } from './connect.ts'
import type { Database } from './connect.ts'
import { readHistory } from './history.ts'
import type { History } from './history.ts'
import { APP_DATABASE } from './setup.ts'
import { SCHEMAS } from './records.ts'
import type { Kind, Records } from './records.ts'

/** No coin can do this in a few minutes. It happened once, from one wrong price. */
const IMPOSSIBLE_GAIN_PCT = 10_000

type OldRecords = {
  [
    Name in Exclude<
      Kind,
      'restart' | 'switch' | 'uptime' | 'cost' | 'origin' | 'earlyRise' | 'price'
    >
  ]: Records[Name][]
}

/** Reads the old single table. The file is only read, never changed. */
export function readOld(file: string): OldRecords {
  const old = new DatabaseSync(file, { readOnly: true })
  try {
    const list = (kind: string) =>
      old
        .prepare('SELECT json FROM docs WHERE kind = ? ORDER BY at, rowid')
        .all(kind)
        .map((row) => JSON.parse(String(row['json'])) as never)
    return {
      settings: list('settings'),
      account: list('account'),
      decision: list('decision'),
      position: list('position'),
      trade: list('trade'),
      equity: list('equity'),
      call: list('call'),
      pick: list('pick'),
      tryout: list('tryout'),
      live: list('live'),
    }
  } finally {
    old.close()
  }
}

interface Correction {
  /** The balance the false trade was added to, and how much of it never existed. */
  strategy: string
  falseUsd: number
  from: number
}

/**
 * Takes a trade that cannot be real out of the results. The coin was bought, so its cost comes back
 * as if nothing had happened; what it would have brought is not known.
 */
export function voidImpossible(records: OldRecords) {
  const isImpossible = (trade: Records['trade']) => trade.pnlPct > IMPOSSIBLE_GAIN_PCT
  const voided = records.trade.filter(isImpossible)
  const corrections: Correction[] = voided.map(({ strategy, pnlUsd, openedAt }) => ({
    strategy,
    falseUsd: pnlUsd,
    from: openedAt,
  }))
  const falseIn = (strategy: string) =>
    corrections
      .filter((entry) => entry.strategy === strategy)
      .reduce((total, entry) => total + entry.falseUsd, 0)
  /** A balance only holds false money once it is larger than all of it. */
  const correct = (strategy: string, usd: number) => {
    const falseUsd = falseIn(strategy)
    return falseUsd > 0 && usd > falseUsd ? usd - falseUsd : usd
  }
  // A sale in two parts leaves a moment with only one of them booked. Its value is not known.
  const isBetween = ({ strategy, equityUsd }: Records['equity']) =>
    falseIn(strategy) > 0 && equityUsd > falseIn(strategy) * 0.01 && equityUsd <= falseIn(strategy)
  return {
    voided,
    dropped: records.equity.filter(isBetween),
    records: {
      ...records,
      trade: records.trade.filter((trade) => !isImpossible(trade)),
      equity: records.equity
        .filter((point) => !isBetween(point))
        .map((point) => ({ ...point, equityUsd: correct(point.strategy, point.equityUsd) })),
      account: records.account.map((account) => ({
        ...account,
        cashUsd: correct(account.strategy, account.cashUsd),
        equityUsd: correct(account.strategy, account.equityUsd),
        dayStartEquityUsd: correct(account.strategy, account.dayStartEquityUsd),
      })),
    },
  }
}

/** The old app saved a balance only once it changed. Until then it was the starting amount. */
export function withEveryAccount(records: OldRecords): OldRecords {
  const usd = records.settings[0]?.bankPerStrategyUsd ?? DEFAULT_SETTINGS.bankPerStrategyUsd
  const named = new Set(records.account.map(({ strategy }) => strategy))
  const used = new Set(
    [...records.equity, ...records.trade, ...records.position].map(({ strategy }) => strategy),
  )
  const missing = [...used].filter((strategy) => !named.has(strategy))
  return {
    ...records,
    account: [
      ...records.account,
      ...missing.map((strategy) => ({
        strategy,
        startUsd: usd,
        cashUsd: usd,
        dayStartEquityUsd: usd,
        equityUsd: usd,
      })),
    ],
  }
}

/** The same record gives the same text, whatever order its fields are in. */
const inOrder = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(inOrder)
    : value !== null && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries<unknown>(value as Record<string, unknown>)
            .toSorted(([left], [right]) => left.localeCompare(right))
            .map(([key, inner]) => [key, inOrder(inner)]),
        )
      : value

/** Compares what was read from the old file with what the new database gives back. */
export function differences(old: OldRecords, now: History): string[] {
  const compare = (name: string, before: object[], after: object[]) => {
    const sorted = (records: object[]) =>
      records.map((record) => JSON.stringify(inOrder(record))).toSorted()
    const [left, right] = [sorted(before), sorted(after)]
    if (left.length !== right.length) return [`${name}: ${left.length} before, ${right.length} now`]
    const changed = left.filter((record, index) => record !== right[index]).length
    return changed ? [`${name}: ${changed} of ${left.length} are not the same`] : []
  }
  return [
    ...compare('accounts', old.account, now.accounts),
    ...compare('trades', old.trade, now.trades),
    ...compare('open trades', old.position, now.positions),
    ...compare('balances', old.equity, now.equity),
    ...compare('decisions', old.decision, now.decisions),
    ...compare('listed coins', old.pick, now.picks),
    ...compare('followed coins', old.tryout, now.tryouts),
    ...compare('model calls', old.call, now.calls),
  ]
}

async function noteVoided(database: Database, voided: Records['trade'][]) {
  for (const trade of voided) {
    const reason = `A gain of ${Math.round(trade.pnlPct)}% cannot be real: one wrong price was believed.`
    const { id: poolId } = await database
      .selectFrom('pools')
      .select('id')
      .where('strategy_id', '=', trade.strategy)
      .orderBy('id')
      .executeTakeFirstOrThrow()
    await database
      .insertInto('coins')
      .values({ mint: trade.mint, symbol: trade.symbol })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
    await database
      .insertInto('trades')
      .values({
        id: trade.id,
        pool_id: poolId,
        strategy_version_id: `${trade.strategy}@1`,
        mint: trade.mint,
        status: 'void',
        opened_at: new Date(trade.openedAt),
        closed_at: new Date(trade.closedAt),
        cost_usd: trade.costUsd,
        fees_usd: trade.feesUsd,
        proceeds_usd: trade.proceedsUsd,
        pnl_usd: trade.pnlUsd,
        pnl_pct: trade.pnlPct,
        exit_reason: trade.exitReason,
        void_reason: reason,
        confidence: trade.confidence,
        is_practice: trade.isPractice ?? false,
      })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
    await database
      .insertInto('data_issues')
      .values({
        id: randomUUID(),
        at: new Date(),
        source: 'import',
        reason,
        record: JSON.stringify(trade),
        resolved_at: new Date(),
        resolution: 'Void. The balances were corrected by the same amount.',
      })
      .execute()
  }
}

/** Moves the old file into the database, then reads everything back and compares it. */
export async function importOld(oldFile: string, localFile: string, database: Database) {
  const known = await database
    .selectFrom('trades')
    .select(({ fn }) => fn.countAll<string>().as('total'))
    .executeTakeFirstOrThrow()
  if (Number(known.total)) throw new Error('The database already has trades. Nothing was imported.')
  const original = readOld(oldFile)
  const { records, voided, dropped } = voidImpossible(withEveryAccount(original))
  const refused = Object.entries(records).flatMap(([kind, list]) =>
    list.flatMap((record) => {
      const checked = SCHEMAS[kind as Kind].safeParse(record)
      return checked.success ? [] : [`${kind}: ${checked.error.issues[0]?.message}`]
    }),
  )
  if (refused.length) throw new Error(`${refused.length} old records fail a check: ${refused[0]}`)

  const store = new Store(localFile, { database, strategies: engine.strategies })
  if (!(await store.open())) throw new Error(`No connection: ${store.health.problem}`)
  const [settings] = records.settings
  if (settings) store.saveSettings(settings)
  const [ledger] = records.live
  if (ledger) store.saveLiveLedger(ledger)
  records.account.forEach((account) => store.saveAccount(account))
  records.decision.forEach((decision) => store.saveDecision(decision))
  records.position.forEach((position) => store.savePosition(position))
  records.trade.forEach((trade) => store.addTrade(trade))
  records.equity.forEach((point) => store.addEquity(point))
  records.pick.forEach((pick) => store.savePick(pick))
  records.tryout.forEach((tryout) => store.saveTryout(tryout))
  records.call.forEach((call) => store.addCall(call))
  await store.settle()
  const { issues, waiting } = store.health
  await noteVoided(database, voided)
  const lost = differences(records, await readHistory(database, 0))
  const counts = Object.fromEntries(
    Object.entries(original).map(([kind, list]) => [kind, list.length]),
  )
  return { counts, voided: voided.length, dropped: dropped.length, issues, waiting, lost, store }
}

if (import.meta.main) {
  const config = databaseConfig()
  if (!config) throw new Error('database.local.json is missing.')
  const database = openDatabase(config, 'app', APP_DATABASE)
  const { store, ...report } = await importOld('data/desk.db', 'data/local.db', database)
  console.info(report)
  console.info(report.lost.length ? 'NOT the same. Keep using the old file.' : 'Nothing was lost.')
  await store.close()
}

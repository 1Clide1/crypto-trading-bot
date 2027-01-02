import type { Transaction } from 'kysely'
import { sql } from 'kysely'
import type { Series } from '../engine/lab.ts'
import type { Database } from './connect.ts'
import type { CANDLE_SOURCES, Tables } from './tables.ts'

export interface CandleRecord {
  /** Exactly one of the two: a coin, or what it is compared with. */
  mint: string | null
  benchmark: 'BTC' | 'SOL' | null
  minutes: number
  source: (typeof CANDLE_SOURCES)[number]
  bars: {
    at: number
    open: number
    high: number
    low: number
    close: number
    volumeUsd: number | null
  }[]
  /** Only with the last part of a history: when it was read, and what it lacks. */
  read: { at: number; note: string } | null
}

const DAY_MS = 24 * 60 * 60_000
/** The newest fifth of six months is kept back for blind tests. */
const BLIND_MS = 0.2 * 183 * DAY_MS

/** Candles from this moment on are hidden from the agents and from tuning. */
export async function blindFrom(trx: Transaction<Tables> | Database, now: number): Promise<Date> {
  const blocks = await trx.selectFrom('blind.blocks').selectAll().orderBy('from_at').execute()
  const hidden = blocks.find(({ opened_at }) => opened_at === null)
  if (hidden) return hidden.from_at
  // Once every block was used, whatever came after them is the next one.
  const last = blocks.at(-1)
  if (last) return last.to_at
  const from = new Date(now - BLIND_MS)
  await trx
    .insertInto('blind.blocks')
    .values({ id: 'first', from_at: from, to_at: new Date(now), opened_at: null })
    .onConflict((conflict) => conflict.doNothing())
    .execute()
  return from
}

export async function writeCandles(trx: Transaction<Tables>, record: CandleRecord): Promise<void> {
  const { mint, benchmark, minutes, source, bars, read } = record
  const reading = read ? { read_at: new Date(read.at), note: read.note } : {}
  // Also when nothing changes, because the number of the series is needed.
  const { id } = await trx
    .insertInto('candle_series')
    .values({ mint, benchmark, minutes, source, read_at: null, note: null, ...reading })
    .onConflict((conflict) =>
      conflict
        .columns(['mint', 'benchmark', 'minutes', 'source'])
        .doUpdateSet({ minutes, ...reading }),
    )
    .returning('id')
    .executeTakeFirstOrThrow()
  if (!bars.length) return
  const hiddenFrom = await blindFrom(trx, Date.now())
  const rows = bars.map(({ at, volumeUsd, ...bar }) => ({
    ...{ series_id: id, at: new Date(at), volume_usd: volumeUsd },
    ...bar,
  }))
  const parts = [
    ['candles', rows.filter(({ at }) => at < hiddenFrom)],
    ['blind.candles', rows.filter(({ at }) => at >= hiddenFrom)],
  ] as const
  for (const [table, own] of parts)
    if (own.length)
      await trx
        .insertInto(table)
        .values(own)
        .onConflict((conflict) => conflict.columns(['series_id', 'at']).doNothing())
        .execute()
}

/** One size of one coin that has to be read, or read further. */
export interface HistoryNeed {
  mint: string
  minutes: number
  /** null: it was never read to the end. */
  readAt: number | null
  oldest: number | null
  newest: number | null
}
/**
 * Coins the app has met, from launchpads that are on. Never read comes first, and long candles
 * before short ones: a few questions then give every coin a history.
 */
export async function historiesNeeded(
  database: Database,
  readBefore: number,
  /** Coins that had trouble. They must not take the place of others. */
  waiting: string[],
  most = 20,
  /** Filtered coins are read too, or nobody could tell whether the filter is right. */
  side: 'kept' | 'filtered' = 'kept',
): Promise<HistoryNeed[]> {
  const isKept = side === 'kept'
  const { rows } = await sql<{
    mint: string
    minutes: number
    read_at: Date | null
    oldest: Date | null
    newest: Date | null
  }>`
    select coins.mint, sizes.minutes, series.read_at,
      least((select min(at) from candles where series_id = series.id),
        (select min(at) from blind.candles where series_id = series.id)) as oldest,
      greatest((select max(at) from candles where series_id = series.id),
        (select max(at) from blind.candles where series_id = series.id)) as newest
    from coins
    left join launchpads on launchpads.id = coins.launchpad_id
    cross join (values (5), (60), (1440)) as sizes (minutes)
    left join candle_series as series
      on series.mint = coins.mint and series.minutes = sizes.minutes
    left join backtest_coins as tested on tested.mint = coins.mint
    -- Others were only met on the way, and are never traded.
    where case when ${isKept} then launchpads.access <> 'off' and (tested.mint is not null or exists (
          select from prices where prices.mint = coins.mint and prices.mcap_usd >= 1000000))
        else tested.mint is null and exists (select from prices where prices.mint = coins.mint) end
      and coins.mint <> all(${waiting}::text[])
      and (series.read_at is null or series.read_at < ${new Date(readBefore)})
    -- What is tested comes first, and of that what the app rates highest.
    order by series.read_at is not null, tested.mint is null,
      case when ${isKept} then sizes.minutes end desc nulls last,
      tested.priority desc nulls last,
      -- A fair sample of the others, and always the same one.
      case when ${isKept} then '' else md5(coins.mint) end,
      -- One of them after the other, because only a whole history can be tested. Minutes come last.
      case when ${isKept} then coins.first_seen_at end, coins.mint, sizes.minutes desc
    limit ${most}`.execute(database)
  return rows.map(({ mint, minutes, read_at, oldest, newest }) => ({
    ...{ mint, minutes, readAt: read_at?.getTime() ?? null },
    ...{ oldest: oldest?.getTime() ?? null, newest: newest?.getTime() ?? null },
  }))
}

/** When all sizes were last read. null: at least one never was. */
export async function benchmarkReadAt(
  database: Database,
  benchmark: 'BTC' | 'SOL',
): Promise<number | null> {
  const rows = await database
    .selectFrom('candle_series')
    .select('read_at')
    .where('benchmark', '=', benchmark)
    .execute()
  const times = rows.flatMap(({ read_at }) => read_at?.getTime() ?? [])
  return rows.length && times.length === rows.length ? Math.min(...times) : null
}

interface SeriesRow {
  name: string
  supply: number | null
  latest: number | null
  met_at: Date | null
  read_at: Date | null
  minutes: number
  bars: [number, number, number, number, number, number | null, number | null][]
}
async function readOne(database: Database, id: number, isBlind: boolean): Promise<SeriesRow[]> {
  // The candles from before are needed too: a strategy looks back.
  const from = isBlind
    ? sql`(select * from candles union all select * from blind.candles) as known`
    : sql`candles as known`
  const { rows } = await sql<SeriesRow>`
    select coalesce(benchmark, mint) as name, read_at, candle_series.minutes,
      (select (mcap_usd / price_usd)::float8 from prices
        where prices.mint = candle_series.mint and mcap_usd > 0 order by at, source limit 1) as supply,
      (select (mcap_usd / price_usd)::float8 from prices
        where prices.mint = candle_series.mint and mcap_usd > 0 order by at desc, source limit 1) as latest,
      (select first_seen_at from coins where coins.mint = candle_series.mint) as met_at,
      json_agg(json_build_array(extract(epoch from at) * 1000, open::float8, high::float8,
        low::float8, close::float8, volume_usd::float8,
        (select (mcap_usd / price_usd)::float8 from prices
          where prices.mint = candle_series.mint and mcap_usd > 0
          and prices.at <= known.at + candle_series.minutes * interval '1 minute'
          order by prices.at desc, source limit 1)) order by at) as bars
    from candle_series join ${from} on known.series_id = candle_series.id
    where candle_series.id = ${id} group by candle_series.id`.execute(database)
  return rows
}

/** Without the candles that are hidden for the blind test, unless asked for. With the supply that gives a coin its worth. */
export async function readSeries(
  database: Database,
  minutes: number,
  /** Only while a version has its turn at the blind test. */
  isBlind = false,
): Promise<
  (Series & { observed: (number | null)[]; supply: number | null; metAt: number | null })[]
> {
  const known = await database
    .selectFrom('candle_series')
    .select('id')
    .where('minutes', '=', minutes)
    .orderBy('id')
    .execute()
  // One at a time: all candles at once can take longer than a question may.
  const rows = await known.reduce<Promise<SeriesRow[]>>(
    async (before, { id }) => [...(await before), ...(await readOne(database, id, isBlind))],
    Promise.resolve([]),
  )
  return rows.map(({ name, supply, latest, met_at, read_at, minutes: size, bars }) => ({
    ...{ mint: name, supply, metAt: met_at?.getTime() ?? null },
    supplyChanged: supply !== null && latest !== null && Math.abs(latest - supply) > 0.05 * supply,
    // Not read to the end yet: nothing is known after its newest candle.
    readUntil: read_at?.getTime() ?? (bars.at(-1)?.[0] ?? 0) + size * 60_000,
    observed: bars.map((row) => row[6]),
    bars: bars.map(([at, open, high, low, close, volume]) => ({
      ...{ t: at, o: open, h: high, l: low, c: close, v: volume },
    })),
  }))
}

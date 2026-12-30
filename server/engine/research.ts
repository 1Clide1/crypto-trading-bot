/**
 * Strategy research: is any simple rule profitable after costs, or is this noise?
 *
 * Live strategies are not changed from this file.
 * Candles cache under data/candles/ so a rerun can resume without refetching.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DEFAULT_SETTINGS,
  type Candidate,
  type Position,
  type Settings,
  type Trade,
} from '../../shared/types.ts'
import { parseOhlcv, type Candle, type PoolMeta } from './backtest.ts'
import { isExcludedToken } from './exclusions.ts'
import { asRecord, fetchJson, str } from './http.ts'
import { buy, mark, sell } from './paper.ts'

const GECKO = 'https://api.geckoterminal.com/api/v2'
const GECKO_GAP_MS = 12_000
const CACHE = path.resolve('data/candles')
const TARGET_POOLS = 28
const NETWORK_BUDGET_MS = 55_000

export type GridRule = {
  id: string
  entry5mPct: number
  stopPct: number
  takeProfitPct: number
  maxHoldMinutes: number
}

export type StatRow = {
  name: string
  trades: number
  winRatePct: number | null
  meanNetPct: number | null
  ci95Low: number | null
  ci95High: number | null
  profitFactor: number | null
}

/** Chosen in advance: 2 x 3 x 3 x 2 = 36 combinations. */
export const GRID: GridRule[] = [3, 5].flatMap((entry5mPct) =>
  [6, 8, 10].flatMap((stopPct) =>
    [8, 15, 50].flatMap((takeProfitPct) =>
      [20, 90].map((maxHoldMinutes) => ({
        id: `e${entry5mPct}-s${stopPct}-tp${takeProfitPct}-h${maxHoldMinutes}`,
        entry5mPct,
        stopPct,
        takeProfitPct,
        maxHoldMinutes,
      })),
    ),
  ),
)

type CachedPool = PoolMeta & { source: string; died: boolean; candles: Candle[] }

function windowChange(candles: Candle[], index: number, bars: number): number | null {
  const start = Math.max(0, index - bars + 1)
  const first = candles[start]
  const last = candles[index]
  if (!first || !last || !(first.o > 0)) return null
  return ((last.c - first.o) / first.o) * 100
}

function buyLead(candles: Candle[], index: number, bars: number): boolean {
  const start = Math.max(0, index - bars + 1)
  const slice = candles.slice(start, index + 1)
  const up = slice.filter((bar) => bar.c >= bar.o).reduce((accum, bar) => accum + bar.v, 0)
  const down = slice.filter((bar) => bar.c < bar.o).reduce((accum, bar) => accum + bar.v, 0)
  return up > down
}

function dummyCandidate(meta: PoolMeta, price: number, at: number): Candidate {
  const empty = {
    priceChangePct: null,
    buyVolumeUsd: 0,
    sellVolumeUsd: 0,
    buys: 0,
    sells: 0,
    traders: 0,
    holderChangePct: null,
  }
  return {
    mint: meta.mint,
    symbol: meta.symbol,
    name: meta.name,
    icon: null,
    pairAddress: meta.pool,
    priceUsd: price,
    mcapUsd: meta.mcapUsd,
    liquidityUsd: meta.liquidityUsd,
    holderCount: null,
    ageMinutes: null,
    m5: empty,
    h1: empty,
    h6: empty,
    h24: empty,
    organicScore: null,
    topHoldersPct: null,
    devPct: null,
    bundlerPct: null,
    insiderWallets: null,
    mintAuthorityDisabled: true,
    freezeAuthorityDisabled: true,
    lpLockedPct: null,
    rugRisks: [],
    fetchedAt: at,
  }
}

function costSettings(mult: number): Settings {
  return {
    ...DEFAULT_SETTINGS,
    feePct: DEFAULT_SETTINGS.feePct * mult,
    fixedFeeUsd: DEFAULT_SETTINGS.fixedFeeUsd * mult,
  }
}

function closeAt(
  pos: Position,
  price: number,
  reason: Trade['exitReason'],
  at: number,
  meta: PoolMeta,
  settings: Settings,
): Trade | null {
  const marked = mark(pos, { mint: pos.mint, priceUsd: price, liquidityUsd: meta.liquidityUsd, at })
  return sell(marked, { sellFraction: 1, reason, detail: reason }, settings, at).trade
}

function manage(
  pos: Position,
  candles: Candle[],
  barIndex: number,
  meta: PoolMeta,
  rule: { stopPct: number; takeProfitPct: number; maxHoldMinutes: number },
  settings: Settings,
): { trade: Trade; exitIndex: number } | null {
  const bar = candles[barIndex]
  if (!bar) {
    const last = candles[candles.length - 1]
    if (!last) return null
    const trade = closeAt(pos, last.c, 'time', last.t, meta, settings)
    return trade ? { trade, exitIndex: candles.length - 1 } : null
  }

  const stopPrice = pos.entryPrice * (1 - rule.stopPct / 100)
  const tpPrice = pos.entryPrice * (1 + rule.takeProfitPct / 100)

  if (bar.o <= stopPrice) {
    const trade = closeAt(pos, bar.o, 'stop', bar.t, meta, settings)
    return trade ? { trade, exitIndex: barIndex } : null
  }
  if (bar.l <= stopPrice) {
    const fillPx = bar.o < stopPrice ? bar.o : stopPrice
    const trade = closeAt(pos, fillPx, 'stop', bar.t, meta, settings)
    return trade ? { trade, exitIndex: barIndex } : null
  }
  if (bar.h >= tpPrice) {
    const trade = closeAt(pos, tpPrice, 'take-profit', bar.t, meta, settings)
    return trade ? { trade, exitIndex: barIndex } : null
  }
  const held = (bar.t + 59_000 - pos.openedAt) / 60_000
  if (held >= rule.maxHoldMinutes) {
    const trade = closeAt(pos, bar.c, 'time', bar.t + 59_000, meta, settings)
    return trade ? { trade, exitIndex: barIndex } : null
  }
  const marked = mark(pos, {
    mint: pos.mint,
    priceUsd: bar.c,
    liquidityUsd: meta.liquidityUsd,
    at: bar.t + 59_000,
  })
  return manage(marked, candles, barIndex + 1, meta, rule, settings)
}

function openTrade(
  meta: PoolMeta,
  candles: Candle[],
  signalIndex: number,
  settings: Settings,
): { pos: Position; entryIndex: number } | null {
  const next = candles[signalIndex + 1]
  if (!next) return null
  const opened = buy({
    strategy: 'scalp',
    candidate: dummyCandidate(meta, next.o, next.t),
    sizeUsd: 10,
    confidence: null,
    decisionId: null,
    settings,
    now: next.t,
    id: `${meta.pool}-${next.t}`,
  })
  return { pos: opened.position, entryIndex: signalIndex + 1 }
}

export function replayRule(
  pool: CachedPool,
  rule: GridRule,
  settings: Settings,
  fromT: number,
  toT: number,
): Trade[] {
  const walk = (index: number, busyUntil: number, trades: Trade[]): Trade[] => {
    if (index >= pool.candles.length - 1) return trades
    if (index <= busyUntil) return walk(index + 1, busyUntil, trades)
    const next = pool.candles[index + 1]
    if (!next || next.t < fromT || next.t >= toT) return walk(index + 1, busyUntil, trades)
    const m5 = windowChange(pool.candles, index, 5)
    const h1 = windowChange(pool.candles, index, 60)
    if (m5 === null || h1 === null) return walk(index + 1, busyUntil, trades)
    if (!(m5 >= rule.entry5mPct && h1 >= 0 && buyLead(pool.candles, index, 5))) {
      return walk(index + 1, busyUntil, trades)
    }
    const opened = openTrade(pool, pool.candles, index, settings)
    if (!opened) return walk(index + 1, busyUntil, trades)
    const done = manage(opened.pos, pool.candles, opened.entryIndex, pool, rule, settings)
    if (!done) return walk(index + 1, busyUntil, trades)
    return walk(index + 1, done.exitIndex, [...trades, done.trade])
  }
  return walk(60, -1, [])
}

function mulberry32(seed: number): () => number {
  const step = (accum: number): { a: number; value: number } => {
    const next = (accum + 0x6d2b79f5) >>> 0
    const t1 = Math.imul(next ^ (next >>> 15), next | 1)
    const t2 = t1 ^ (t1 + Math.imul(t1 ^ (t1 >>> 7), t1 | 61))
    return { a: next, value: ((t2 ^ (t2 >>> 14)) >>> 0) / 4294967296 }
  }
  const state = { a: seed >>> 0 }
  return () => {
    const out = step(state.a)
    state.a = out.a
    return out.value
  }
}

export function replayRandom(
  pool: CachedPool,
  rule: { stopPct: number; takeProfitPct: number; maxHoldMinutes: number },
  settings: Settings,
  fromT: number,
  toT: number,
  pEnter: number,
  seed: number,
): Trade[] {
  const rand = mulberry32(seed)
  const walk = (index: number, busyUntil: number, trades: Trade[]): Trade[] => {
    if (index >= pool.candles.length - 1) return trades
    if (index <= busyUntil) return walk(index + 1, busyUntil, trades)
    const next = pool.candles[index + 1]
    if (!next || next.t < fromT || next.t >= toT) return walk(index + 1, busyUntil, trades)
    if (rand() > pEnter) return walk(index + 1, busyUntil, trades)
    const opened = openTrade(pool, pool.candles, index, settings)
    if (!opened) return walk(index + 1, busyUntil, trades)
    const done = manage(opened.pos, pool.candles, opened.entryIndex, pool, rule, settings)
    if (!done) return walk(index + 1, busyUntil, trades)
    return walk(index + 1, done.exitIndex, [...trades, done.trade])
  }
  return walk(60, -1, [])
}

export function summarize(name: string, trades: Trade[]): StatRow {
  if (trades.length === 0) {
    return {
      name,
      trades: 0,
      winRatePct: null,
      meanNetPct: null,
      ci95Low: null,
      ci95High: null,
      profitFactor: null,
    }
  }
  const wins = trades.filter((trade) => trade.pnlUsd > 0)
  const losses = trades.filter((trade) => trade.pnlUsd <= 0)
  const mean = trades.reduce((accum, trade) => accum + trade.pnlPct, 0) / trades.length
  const sd =
    trades.length > 1
      ? Math.sqrt(
          trades.reduce((accum, trade) => accum + (trade.pnlPct - mean) ** 2, 0) /
            (trades.length - 1),
        )
      : 0
  const se = sd / Math.sqrt(trades.length)
  const grossWins = wins.reduce((accum, trade) => accum + trade.pnlUsd, 0)
  const grossLoss = Math.abs(losses.reduce((accum, trade) => accum + trade.pnlUsd, 0))
  return {
    name,
    trades: trades.length,
    winRatePct: (wins.length / trades.length) * 100,
    meanNetPct: mean,
    ci95Low: mean - 1.96 * se,
    ci95High: mean + 1.96 * se,
    profitFactor: losses.length === 0 ? null : grossWins / (grossLoss || 1e-12),
  }
}

function printTable(title: string, rows: StatRow[]): string {
  const header =
    'name                                      trades  win%    mean%     95% CI              PF'
  const lines = rows.map((row) => {
    const win = row.winRatePct === null ? '  n/a' : row.winRatePct.toFixed(1).padStart(5)
    const mean = row.meanNetPct === null ? '   n/a' : row.meanNetPct.toFixed(2).padStart(7)
    const ci =
      row.ci95Low === null || row.ci95High === null
        ? 'n/a'
        : `[${row.ci95Low.toFixed(2)}, ${row.ci95High.toFixed(2)}]`
    const pf = row.profitFactor === null ? ' n/a' : row.profitFactor.toFixed(2).padStart(5)
    return `${row.name.padEnd(42)} ${String(row.trades).padStart(6)} ${win} ${mean} ${ci.padEnd(20)} ${pf}`
  })
  return [title, header, ...lines].join('\n')
}

function parsePools(
  raw: unknown,
  source: string,
): Array<PoolMeta & { source: string; died: boolean }> {
  const root = asRecord(raw)
  const data = root?.data
  if (!Array.isArray(data)) return []
  return data.flatMap((row) => {
    const rec = asRecord(row)
    const attrs = asRecord(rec?.attributes)
    const rel = asRecord(rec?.relationships)
    const base = asRecord(asRecord(rel?.base_token)?.data)
    const pool = str(attrs?.address)
    const baseId = str(base?.id)
    const mint = baseId?.startsWith('solana_') ? baseId.slice('solana_'.length) : baseId
    const name = str(attrs?.name) ?? mint ?? 'unknown'
    if (!pool || !mint) return []
    const symbol = name.split('/')[0]?.trim() || mint.slice(0, 6)
    if (isExcludedToken({ mint, symbol, name })) return []
    const liq = Number(attrs?.reserve_in_usd)
    const mcap = Number(attrs?.market_cap_usd ?? attrs?.fdv_usd)
    const liquidityUsd = Number.isFinite(liq) ? liq : 0
    return [
      {
        pool,
        mint,
        symbol,
        name,
        liquidityUsd,
        mcapUsd: Number.isFinite(mcap) ? mcap : 0,
        createdAt: str(attrs?.pool_created_at),
        source,
        died: liquidityUsd > 0 && liquidityUsd < 8_000,
      },
    ]
  })
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

async function loadCachedPools(): Promise<CachedPool[]> {
  const index = await readJson(path.join(CACHE, 'index.json'))
  if (!Array.isArray(index)) return []
  const loaded = await Promise.all(
    index.map(async (row) => {
      const rec = asRecord(row)
      const pool = str(rec?.pool)
      if (!pool) return null
      const raw = await readJson(path.join(CACHE, `${pool}.json`))
      const candles = parseOhlcv(raw)
      if (candles.length < 80) return null
      const first = candles[0]
      const last = candles[candles.length - 1]
      const dumped = Boolean(first && last && last.c < first.c * 0.2)
      return {
        pool,
        mint: str(rec?.mint) ?? pool,
        symbol: str(rec?.symbol) ?? pool.slice(0, 6),
        name: str(rec?.name) ?? pool,
        liquidityUsd: typeof rec?.liquidityUsd === 'number' ? rec.liquidityUsd : 0,
        mcapUsd: typeof rec?.mcapUsd === 'number' ? rec.mcapUsd : 0,
        createdAt: str(rec?.createdAt),
        source: str(rec?.source) ?? 'cache',
        died: rec?.died === true || dumped,
        candles,
      } satisfies CachedPool
    }),
  )
  return loaded.filter((pool): pool is CachedPool => pool !== null)
}

async function discoverPools(): Promise<Array<PoolMeta & { source: string; died: boolean }>> {
  const urls: Array<{ url: string; source: string }> = [
    { url: `${GECKO}/networks/solana/trending_pools?page=1`, source: 'trending' },
    { url: `${GECKO}/networks/solana/trending_pools?page=2`, source: 'trending' },
    { url: `${GECKO}/networks/solana/pools?page=1`, source: 'top' },
    { url: `${GECKO}/networks/solana/pools?page=2`, source: 'top' },
    { url: `${GECKO}/networks/solana/pools?page=3`, source: 'top' },
    { url: `${GECKO}/networks/solana/new_pools?page=1`, source: 'new' },
    { url: `${GECKO}/networks/solana/new_pools?page=2`, source: 'new' },
  ]

  const collect = async (
    index: number,
    byPool: Map<string, PoolMeta & { source: string; died: boolean }>,
  ): Promise<Map<string, PoolMeta & { source: string; died: boolean }>> => {
    const item = urls[index]
    if (!item) return byPool
    try {
      const raw = await fetchJson(item.url, { timeoutMs: 12_000, minIntervalMs: GECKO_GAP_MS })
      for (const pool of parsePools(raw, item.source)) {
        if (!byPool.has(pool.pool)) byPool.set(pool.pool, pool)
      }
    } catch (err) {
      console.log(`list skip ${item.source}: ${err instanceof Error ? err.message : String(err)}`)
    }
    return collect(index + 1, byPool)
  }

  const all = [...(await collect(0, new Map())).values()]
  const buckets = [
    all.filter((pool) => pool.mcapUsd >= 5_000_000),
    all.filter((pool) => pool.mcapUsd >= 1_000_000 && pool.mcapUsd < 5_000_000),
    all.filter((pool) => pool.mcapUsd > 0 && pool.mcapUsd < 1_000_000),
    all.filter((pool) => pool.died || pool.source === 'new'),
  ]
  const picked = buckets.reduce<Array<PoolMeta & { source: string; died: boolean }>>(
    (acc, bucket) => {
      const extra = bucket.filter((pool) => !acc.some((x) => x.pool === pool.pool))
      return [...acc, ...extra].slice(0, TARGET_POOLS + 8)
    },
    [],
  )
  const rest = all.filter((pool) => !picked.some((x) => x.pool === pool.pool))
  return [...picked, ...rest].slice(0, TARGET_POOLS + 8)
}

async function fillCache(): Promise<{ cached: number; fetched: number; resume: boolean }> {
  await mkdir(CACHE, { recursive: true })
  const started = Date.now()
  const existingIndex = await readJson(path.join(CACHE, 'index.json'))
  const index =
    Array.isArray(existingIndex) && existingIndex.length > 0
      ? existingIndex
      : (await discoverPools()).map((pool) => ({ ...pool }))
  if (!Array.isArray(existingIndex) || existingIndex.length === 0) {
    await writeFile(path.join(CACHE, 'index.json'), JSON.stringify(index, null, 2))
  }

  const fetchOne = async (
    slot: number,
    fetched: number,
  ): Promise<{ cached: number; fetched: number; resume: boolean }> => {
    const row = asRecord(index[slot])
    if (!row) return { cached: (await loadCachedPools()).length, fetched, resume: false }
    const pool = str(row.pool)
    if (!pool) return await fetchOne(slot + 1, fetched)
    const file = path.join(CACHE, `${pool}.json`)
    if (await readJson(file)) return await fetchOne(slot + 1, fetched)
    if (Date.now() - started > NETWORK_BUDGET_MS) {
      return { cached: (await loadCachedPools()).length, fetched, resume: true }
    }
    try {
      const raw = await fetchJson(
        `${GECKO}/networks/solana/pools/${pool}/ohlcv/minute?aggregate=1&limit=1000&currency=usd`,
        { timeoutMs: 12_000, minIntervalMs: GECKO_GAP_MS },
      )
      await writeFile(file, JSON.stringify(raw))
      return await fetchOne(slot + 1, fetched + 1)
    } catch (err) {
      console.log(`candle skip ${pool}: ${err instanceof Error ? err.message : String(err)}`)
      return await fetchOne(slot + 1, fetched)
    }
  }

  return await fetchOne(0, 0)
}

function timeSplit(pools: CachedPool[]): { split: number; minT: number; maxT: number } {
  const times = pools
    .flatMap((pool) => pool.candles.map((candle) => candle.t))
    .sort((accum, right) => accum - right)
  const minT = times[0] ?? 0
  const maxT = times[times.length - 1] ?? 0
  return { split: minT + 0.6 * (maxT - minT), minT, maxT }
}

function runSet(
  pools: CachedPool[],
  rule: GridRule,
  settings: Settings,
  fromT: number,
  toT: number,
): Trade[] {
  return pools.flatMap((pool) => replayRule(pool, rule, settings, fromT, toT))
}

export async function runResearch(): Promise<void> {
  console.log('RESEARCH: live strategies are not changed from this result.')
  console.log(
    'BIAS: trending/top pools still lean survivor; new/low-liquidity pools are included to cut that bias.',
  )

  const fill = await fillCache()
  const pools = await loadCachedPools()
  const died = pools.filter((pool) => pool.died).length
  console.log(
    `pools cached: ${pools.length} (died/dumped: ${died}); fetched this run: ${fill.fetched}`,
  )
  if (pools.length < 25) {
    console.log(
      `RESUME: cache has ${pools.length} usable pools. Run node server/engine/research.ts again to fetch the rest.`,
    )
    return
  }
  if (fill.resume) {
    console.log(
      `Cache has ${pools.length} usable pools; remaining index entries can be fetched later.`,
    )
  }

  const { split, minT, maxT } = timeSplit(pools)
  console.log(
    `time split: train ${new Date(minT).toISOString()} .. ${new Date(split).toISOString()}; test after that until ${new Date(maxT).toISOString()}`,
  )
  console.log(`grid combinations tried: ${GRID.length}`)

  const base = costSettings(1)
  const scored = GRID.map((rule) => ({
    rule,
    train: summarize(rule.id, runSet(pools, rule, base, minT, split)),
  })).filter((x) => x.train.trades >= 8 && x.train.meanNetPct !== null)
  const best = scored.sort(
    (accum, right) => (right.train.meanNetPct ?? -Infinity) - (accum.train.meanNetPct ?? -Infinity),
  )[0] ?? {
    rule: GRID[0]!,
    train: summarize(GRID[0]!.id, runSet(pools, GRID[0]!, base, minT, split)),
  }

  const testTrades = runSet(pools, best.rule, base, split, maxT + 1)
  const testRow = summarize(`selected ${best.rule.id}`, testTrades)
  const trainRow = summarize(`train ${best.rule.id}`, runSet(pools, best.rule, base, minT, split))

  const pEnter = Math.min(
    0.08,
    Math.max(
      0.01,
      testTrades.length /
        Math.max(
          1,
          pools.reduce((accum, pool) => accum + pool.candles.length, 0),
        ),
    ),
  )
  const randomTrades = pools.flatMap((pool, index) =>
    replayRandom(pool, best.rule, base, split, maxT + 1, pEnter, 1000 + index),
  )
  const randomRow = summarize('random-entry same exits', randomTrades)

  const liveLike: GridRule = {
    id: 'live-scalp-like',
    entry5mPct: 3,
    stopPct: 6,
    takeProfitPct: 8,
    maxHoldMinutes: 20,
  }
  const liveRow = summarize(
    'live-scalp-like holdout',
    runSet(pools, liveLike, base, split, maxT + 1),
  )

  const half = costSettings(0.5)
  const dbl = costSettings(2)
  const halfRow = summarize('selected half cost', runSet(pools, best.rule, half, split, maxT + 1))
  const dblRow = summarize('selected double cost', runSet(pools, best.rule, dbl, split, maxT + 1))
  const randHalf = summarize(
    'random half cost',
    pools.flatMap((pool, index) =>
      replayRandom(pool, best.rule, half, split, maxT + 1, pEnter, 1000 + index),
    ),
  )
  const randDbl = summarize(
    'random double cost',
    pools.flatMap((pool, index) =>
      replayRandom(pool, best.rule, dbl, split, maxT + 1, pEnter, 1000 + index),
    ),
  )

  const tables = {
    selection: printTable('TRAIN selection (first 60% of time)', [trainRow]),
    holdout: printTable('HOLDOUT later 40% only', [testRow, liveRow, randomRow]),
    costs: printTable('HOLDOUT cost sensitivity', [
      halfRow,
      testRow,
      dblRow,
      randHalf,
      randomRow,
      randDbl,
    ]),
  }
  console.log(tables.selection)
  console.log(tables.holdout)
  console.log(tables.costs)

  const beatRandom = (testRow.meanNetPct ?? -Infinity) > (randomRow.meanNetPct ?? Infinity)
  const profitable = (testRow.meanNetPct ?? -Infinity) > 0 && (testRow.ci95Low ?? -Infinity) > 0
  const conclusion =
    profitable && beatRandom
      ? `Selected rule ${best.rule.id} is profitable on the holdout and beats random entry.`
      : 'No selected rule is both profitable after costs and better than random entry on the holdout. Treat the live rules as unproven.'
  console.log(conclusion)

  await mkdir(path.resolve('data'), { recursive: true })
  await writeFile(
    path.resolve('data/research.json'),
    JSON.stringify(
      {
        generatedAt: Date.now(),
        pools: pools.length,
        died,
        gridTried: GRID.length,
        selected: best.rule,
        split,
        tables: {
          train: trainRow,
          holdout: [testRow, liveRow, randomRow],
          costs: [halfRow, testRow, dblRow, randHalf, randomRow, randDbl],
        },
        printed: tables,
        conclusion,
      },
      null,
      2,
    ),
  )
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (import.meta.url === entry) {
  runResearch().catch((error: unknown) => {
    console.error(error)
    process.exitCode = 1
  })
}

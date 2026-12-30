/**
 * Replay scalp / pullback / runner on GeckoTerminal minute candles.
 *
 * Bias: today's trending pools are survivors. Coins that already died are missing,
 * so results are optimistic.
 *
 * Candle inputs that live trading has, and this replay does not:
 * - holderCount, holderChange, organicScore, bundlerPct, insiderWallets
 * - mint/freeze authorities, top holders, LP lock, RugCheck risks
 * - true buy vs sell volume (split is inferred from candle direction)
 * - historical mcap and liquidity (held at the snapshot taken at run time)
 *
 * Live minScore is not applied here. With those fields missing, candle scores
 * top out below 60, so the gate would suppress every strategy and the replay
 * would measure nothing. Entry uses the same strategy signals as live.
 *
 * No lookahead: a signal at bar i uses candles 0..i only. Entry is the next
 * candle's open. If stop and target both trade inside one candle, the stop is
 * assumed to fill first. A gap through the stop fills at the open, not the stop.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  DEFAULT_SETTINGS,
  type Candidate,
  type Position,
  type Settings,
  type StrategyId,
  type Trade,
  type Window,
} from '../../shared/types.ts'
import { fetchJson, asRecord, num, str } from './http.ts'
import { buy, exit, mark, sell } from './paper.ts'
import { signalsFor, STRATEGIES } from './strategies.ts'

export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number }

export type PoolMeta = {
  pool: string
  mint: string
  symbol: string
  name: string
  liquidityUsd: number
  mcapUsd: number
  createdAt: string | null
}

const GECKO = 'https://api.geckoterminal.com/api/v2'
const GECKO_GAP_MS = 12_000
const SETTINGS: Settings = { ...DEFAULT_SETTINGS }

export function parseOhlcv(raw: unknown): Candle[] {
  const root = asRecord(raw)
  const data = asRecord(root?.data)
  const attrs = asRecord(data?.attributes)
  const list = attrs?.ohlcv_list
  if (!Array.isArray(list)) return []
  return list
    .flatMap((row) => {
      if (!Array.isArray(row) || row.length < 6) return []
      const stamp = num(row[0])
      const open = num(row[1])
      const high = num(row[2])
      const low = num(row[3])
      const close = num(row[4])
      const volume = num(row[5])
      if (
        stamp === null ||
        open === null ||
        high === null ||
        low === null ||
        close === null ||
        volume === null
      )
        return []
      if (!(open > 0) || !(close > 0)) return []
      return [
        { t: stamp * (stamp < 1e12 ? 1000 : 1), o: open, h: high, l: low, c: close, v: volume },
      ]
    })
    .sort((left, right) => left.t - right.t)
}

function windowFrom(candles: Candle[], index: number, bars: number): Window {
  const start = Math.max(0, index - bars + 1)
  const first = candles[start]
  const last = candles[index]
  if (!first || !last) {
    return {
      priceChangePct: null,
      buyVolumeUsd: 0,
      sellVolumeUsd: 0,
      buys: 0,
      sells: 0,
      traders: 0,
      holderChangePct: null,
    }
  }
  const slice = candles.slice(start, index + 1)
  const vol = slice.reduce((left, bar) => left + bar.v, 0)
  const buys = slice.filter((bar) => bar.c >= bar.o).length
  const sells = slice.length - buys
  const up = last.c >= first.o
  return {
    priceChangePct: first.o > 0 ? ((last.c - first.o) / first.o) * 100 : null,
    buyVolumeUsd: up ? vol * 0.6 : vol * 0.4,
    sellVolumeUsd: up ? vol * 0.4 : vol * 0.6,
    buys,
    sells,
    traders: buys + sells,
    holderChangePct: null,
  }
}

export function candidateAt(meta: PoolMeta, candles: Candle[], index: number): Candidate | null {
  const bar = candles[index]
  if (!bar) return null
  const created = meta.createdAt ? Date.parse(meta.createdAt) : NaN
  return {
    mint: meta.mint,
    symbol: meta.symbol,
    name: meta.name,
    icon: null,
    pairAddress: meta.pool,
    priceUsd: bar.c,
    mcapUsd: meta.mcapUsd,
    liquidityUsd: meta.liquidityUsd,
    holderCount: null,
    ageMinutes: Number.isFinite(created) ? Math.max(0, (bar.t - created) / 60_000) : null,
    m5: windowFrom(candles, index, 5),
    h1: windowFrom(candles, index, 60),
    h6: windowFrom(candles, index, 360),
    h24: windowFrom(candles, index, 1440),
    organicScore: null,
    topHoldersPct: null,
    devPct: null,
    bundlerPct: null,
    insiderWallets: null,
    mintAuthorityDisabled: true,
    freezeAuthorityDisabled: true,
    lpLockedPct: null,
    rugRisks: [],
    fetchedAt: bar.t,
  }
}

export type ReplayTrade = Trade & { pool: string }

function closeIf(
  pos: Position,
  price: number,
  at: number,
  meta: PoolMeta,
  settings: Settings,
): { pos: Position; trade: Trade | null } {
  const marked = mark(pos, { mint: pos.mint, priceUsd: price, liquidityUsd: meta.liquidityUsd, at })
  const decision = exit(marked, settings, at)
  if (!decision) return { pos: marked, trade: null }
  const sold = sell(marked, decision, settings, at)
  return { pos: sold.position, trade: sold.trade }
}

function walkPosition(
  pos: Position,
  candles: Candle[],
  barIndex: number,
  meta: PoolMeta,
  settings: Settings,
  pool: string,
): { trades: ReplayTrade[]; exitIndex: number } {
  const bar = candles[barIndex]
  if (!bar) {
    const last = candles[candles.length - 1]
    if (!last || !(pos.tokensRemaining > 0)) return { trades: [], exitIndex: candles.length }
    const marked = mark(pos, {
      mint: pos.mint,
      priceUsd: last.c,
      liquidityUsd: meta.liquidityUsd,
      at: last.t,
    })
    const sold = sell(
      marked,
      { sellFraction: 1, reason: 'time', detail: 'end of candle sample' },
      settings,
      last.t,
    )
    return {
      trades: sold.trade ? [{ ...sold.trade, pool }] : [],
      exitIndex: candles.length,
    }
  }

  const plan = STRATEGIES.find((strategy) => strategy.id === pos.strategy)!.exit
  const stopPct = Math.min(plan.stopPct, settings.hardStopPct)
  const stopPrice = pos.entryPrice * (1 - stopPct / 100)

  if (bar.o <= stopPrice) {
    const closed = closeIf(pos, bar.o, bar.t, meta, settings)
    if (closed.trade) return { trades: [{ ...closed.trade, pool }], exitIndex: barIndex }
  }

  const nextTp = plan.takeProfits[pos.takeProfitsHit]
  const tpPrice = nextTp ? pos.entryPrice * (1 + nextTp.atPct / 100) : null
  const stopInside = bar.l <= stopPrice
  const tpInside = tpPrice !== null && bar.h >= tpPrice

  if (stopInside) {
    const fillPx = bar.o < stopPrice ? bar.o : stopPrice
    const closed = closeIf(pos, fillPx, bar.t, meta, settings)
    if (closed.trade) return { trades: [{ ...closed.trade, pool }], exitIndex: barIndex }
    return walkPosition(closed.pos, candles, barIndex + 1, meta, settings, pool)
  }

  if (tpInside) {
    const clip = (held: Position): { pos: Position; trade: Trade | null } => {
      const next = STRATEGIES.find((strategy) => strategy.id === held.strategy)!.exit.takeProfits[
        held.takeProfitsHit
      ]
      if (!next) return { pos: held, trade: null }
      const target = held.entryPrice * (1 + next.atPct / 100)
      if (!(bar.h >= target)) return { pos: held, trade: null }
      return closeIf(held, target, bar.t, meta, settings)
    }
    const first = clip(pos)
    if (first.trade) return { trades: [{ ...first.trade, pool }], exitIndex: barIndex }
    if (!(first.pos.tokensRemaining > 0)) return { trades: [], exitIndex: barIndex }
    const second = clip(first.pos)
    if (second.trade) return { trades: [{ ...second.trade, pool }], exitIndex: barIndex }
    if (!(second.pos.tokensRemaining > 0)) return { trades: [], exitIndex: barIndex }
    const third = clip(second.pos)
    if (third.trade) return { trades: [{ ...third.trade, pool }], exitIndex: barIndex }
    if (!(third.pos.tokensRemaining > 0)) return { trades: [], exitIndex: barIndex }
    return walkPosition(third.pos, candles, barIndex + 1, meta, settings, pool)
  }

  const timed = closeIf(pos, bar.c, bar.t + 59_000, meta, settings)
  if (timed.trade) return { trades: [{ ...timed.trade, pool }], exitIndex: barIndex }
  return walkPosition(timed.pos, candles, barIndex + 1, meta, settings, pool)
}

export function replayPool(
  meta: PoolMeta,
  candles: Candle[],
  settings: Settings = SETTINGS,
  once = false,
): ReplayTrade[] {
  const walk = (
    index: number,
    busyUntil: Record<StrategyId, number>,
    trades: ReplayTrade[],
    bought: boolean,
  ): ReplayTrade[] => {
    if (index >= candles.length - 1) return trades
    if (once && bought) return trades
    const nowBar = candles[index]
    const next = candles[index + 1]
    if (!nowBar || !next) return walk(index + 1, busyUntil, trades, bought)
    const close = candidateAt(meta, candles, index)
    if (!close) return walk(index + 1, busyUntil, trades, bought)

    if (once) {
      const choice = signalsFor(close)
        .filter((signal) => signal.enter)
        .toSorted((left, right) => right.strength - left.strength)[0]
      if (!choice) return walk(index + 1, busyUntil, trades, false)
      const entryCandidate = { ...close, priceUsd: next.o, fetchedAt: next.t }
      const opened = buy({
        strategy: choice.strategy,
        candidate: entryCandidate,
        sizeUsd: Math.min(
          settings.bankPerStrategyUsd * (settings.maxPositionPct / 100),
          meta.liquidityUsd * 0.02,
          100,
        ),
        confidence: null,
        decisionId: null,
        settings,
        now: next.t,
        id: `${meta.pool}-${choice.strategy}-${next.t}`,
      })
      const done = walkPosition(opened.position, candles, index + 1, meta, settings, meta.pool)
      return [...trades, ...done.trades]
    }

    const opened = signalsFor(close).reduce(
      (acc, sig) => {
        if (!sig.enter || index <= acc.busy[sig.strategy]) return acc
        const entryCandidate = { ...close, priceUsd: next.o, fetchedAt: next.t }
        const boughtNow = buy({
          strategy: sig.strategy,
          candidate: entryCandidate,
          sizeUsd: Math.min(
            settings.bankPerStrategyUsd * (settings.maxPositionPct / 100),
            meta.liquidityUsd * 0.02,
            100,
          ),
          confidence: null,
          decisionId: null,
          settings,
          now: next.t,
          id: `${meta.pool}-${sig.strategy}-${next.t}`,
        })
        const done = walkPosition(boughtNow.position, candles, index + 1, meta, settings, meta.pool)
        return {
          busy: { ...acc.busy, [sig.strategy]: done.exitIndex },
          trades: [...acc.trades, ...done.trades],
        }
      },
      { busy: busyUntil, trades },
    )
    return walk(index + 1, opened.busy, opened.trades, false)
  }

  return walk(60, { scalp: -1, pullback: -1, runner: -1 }, [], false)
}

function parsePools(raw: unknown): PoolMeta[] {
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
    const liq = Number(attrs?.reserve_in_usd)
    const mcapRaw = attrs?.market_cap_usd ?? attrs?.fdv_usd
    const mcap = Number(mcapRaw)
    return [
      {
        pool,
        mint,
        symbol: name.split('/')[0]?.trim() || mint.slice(0, 6),
        name,
        liquidityUsd: Number.isFinite(liq) ? liq : 0,
        mcapUsd: Number.isFinite(mcap) ? mcap : 0,
        createdAt: str(attrs?.pool_created_at),
      },
    ]
  })
}

function summarize(strategy: StrategyId, trades: ReplayTrade[]) {
  const rows = trades.filter((stamp) => stamp.strategy === strategy)
  const wins = rows.filter((stamp) => stamp.pnlUsd > 0).length
  const net = rows.reduce((left, stamp) => left + stamp.pnlUsd, 0)
  const avg = rows.length
    ? rows.reduce((left, stamp) => left + stamp.pnlPct, 0) / rows.length
    : null
  const fees = rows.reduce((left, stamp) => left + stamp.feesUsd, 0)
  return {
    strategy,
    trades: rows.length,
    wins,
    winRatePct: rows.length ? (wins / rows.length) * 100 : null,
    netPnlUsd: net,
    avgPnlPct: avg,
    feesUsd: fees,
  }
}

function printTable(rows: ReturnType<typeof summarize>[]): string {
  const header = 'strategy   trades  wins  win%     netUsd    avgPnl%    feesUsd'
  const lines = rows.map((row) => {
    const win = row.winRatePct === null ? '   n/a' : row.winRatePct.toFixed(1).padStart(6)
    const avg = row.avgPnlPct === null ? '    n/a' : row.avgPnlPct.toFixed(2).padStart(8)
    return `${row.strategy.padEnd(10)} ${String(row.trades).padStart(6)} ${String(row.wins).padStart(5)} ${win} ${row.netPnlUsd.toFixed(2).padStart(9)} ${avg} ${row.feesUsd.toFixed(2).padStart(9)}`
  })
  return [header, ...lines].join('\n')
}

async function replayPools(
  pools: PoolMeta[],
  once: boolean,
  bought: Set<string> = new Set(),
): Promise<ReplayTrade[]> {
  const head = pools[0]
  if (!head) return []
  if (once && bought.has(head.mint)) return replayPools(pools.slice(1), once, bought)
  try {
    const raw = await fetchJson(
      `${GECKO}/networks/solana/pools/${head.pool}/ohlcv/minute?aggregate=1&limit=1000&currency=usd`,
      { timeoutMs: 12_000, minIntervalMs: GECKO_GAP_MS },
    )
    const candles = parseOhlcv(raw)
    const mine = candles.length < 80 ? [] : replayPool(head, candles, SETTINGS, once)
    if (once && mine.length > 0) bought.add(head.mint)
    return [...mine, ...(await replayPools(pools.slice(1), once, bought))]
  } catch (err) {
    console.log(`skip ${head.symbol}: ${err instanceof Error ? err.message : String(err)}`)
    return replayPools(pools.slice(1), once, bought)
  }
}

export async function runBacktest(): Promise<{ table: string; trades: ReplayTrade[] }> {
  console.log(
    "BIAS: today's trending pools are survivors. Coins that already died are not in this sample, so results are optimistic.",
  )
  console.log(
    'APPROXIMATED INPUTS: holderCount, holderChange, organicScore, bundlerPct, insiderWallets, authorities, top holders, LP lock, rug risks.',
  )
  console.log(
    'APPROXIMATED INPUTS: buy/sell volume split inferred from candle direction; mcap and liquidity held at the snapshot taken now.',
  )
  console.log(
    'RULES: no lookahead; entry on next candle open; if stop and target both inside one candle, stop fills first; gap through stop fills at the open.',
  )
  console.log(
    'NOTE: live minScore is not applied; candles cannot support that gate. Strategy entry rules are unchanged.',
  )
  console.log('RULE: a coin is bought once, by one strategy, and never again.')

  const poolsRaw = await fetchJson(`${GECKO}/networks/solana/trending_pools?page=1`, {
    timeoutMs: 12_000,
    minIntervalMs: GECKO_GAP_MS,
  })
  const pools = parsePools(poolsRaw)
    .filter((pool) => pool.liquidityUsd >= 20_000)
    .slice(0, 6)

  const repeated = await replayPools(pools, false)
  const once = await replayPools(pools, true)
  const repeatRows = (['scalp', 'pullback', 'runner'] as StrategyId[]).map((id) =>
    summarize(id, repeated),
  )
  const onceRows = (['scalp', 'pullback', 'runner'] as StrategyId[]).map((id) =>
    summarize(id, once),
  )
  const table = [
    'REPEAT ENTRIES ALLOWED',
    printTable(repeatRows),
    'BUY ONCE, ONE STRATEGY',
    printTable(onceRows),
  ].join('\n')
  console.log(table)

  const outDir = path.resolve('data')
  await mkdir(outDir, { recursive: true })
  const payload = {
    generatedAt: Date.now(),
    bias: "today's trending pools are survivors; results are optimistic",
    approximated: [
      'holderCount',
      'holderChange',
      'organicScore',
      'bundlerPct',
      'insiderWallets',
      'authorities',
      'topHoldersPct',
      'lpLockedPct',
      'rugRisks',
      'buy/sell volume split',
      'historical mcap',
      'historical liquidity',
    ],
    pools: pools.map((pool) => pool.pool),
    summary: onceRows,
    repeatSummary: repeatRows,
    trades: once,
    repeatTrades: repeated,
  }
  await writeFile(path.join(outDir, 'backtest.json'), JSON.stringify(payload, null, 2))
  return { table, trades: once }
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (import.meta.url === entry) {
  runBacktest().catch((error: unknown) => {
    console.error(error)
    process.exitCode = 1
  })
}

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
import { DEFAULT_SETTINGS, type Candidate, type Settings, type StrategyId, type Trade, type Window } from '../../shared/types.ts'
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
  const candles: Candle[] = []
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 6) continue
    const t = num(row[0])
    const o = num(row[1])
    const h = num(row[2])
    const l = num(row[3])
    const c = num(row[4])
    const v = num(row[5])
    if (t === null || o === null || h === null || l === null || c === null || v === null) continue
    if (!(o > 0) || !(c > 0)) continue
    candles.push({ t: t * (t < 1e12 ? 1000 : 1), o, h, l, c, v })
  }
  candles.sort((a, b) => a.t - b.t)
  return candles
}

function windowFrom(candles: Candle[], i: number, bars: number): Window {
  const start = Math.max(0, i - bars + 1)
  const first = candles[start]
  const last = candles[i]
  if (!first || !last) {
    return { priceChangePct: null, buyVolumeUsd: 0, sellVolumeUsd: 0, buys: 0, sells: 0, traders: 0, holderChangePct: null }
  }
  const priceChangePct = first.o > 0 ? ((last.c - first.o) / first.o) * 100 : null
  let vol = 0
  let buys = 0
  let sells = 0
  for (let k = start; k <= i; k++) {
    const bar = candles[k]
    if (!bar) continue
    vol += bar.v
    if (bar.c >= bar.o) buys += 1
    else sells += 1
  }
  const up = last.c >= first.o
  return {
    priceChangePct,
    buyVolumeUsd: up ? vol * 0.6 : vol * 0.4,
    sellVolumeUsd: up ? vol * 0.4 : vol * 0.6,
    buys,
    sells,
    traders: buys + sells,
    holderChangePct: null,
  }
}

export function candidateAt(meta: PoolMeta, candles: Candle[], i: number): Candidate | null {
  const bar = candles[i]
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
    m5: windowFrom(candles, i, 5),
    h1: windowFrom(candles, i, 60),
    h6: windowFrom(candles, i, 360),
    h24: windowFrom(candles, i, 1440),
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

export function replayPool(meta: PoolMeta, candles: Candle[], settings: Settings = SETTINGS): ReplayTrade[] {
  const trades: ReplayTrade[] = []
  const busyUntil: Record<StrategyId, number> = { scalp: -1, pullback: -1, runner: -1 }

  for (let i = 60; i < candles.length - 1; i++) {
    const nowBar = candles[i]
    const next = candles[i + 1]
    if (!nowBar || !next) continue
    const c = candidateAt(meta, candles, i)
    if (!c) continue
    const signals = signalsFor(c)

    for (const sig of signals) {
      if (!sig.enter) continue
      if (i <= busyUntil[sig.strategy]) continue

      const entryCandidate = { ...c, priceUsd: next.o, fetchedAt: next.t }
      const opened = buy({
        strategy: sig.strategy,
        candidate: entryCandidate,
        sizeUsd: Math.min(settings.bankPerStrategyUsd * (settings.maxPositionPct / 100), meta.liquidityUsd * 0.02, 100),
        confidence: null,
        decisionId: null,
        settings,
        now: next.t,
        id: `${meta.pool}-${sig.strategy}-${next.t}`,
      })
      let pos = opened.position
      busyUntil[sig.strategy] = i + 1

      for (let j = i + 1; j < candles.length; j++) {
        const bar = candles[j]
        if (!bar) continue
        const plan = STRATEGIES.find((s) => s.id === pos.strategy)!.exit
        const stopPct = Math.min(plan.stopPct, settings.hardStopPct)
        const stopPrice = pos.entryPrice * (1 - stopPct / 100)

        // Gap through the stop at the open.
        if (bar.o <= stopPrice) {
          pos = mark(pos, { mint: pos.mint, priceUsd: bar.o, liquidityUsd: meta.liquidityUsd, at: bar.t })
          const d = exit(pos, settings, bar.t)
          if (d) {
            const sold = sell(pos, d, settings, bar.t)
            if (sold.trade) trades.push({ ...sold.trade, pool: meta.pool })
            busyUntil[sig.strategy] = j
            break
          }
        }

        const nextTp = plan.takeProfits[pos.takeProfitsHit]
        const tpPrice = nextTp ? pos.entryPrice * (1 + nextTp.atPct / 100) : null
        const stopInside = bar.l <= stopPrice
        const tpInside = tpPrice !== null && bar.h >= tpPrice

        if (stopInside) {
          // Stop first when both are inside the candle. Fill at the stop unless the open already gapped.
          const fillPx = bar.o < stopPrice ? bar.o : stopPrice
          pos = mark(pos, { mint: pos.mint, priceUsd: fillPx, liquidityUsd: meta.liquidityUsd, at: bar.t })
          const d = exit(pos, settings, bar.t)
          if (d) {
            const sold = sell(pos, d, settings, bar.t)
            pos = sold.position
            if (sold.trade) {
              trades.push({ ...sold.trade, pool: meta.pool })
              busyUntil[sig.strategy] = j
              break
            }
          }
        } else if (tpInside && tpPrice !== null) {
          pos = mark(pos, { mint: pos.mint, priceUsd: tpPrice, liquidityUsd: meta.liquidityUsd, at: bar.t })
          let d = exit(pos, settings, bar.t)
          while (d && d.reason === 'take-profit') {
            const sold = sell(pos, d, settings, bar.t)
            pos = sold.position
            if (sold.trade) {
              trades.push({ ...sold.trade, pool: meta.pool })
              busyUntil[sig.strategy] = j
              d = null
              break
            }
            pos = mark(pos, { mint: pos.mint, priceUsd: bar.h, liquidityUsd: meta.liquidityUsd, at: bar.t })
            d = exit(pos, settings, bar.t)
          }
          if (pos.tokensRemaining <= 0) break
        }

        pos = mark(pos, { mint: pos.mint, priceUsd: bar.c, liquidityUsd: meta.liquidityUsd, at: bar.t + 59_000 })
        const d = exit(pos, settings, bar.t + 59_000)
        if (d) {
          const sold = sell(pos, d, settings, bar.t + 59_000)
          pos = sold.position
          if (sold.trade) {
            trades.push({ ...sold.trade, pool: meta.pool })
            busyUntil[sig.strategy] = j
            break
          }
        }
      }

      if (pos.tokensRemaining > 0) {
        const last = candles[candles.length - 1]
        if (last) {
          pos = mark(pos, { mint: pos.mint, priceUsd: last.c, liquidityUsd: meta.liquidityUsd, at: last.t })
          const sold = sell(pos, { sellFraction: 1, reason: 'time', detail: 'end of candle sample' }, settings, last.t)
          if (sold.trade) trades.push({ ...sold.trade, pool: meta.pool })
          busyUntil[sig.strategy] = candles.length
        }
      }
    }
  }

  return trades
}

function parsePools(raw: unknown): PoolMeta[] {
  const root = asRecord(raw)
  const data = root?.data
  if (!Array.isArray(data)) return []
  const out: PoolMeta[] = []
  for (const row of data) {
    const rec = asRecord(row)
    const attrs = asRecord(rec?.attributes)
    const rel = asRecord(rec?.relationships)
    const base = asRecord(asRecord(rel?.base_token)?.data)
    const pool = str(attrs?.address)
    const baseId = str(base?.id)
    const mint = baseId?.startsWith('solana_') ? baseId.slice('solana_'.length) : baseId
    const name = str(attrs?.name) ?? mint ?? 'unknown'
    if (!pool || !mint) continue
    const liq = Number(attrs?.reserve_in_usd)
    const mcapRaw = attrs?.market_cap_usd ?? attrs?.fdv_usd
    const mcap = Number(mcapRaw)
    out.push({
      pool,
      mint,
      symbol: name.split('/')[0]?.trim() || mint.slice(0, 6),
      name,
      liquidityUsd: Number.isFinite(liq) ? liq : 0,
      mcapUsd: Number.isFinite(mcap) ? mcap : 0,
      createdAt: str(attrs?.pool_created_at),
    })
  }
  return out
}

function summarize(strategy: StrategyId, trades: ReplayTrade[]) {
  const rows = trades.filter((t) => t.strategy === strategy)
  const wins = rows.filter((t) => t.pnlUsd > 0).length
  const net = rows.reduce((a, t) => a + t.pnlUsd, 0)
  const avg = rows.length ? rows.reduce((a, t) => a + t.pnlPct, 0) / rows.length : null
  const fees = rows.reduce((a, t) => a + t.feesUsd, 0)
  return { strategy, trades: rows.length, wins, winRatePct: rows.length ? (wins / rows.length) * 100 : null, netPnlUsd: net, avgPnlPct: avg, feesUsd: fees }
}

function printTable(rows: ReturnType<typeof summarize>[]): string {
  const header = 'strategy   trades  wins  win%     netUsd    avgPnl%    feesUsd'
  const lines = [header]
  for (const r of rows) {
    const win = r.winRatePct === null ? '   n/a' : r.winRatePct.toFixed(1).padStart(6)
    const avg = r.avgPnlPct === null ? '    n/a' : r.avgPnlPct.toFixed(2).padStart(8)
    lines.push(
      `${r.strategy.padEnd(10)} ${String(r.trades).padStart(6)} ${String(r.wins).padStart(5)} ${win} ${r.netPnlUsd.toFixed(2).padStart(9)} ${avg} ${r.feesUsd.toFixed(2).padStart(9)}`,
    )
  }
  return lines.join('\n')
}

export async function runBacktest(): Promise<{ table: string; trades: ReplayTrade[] }> {
  console.log('BIAS: today\'s trending pools are survivors. Coins that already died are not in this sample, so results are optimistic.')
  console.log('APPROXIMATED INPUTS: holderCount, holderChange, organicScore, bundlerPct, insiderWallets, authorities, top holders, LP lock, rug risks.')
  console.log('APPROXIMATED INPUTS: buy/sell volume split inferred from candle direction; mcap and liquidity held at the snapshot taken now.')
  console.log('RULES: no lookahead; entry on next candle open; if stop and target both inside one candle, stop fills first; gap through stop fills at the open.')
  console.log('NOTE: live minScore is not applied; candles cannot support that gate. Strategy entry rules are unchanged.')

  const poolsRaw = await fetchJson(`${GECKO}/networks/solana/trending_pools?page=1`, {
    timeoutMs: 12_000,
    minIntervalMs: GECKO_GAP_MS,
  })
  const pools = parsePools(poolsRaw)
    .filter((p) => p.liquidityUsd >= 20_000)
    .slice(0, 6)

  const all: ReplayTrade[] = []
  for (const pool of pools) {
    try {
      const raw = await fetchJson(
        `${GECKO}/networks/solana/pools/${pool.pool}/ohlcv/minute?aggregate=1&limit=1000&currency=usd`,
        { timeoutMs: 12_000, minIntervalMs: GECKO_GAP_MS },
      )
      const candles = parseOhlcv(raw)
      if (candles.length < 80) continue
      all.push(...replayPool(pool, candles, SETTINGS))
    } catch (err) {
      console.log(`skip ${pool.symbol}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const rows = (['scalp', 'pullback', 'runner'] as StrategyId[]).map((id) => summarize(id, all))
  const table = printTable(rows)
  console.log(table)

  const outDir = path.resolve('data')
  await mkdir(outDir, { recursive: true })
  const payload = {
    generatedAt: Date.now(),
    bias: 'today\'s trending pools are survivors; results are optimistic',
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
    pools: pools.map((p) => p.pool),
    summary: rows,
    trades: all,
  }
  await writeFile(path.join(outDir, 'backtest.json'), JSON.stringify(payload, null, 2))
  return { table, trades: all }
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (import.meta.url === entry) {
  runBacktest().catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
}

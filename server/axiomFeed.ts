import type { Bar, Candidate, TerminalTab } from '../shared/types.ts'
import { parseOhlcv } from './engine/backtest.ts'
import { isExcludedToken } from './engine/exclusions.ts'
import { mapJupiterList, mapPriceResponse } from './engine/map.ts'
import { asRecord, fetchJson, num, str } from './engine/http.ts'
import { isWatchingPrices } from './engine/universe.ts'

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
export const isAddress = (text: string) => ADDRESS.test(text)
const chunks = <Item>(xs: Item[], size: number) =>
  Array.from({ length: Math.ceil(xs.length / size) }, (_, index) =>
    xs.slice(index * size, index * size + size),
  )

/** Current metrics for specific tokens. */
export async function fetchCoins(mints: string[], signal?: AbortSignal): Promise<Candidate[]> {
  const lists = await Promise.all(
    chunks(mints.filter(isAddress), 90).map((batch) =>
      fetchJson(
        `https://lite-api.jup.ag/tokens/v2/search?query=${batch.join(',')}`,
        signal ? { signal } : {},
      ),
    ),
  )
  const wanted = new Set(mints)
  return mapJupiterList(lists.flat(), Date.now()).filter((coin) => wanted.has(coin.mint))
}

/** Axiom links to coins by pool address; this finds the token behind each pool. */
export async function poolsToMints(
  pools: string[],
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const pages = await Promise.all(
    chunks(pools.filter(isAddress), 30).map((batch) =>
      fetchJson(
        `https://api.dexscreener.com/latest/dex/pairs/solana/${batch.join(',')}`,
        signal ? { signal } : {},
      ).catch(() => null),
    ),
  )
  for (const page of pages) {
    const pairs = asRecord(page)?.['pairs']
    for (const raw of Array.isArray(pairs) ? pairs : []) {
      const pair = asRecord(raw)
      const pool = str(pair?.['pairAddress'])
      const mint = str(asRecord(pair?.['baseToken'])?.['address'])
      if (pool && mint) out.set(mint, pool)
    }
  }
  return out
}

/** Coins currently listed on Axiom, with metrics. Rows that cannot be matched are left out, not guessed. */
export async function coinsFromPools(pools: string[], signal?: AbortSignal): Promise<Candidate[]> {
  const poolOf = await poolsToMints(pools, signal)
  if (!poolOf.size) return []
  return (await fetchCoins([...poolOf.keys()], signal)).map((coin) => ({
    ...coin,
    pairAddress: poolOf.get(coin.mint) ?? coin.pairAddress,
  }))
}

const LIST_AGE_MS = 60_000
/** Prices in the list refresh less often while open trades need the same source. */
const SHARED_PRICE_AGE_MS = 24_000
const LISTS: Record<TerminalTab, string> = {
  Rising: 'toptrending/5m?limit=60',
  Busiest: 'toptraded/1h?limit=60',
  New: 'recent',
}
const lists = new Map<TerminalTab, { at: number; coins: Candidate[] }>()
const prices = { at: 0 }

/** The coins in a tab. Asked once a minute, because scans need the same source. */
async function listFor(tab: TerminalTab): Promise<Candidate[]> {
  const known = lists.get(tab)
  if (known && Date.now() - known.at < LIST_AGE_MS) return known.coins
  const raw = await fetchJson(`https://lite-api.jup.ag/tokens/v2/${LISTS[tab]}`, {
    minIntervalMs: 1_000,
  })
  const coins = mapJupiterList(raw, Date.now())
    .filter((coin) => !isExcludedToken(coin))
    .slice(0, 40)
  lists.set(tab, { at: Date.now(), coins })
  return coins
}

/** A tab's coins at live prices, or null when it is too soon to ask again. */
export async function coinsInTab(tab: TerminalTab): Promise<Candidate[] | null> {
  const isNew = !lists.has(tab)
  if (!isNew && isWatchingPrices() && Date.now() - prices.at < SHARED_PRICE_AGE_MS) return null
  const coins = await listFor(tab)
  if (!coins.length) return []
  prices.at = Date.now()
  const raw = await fetchJson(
    `https://lite-api.jup.ag/price/v3?ids=${coins.map((coin) => coin.mint).join(',')}`,
    { timeoutMs: 3_000, minIntervalMs: 1_000 },
  )
  const priceOf = new Map(
    mapPriceResponse(raw, Date.now()).map((tick) => [tick.mint, tick.priceUsd]),
  )
  return coins.map((coin) => ({ ...coin, priceUsd: priceOf.get(coin.mint) ?? coin.priceUsd }))
}

const depthOf = (pair: unknown) => num(asRecord(asRecord(pair)?.['liquidity'])?.['usd']) ?? 0

/** Two hours of one-minute candles from the coin's deepest pool. Empty when there are none. */
export async function minuteBars(mint: string): Promise<Bar[]> {
  try {
    const raw = await fetchJson(`https://api.dexscreener.com/tokens/v1/solana/${mint}`, {
      timeoutMs: 4_000,
    })
    const pairs: unknown[] = Array.isArray(raw) ? raw : []
    const deepest = pairs.toSorted((left, right) => depthOf(right) - depthOf(left))[0]
    const pool = str(asRecord(deepest)?.['pairAddress'])
    if (!pool) return []
    const history = await fetchJson(
      `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool}/ohlcv/minute?aggregate=1&limit=120&currency=usd`,
      { timeoutMs: 6_000, minIntervalMs: 2_000 },
    )
    return parseOhlcv(history).map((candle) => ({
      time: candle.t,
      open: candle.o,
      high: candle.h,
      low: candle.l,
      close: candle.c,
    }))
  } catch {
    return []
  }
}

import type { Candidate } from '../shared/types.ts'
import { isExcludedToken } from './engine/exclusions.ts'
import { mapJupiterList } from './engine/map.ts'
import { asRecord, fetchJson, num, str } from './engine/http.ts'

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
const trendingList = { at: 0, coins: [] as Candidate[] }

/** Which coins are trending. Asked once a minute, because scans need the same source. */
async function trendingNow(): Promise<Candidate[]> {
  if (Date.now() - trendingList.at < LIST_AGE_MS) return trendingList.coins
  const list = await fetchJson('https://lite-api.jup.ag/tokens/v2/toptrending/5m?limit=60', {
    minIntervalMs: 1_000,
    retry429: false,
  })
  const coins = mapJupiterList(list, Date.now()).filter((coin) => !isExcludedToken(coin))
  Object.assign(trendingList, { at: Date.now(), coins: coins.slice(0, 30) })
  return trendingList.coins
}

/** Trending coins with prices and trades as of now. */
export async function trendingCoins(): Promise<Candidate[]> {
  const coins = await trendingNow()
  const pairs = await fetchJson(
    `https://api.dexscreener.com/tokens/v1/solana/${coins.map((coin) => coin.mint).join(',')}`,
    { timeoutMs: 3_000, retry429: false },
  )
  return coins.map((coin) => withLatest(coin, Array.isArray(pairs) ? pairs.map(asRecord) : []))
}

function withLatest(coin: Candidate, pairs: (Record<string, unknown> | null)[]): Candidate {
  const depth = (pair: Record<string, unknown> | null) =>
    num(asRecord(pair?.['liquidity'])?.['usd']) ?? 0
  const deepest = pairs
    .filter((pair) => str(asRecord(pair?.['baseToken'])?.['address']) === coin.mint)
    .toSorted((left, right) => depth(right) - depth(left))[0]
  const priceUsd = Number(str(deepest?.['priceUsd']) ?? Number.NaN)
  if (!deepest || !(priceUsd > 0)) return coin
  const change = asRecord(deepest['priceChange'])
  const trades = asRecord(asRecord(deepest['txns'])?.['m5'])
  return {
    ...coin,
    priceUsd,
    m5: {
      ...coin.m5,
      priceChangePct: num(change?.['m5']) ?? coin.m5.priceChangePct,
      buys: num(trades?.['buys']) ?? coin.m5.buys,
      sells: num(trades?.['sells']) ?? coin.m5.sells,
    },
    h1: { ...coin.h1, priceChangePct: num(change?.['h1']) ?? coin.h1.priceChangePct },
  }
}

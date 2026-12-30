import type { Candidate } from '../shared/types.ts'
import { mapJupiterList } from './engine/map.ts'
import { asRecord, fetchJson, str } from './engine/http.ts'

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

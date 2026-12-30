import type { Candidate } from '../shared/types.ts'
import { mapJupiterList } from './engine/map.ts'
import { asRecord, fetchJson, str } from './engine/http.ts'

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
export const isAddress = (s: string) => ADDRESS.test(s)
const chunks = <T>(xs: T[], n: number) =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n))

/** Current metrics for specific tokens. */
export async function fetchCoins(mints: string[], signal?: AbortSignal): Promise<Candidate[]> {
  const lists = await Promise.all(
    chunks(mints.filter(isAddress), 90).map((c) =>
      fetchJson(
        `https://lite-api.jup.ag/tokens/v2/search?query=${c.join(',')}`,
        signal ? { signal } : {},
      ),
    ),
  )
  const wanted = new Set(mints)
  return mapJupiterList(lists.flat(), Date.now()).filter((c) => wanted.has(c.mint))
}

/** Axiom links to coins by pool address; this finds the token behind each pool. */
export async function poolsToMints(
  pools: string[],
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const pages = await Promise.all(
    chunks(pools.filter(isAddress), 30).map((c) =>
      fetchJson(
        `https://api.dexscreener.com/latest/dex/pairs/solana/${c.join(',')}`,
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
  return (await fetchCoins([...poolOf.keys()], signal)).map((c) => ({
    ...c,
    pairAddress: poolOf.get(c.mint) ?? c.pairAddress,
  }))
}

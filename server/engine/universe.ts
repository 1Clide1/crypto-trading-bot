import type { Candidate, PriceTick } from '../../shared/types.ts'
import { fetchJson } from './http.ts'
import { applyRugcheck, mapDexScreenerTicks, mapJupiterList, mapPriceResponse } from './map.ts'

const JUPITER = 'https://lite-api.jup.ag'
const DEXSCREENER = 'https://api.dexscreener.com'
/** Free tier: 5-request burst, then ~12 s lockout. 2 s spacing held for 20 s in measurement. */
export const JUPITER_INTERVAL_MS = 1_000
const DEXSCREENER_INTERVAL_MS = 200
const LISTS = ['toptrending/5m', 'toptrending/1h', 'toptraded/5m', 'toptraded/1h'] as const
const LIST_LIMIT = 100

export async function fetchUniverse(signal?: AbortSignal): Promise<Candidate[]> {
  const now = Date.now()
  const byMint = new Map<string, Candidate>()

  const load = async (index: number): Promise<void> => {
    const list = LISTS[index]
    if (!list || signal?.aborted) return
    const url = `${JUPITER}/tokens/v2/${list}?limit=${LIST_LIMIT}`
    try {
      const raw = await fetchJson(url, {
        signal,
        minIntervalMs: JUPITER_INTERVAL_MS,
        timeoutMs: 10_000,
      })
      for (const candidate of mapJupiterList(raw, now)) {
        if (!byMint.has(candidate.mint)) byMint.set(candidate.mint, candidate)
      }
    } catch {
      // One list failing must not wipe the rest of the universe.
    }
    await load(index + 1)
  }

  await load(0)
  return [...byMint.values()]
}

export async function enrich(candidate: Candidate, signal?: AbortSignal): Promise<Candidate> {
  const url = `https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(candidate.mint)}/report`
  try {
    const raw = await fetchJson(url, { signal, timeoutMs: 10_000, minIntervalMs: 250 })
    return applyRugcheck(candidate, raw)
  } catch {
    return { ...candidate, bundlerPct: null }
  }
}

async function fetchDexScreener(
  batches: string[][],
  signal: AbortSignal | undefined,
  now: number,
): Promise<PriceTick[]> {
  const head = batches[0]
  if (!head) return []
  const url = `${DEXSCREENER}/tokens/v1/solana/${head.map(encodeURIComponent).join(',')}`
  const ticks = await fetchJson(url, {
    signal,
    minIntervalMs: DEXSCREENER_INTERVAL_MS,
    timeoutMs: 4_000,
    retry429: false,
  })
    .then((raw) => mapDexScreenerTicks(raw, head, now))
    .catch(() => [] as PriceTick[])
  return [...ticks, ...(await fetchDexScreener(batches.slice(1), signal, now))]
}

async function fetchJupiterFallback(
  mints: string[],
  signal: AbortSignal | undefined,
  now: number,
): Promise<PriceTick[]> {
  if (mints.length === 0) return []
  const url = `${JUPITER}/price/v3?ids=${mints.map(encodeURIComponent).join(',')}`
  return fetchJson(url, {
    signal,
    minIntervalMs: 0,
    timeoutMs: 2_000,
    retry429: false,
    priority: 'high',
  })
    .then((raw) => mapPriceResponse(raw, now))
    .catch(() => [] as PriceTick[])
}

export async function fetchPrices(mints: string[], signal?: AbortSignal): Promise<PriceTick[]> {
  const unique = [...new Set(mints.filter(Boolean))]
  const now = Date.now()
  const batches = Array.from({ length: Math.ceil(unique.length / 30) }, (_, index) =>
    unique.slice(index * 30, index * 30 + 30),
  )
  const ticks = await fetchDexScreener(batches, signal, now)
  const found = new Set(ticks.map((tick) => tick.mint))
  const missing = unique.filter((mint) => !found.has(mint))
  const fallback = await fetchJupiterFallback(missing.slice(0, 50), signal, now)
  return [...ticks, ...fallback]
}

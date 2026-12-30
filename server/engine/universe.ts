import type { Candidate, PriceTick } from '../../shared/types.ts'
import { fetchJson } from './http.ts'
import { applyRugcheck, mapJupiterList, mapPriceResponse } from './map.ts'

const JUP = 'https://lite-api.jup.ag'
const JUP_INTERVAL_MS = 2_100
const KINDS = ['toptrending', 'toptraded', 'toporganicscore'] as const
const INTERVALS = ['5m', '1h', '6h', '24h'] as const
const LIST_LIMIT = 50

export async function fetchUniverse(signal?: AbortSignal): Promise<Candidate[]> {
  const now = Date.now()
  const byMint = new Map<string, Candidate>()

  for (const kind of KINDS) {
    for (const interval of INTERVALS) {
      if (signal?.aborted) break
      const url = `${JUP}/tokens/v2/${kind}/${interval}?limit=${LIST_LIMIT}`
      try {
        const raw = await fetchJson(url, { signal, minIntervalMs: JUP_INTERVAL_MS, timeoutMs: 10_000 })
        for (const c of mapJupiterList(raw, now)) {
          if (!byMint.has(c.mint)) byMint.set(c.mint, c)
        }
      } catch {
        // One list failing must not wipe the rest of the universe.
      }
    }
  }

  return [...byMint.values()]
}

export async function enrich(c: Candidate, signal?: AbortSignal): Promise<Candidate> {
  const url = `https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(c.mint)}/report`
  try {
    const raw = await fetchJson(url, { signal, timeoutMs: 10_000, minIntervalMs: 250 })
    return applyRugcheck(c, raw)
  } catch {
    return { ...c, bundlerPct: null }
  }
}

export async function fetchPrices(mints: string[], signal?: AbortSignal): Promise<PriceTick[]> {
  const unique = [...new Set(mints.filter(Boolean))]
  const ticks: PriceTick[] = []
  const now = Date.now()
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50)
    const url = `${JUP}/price/v3?ids=${batch.map(encodeURIComponent).join(',')}`
    try {
      const raw = await fetchJson(url, { signal, minIntervalMs: JUP_INTERVAL_MS, timeoutMs: 8_000 })
      ticks.push(...mapPriceResponse(raw, now))
    } catch {
      // Missing prices become stale exits later; do not invent a tick.
    }
  }
  return ticks
}

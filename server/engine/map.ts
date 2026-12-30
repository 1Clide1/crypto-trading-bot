import type { Candidate, PriceTick, Window } from '../../shared/types.ts'
import { asRecord, bool, num, str } from './http.ts'
import { isExcludedToken } from './exclusions.ts'

/**
 * Jupiter stats.priceChange and stats.holderChange are already percentages
 * (1.29 means +1.29%), verified against live rows: a new pump printed
 * stats24h.priceChange ≈ 8786 and holderChange ≈ 1692, which cannot be fractions.
 *
 * Window volume/count fields are typed as number, not number | null. Missing
 * ones are stored as 0 because the contract leaves no null. That 0 is "not
 * reported", not a measured zero. priceChangePct and holderChangePct stay null.
 */

export function emptyWindow(): Window {
  return { priceChangePct: null, buyVolumeUsd: 0, sellVolumeUsd: 0, buys: 0, sells: 0, traders: 0, holderChangePct: null }
}

export function mapWindow(raw: unknown): Window {
  const s = asRecord(raw)
  if (!s) return emptyWindow()
  return {
    priceChangePct: num(s.priceChange),
    buyVolumeUsd: num(s.buyVolume) ?? 0,
    sellVolumeUsd: num(s.sellVolume) ?? 0,
    buys: num(s.numBuys) ?? 0,
    sells: num(s.numSells) ?? 0,
    traders: num(s.numTraders) ?? 0,
    holderChangePct: num(s.holderChange),
  }
}

function ageMinutes(createdAt: unknown, now: number): number | null {
  const iso = str(createdAt)
  if (!iso) return null
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  return Math.max(0, (now - t) / 60_000)
}

export function mapJupiterToken(raw: unknown, now: number): Candidate | null {
  const t = asRecord(raw)
  if (!t) return null
  const mint = str(t.id)
  const symbol = str(t.symbol)
  const name = str(t.name)
  if (!mint || !symbol || !name) return null

  const tags = Array.isArray(t.tags) ? t.tags.filter((x): x is string => typeof x === 'string') : []
  if (isExcludedToken({ mint, symbol, name, tags })) return null

  const priceUsd = num(t.usdPrice)
  const mcapUsd = num(t.mcap)
  const liquidityUsd = num(t.liquidity)
  if (priceUsd === null || mcapUsd === null || liquidityUsd === null) return null
  if (!(priceUsd > 0) || !(mcapUsd > 0) || !(liquidityUsd >= 0)) return null

  const audit = asRecord(t.audit)
  const firstPool = asRecord(t.firstPool)
  const pairAddress = str(t.graduatedPool) ?? str(firstPool?.id)

  return {
    mint,
    symbol,
    name,
    icon: str(t.icon),
    pairAddress,
    priceUsd,
    mcapUsd,
    liquidityUsd,
    holderCount: num(t.holderCount),
    ageMinutes: ageMinutes(firstPool?.createdAt ?? t.createdAt, now),
    m5: mapWindow(t.stats5m),
    h1: mapWindow(t.stats1h),
    h6: mapWindow(t.stats6h),
    h24: mapWindow(t.stats24h),
    organicScore: num(t.organicScore),
    topHoldersPct: num(audit?.topHoldersPercentage),
    devPct: num(audit?.devBalancePercentage),
    bundlerPct: null,
    insiderWallets: null,
    mintAuthorityDisabled: bool(audit?.mintAuthorityDisabled),
    freezeAuthorityDisabled: bool(audit?.freezeAuthorityDisabled),
    lpLockedPct: null,
    rugRisks: [],
    fetchedAt: now,
  }
}

export function mapJupiterList(raw: unknown, now: number): Candidate[] {
  if (!Array.isArray(raw)) return []
  const out: Candidate[] = []
  for (const row of raw) {
    const c = mapJupiterToken(row, now)
    if (c) out.push(c)
  }
  return out
}

export function applyRugcheck(c: Candidate, raw: unknown): Candidate {
  const r = asRecord(raw)
  if (!r) return { ...c, bundlerPct: null }

  const risks: string[] = []
  if (Array.isArray(r.risks)) {
    for (const item of r.risks) {
      const rec = asRecord(item)
      const name = str(rec?.name)
      if (name) risks.push(name)
    }
  }

  let pairAddress = c.pairAddress
  let lpLockedPct: number | null = null
  if (Array.isArray(r.markets) && r.markets.length > 0) {
    let bestLiq = -1
    let bestLocked: number | null = null
    let bestPair: string | null = null
    for (const m of r.markets) {
      const market = asRecord(m)
      if (!market) continue
      const lp = asRecord(market.lp)
      const liq = (num(lp?.lpLockedUSD) ?? 0) + (num(lp?.quoteUSD) ?? 0) + (num(lp?.baseUSD) ?? 0)
      const locked = num(lp?.lpLockedPct)
      const pubkey = str(market.pubkey)
      if (liq > bestLiq) {
        bestLiq = liq
        bestLocked = locked
        bestPair = pubkey
      }
    }
    lpLockedPct = bestLocked
    if (!pairAddress && bestPair) pairAddress = bestPair
  }

  const token = asRecord(r.token)
  let mintAuthorityDisabled = c.mintAuthorityDisabled
  let freezeAuthorityDisabled = c.freezeAuthorityDisabled
  if (mintAuthorityDisabled === null && token) {
    mintAuthorityDisabled = token.mintAuthority == null ? true : false
  }
  if (freezeAuthorityDisabled === null && token) {
    freezeAuthorityDisabled = token.freezeAuthority == null ? true : false
  }

  return {
    ...c,
    pairAddress,
    insiderWallets: num(r.graphInsidersDetected),
    lpLockedPct,
    rugRisks: risks,
    mintAuthorityDisabled,
    freezeAuthorityDisabled,
    bundlerPct: null,
  }
}

export function mapPriceResponse(raw: unknown, now: number): PriceTick[] {
  const obj = asRecord(raw)
  if (!obj) return []
  const ticks: PriceTick[] = []
  for (const [mint, row] of Object.entries(obj)) {
    const rec = asRecord(row)
    const priceUsd = num(rec?.usdPrice)
    if (priceUsd === null || !(priceUsd > 0)) continue
    ticks.push({
      mint,
      priceUsd,
      liquidityUsd: num(rec?.liquidity),
      at: now,
    })
  }
  return ticks
}

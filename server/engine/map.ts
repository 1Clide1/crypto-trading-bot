import type { Candidate, PriceTick, Window } from '../../shared/types.ts'
import { idForLabel } from '../../shared/launchpads.ts'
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

export function mapWindow(raw: unknown): Window {
  const stats = asRecord(raw)
  if (!stats) return emptyWindow()
  return {
    priceChangePct: num(stats.priceChange),
    buyVolumeUsd: num(stats.buyVolume) ?? 0,
    sellVolumeUsd: num(stats.sellVolume) ?? 0,
    buys: num(stats.numBuys) ?? 0,
    sells: num(stats.numSells) ?? 0,
    traders: num(stats.numTraders) ?? 0,
    holderChangePct: num(stats.holderChange),
  }
}

function ageMinutes(createdAt: unknown, now: number): number | null {
  const iso = str(createdAt)
  if (!iso) return null
  const created = Date.parse(iso)
  if (!Number.isFinite(created)) return null
  return Math.max(0, (now - created) / 60_000)
}

export function mapJupiterToken(raw: unknown, now: number): Candidate | null {
  const token = asRecord(raw)
  if (!token) return null
  const mint = str(token.id)
  const symbol = str(token.symbol)
  const name = str(token.name)
  if (!mint || !symbol || !name) return null

  const tags = Array.isArray(token.tags)
    ? token.tags.filter((tag): tag is string => typeof tag === 'string')
    : []
  if (isExcludedToken({ mint, symbol, name, tags })) return null

  const priceUsd = num(token.usdPrice)
  const mcapUsd = num(token.mcap)
  const liquidityUsd = num(token.liquidity)
  if (priceUsd === null || mcapUsd === null || liquidityUsd === null) return null
  if (!(priceUsd > 0) || !(mcapUsd > 0) || !(liquidityUsd >= 0)) return null

  const audit = asRecord(token.audit)
  const firstPool = asRecord(token.firstPool)
  const graduatedAt = Date.parse(str(token.graduatedAt) ?? '')
  const pairAddress = str(token.graduatedPool) ?? str(firstPool?.id)

  return {
    mint,
    symbol,
    name,
    icon: str(token.icon),
    pairAddress,
    priceUsd,
    mcapUsd,
    liquidityUsd,
    holderCount: num(token.holderCount),
    ...(Number.isFinite(graduatedAt) ? { graduatedAt } : {}),
    ageMinutes: ageMinutes(firstPool?.createdAt ?? token.createdAt, now),
    m5: mapWindow(token.stats5m),
    h1: mapWindow(token.stats1h),
    h6: mapWindow(token.stats6h),
    h24: mapWindow(token.stats24h),
    organicScore: num(token.organicScore),
    topHoldersPct: num(audit?.topHoldersPercentage),
    devPct: num(audit?.devBalancePercentage),
    insiderWallets: null,
    bundledPct: null,
    launchpad: str(token.launchpad),
    launchpadId: idForLabel(str(token.launchpad)),
    mintAuthorityDisabled: bool(audit?.mintAuthorityDisabled),
    freezeAuthorityDisabled: bool(audit?.freezeAuthorityDisabled),
    lpLockedPct: null,
    rugRisks: null,
    fetchedAt: now,
  }
}

export function mapJupiterList(raw: unknown, now: number): Candidate[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((row) => {
    const candidate = mapJupiterToken(row, now)
    return candidate ? [candidate] : []
  })
}

function bestMarket(markets: unknown[]): {
  pairAddress: string | null
  lpLockedPct: number | null
} {
  return markets.reduce<{ liq: number; pairAddress: string | null; lpLockedPct: number | null }>(
    (best, entry) => {
      const market = asRecord(entry)
      if (!market) return best
      const lp = asRecord(market.lp)
      const liq = (num(lp?.lpLockedUSD) ?? 0) + (num(lp?.quoteUSD) ?? 0) + (num(lp?.baseUSD) ?? 0)
      if (liq <= best.liq) return best
      return { liq, pairAddress: str(market.pubkey), lpLockedPct: num(lp?.lpLockedPct) }
    },
    { liq: -1, pairAddress: null, lpLockedPct: null },
  )
}

export function applyRugcheck(candidate: Candidate, raw: unknown): Candidate {
  const report = asRecord(raw)
  if (!report) return { ...candidate, rugRisks: null }

  // A warning whose name cannot be read is still a warning.
  const risks = Array.isArray(report.risks)
    ? report.risks.map((item) => str(asRecord(item)?.name) ?? 'an unreadable rug warning')
    : null

  const market =
    Array.isArray(report.markets) && report.markets.length > 0
      ? bestMarket(report.markets)
      : { pairAddress: null, lpLockedPct: null }

  const token = asRecord(report.token)
  const mintAuthorityDisabled =
    candidate.mintAuthorityDisabled === null && token && 'mintAuthority' in token
      ? token.mintAuthority === null
      : candidate.mintAuthorityDisabled
  const freezeAuthorityDisabled =
    candidate.freezeAuthorityDisabled === null && token && 'freezeAuthority' in token
      ? token.freezeAuthority === null
      : candidate.freezeAuthorityDisabled

  return {
    ...candidate,
    pairAddress: candidate.pairAddress ?? market.pairAddress,
    insiderWallets: num(report.graphInsidersDetected),
    lpLockedPct: market.lpLockedPct,
    rugRisks: risks,
    mintAuthorityDisabled,
    freezeAuthorityDisabled,
  }
}

function positivePrice(value: unknown): number | null {
  const parsed = typeof value === 'string' ? Number(value) : num(value)
  return parsed !== null && Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

export function mapDexScreenerTicks(raw: unknown, mints: string[], now: number): PriceTick[] {
  if (!Array.isArray(raw)) return []
  const wanted = new Set(mints)
  const best = new Map<string, { priceUsd: number; liquidityUsd: number }>()
  for (const row of raw) {
    const pair = asRecord(row)
    const base = asRecord(pair?.baseToken)
    const mint = str(base?.address)
    if (!mint || !wanted.has(mint)) continue
    const priceUsd = positivePrice(pair?.priceUsd)
    const liquidityUsd = num(asRecord(pair?.liquidity)?.usd)
    if (priceUsd === null || liquidityUsd === null || !(liquidityUsd >= 0)) continue
    const current = best.get(mint)
    if (!current || liquidityUsd > current.liquidityUsd) {
      best.set(mint, { priceUsd, liquidityUsd })
    }
  }
  return [...best.entries()].map(([mint, tick]) => ({
    mint,
    priceUsd: tick.priceUsd,
    liquidityUsd: tick.liquidityUsd,
    at: now,
  }))
}

export function mapPriceResponse(raw: unknown, now: number): PriceTick[] {
  const obj = asRecord(raw)
  if (!obj) return []
  return Object.entries(obj).flatMap(([mint, row]) => {
    const record = asRecord(row)
    const priceUsd = positivePrice(record?.usdPrice)
    if (priceUsd === null) return []
    return [{ mint, priceUsd, liquidityUsd: num(record?.liquidity), at: now }]
  })
}

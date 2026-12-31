import { WATCHED } from '../../shared/market.ts'
import type { CoinEarnings, MarketMood, WatchedCoin } from '../../shared/market.ts'
import { asRecord, fetchJson, num, str } from './http.ts'

const GECKO = 'https://api.coingecko.com/api/v3'
const LLAMA = 'https://api.llama.fi'
const FEAR = 'https://api.alternative.me/fng/?limit=1'
const LARGEST = 50
/** Within this much of a dollar, and hardly moving, it is a coin that stands for a dollar. */
const DOLLAR_RANGE = 0.03
/** Copies of another coin say nothing of their own. */
const COPY = /wrapped|staked|bridged|restaked|pegged|\bbtc\b/i

type Read = (url: string, options: { timeoutMs: number }) => Promise<unknown>
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

function watchedIn(rows: unknown[]): WatchedCoin[] {
  return Object.entries(WATCHED).flatMap(([id, symbol]) => {
    const row = asRecord(rows.find((entry) => asRecord(entry)?.['id'] === id))
    const priceUsd = num(row?.['current_price'])
    return priceUsd !== null && priceUsd > 0
      ? [
          {
            ...{ id, symbol, priceUsd, dayPct: num(row?.['price_change_percentage_24h']) },
            weekPct: num(row?.['price_change_percentage_7d_in_currency']),
            monthPct: num(row?.['price_change_percentage_30d_in_currency']),
          },
        ]
      : []
  })
}

/** How many of the largest coins did better than Bitcoin, leaving out dollars and copies. */
export function beatBtcPct(rows: unknown[]): number | null {
  const monthOf = (row: unknown) => num(asRecord(row)?.['price_change_percentage_30d_in_currency'])
  const bitcoin = monthOf(rows.find((row) => asRecord(row)?.['id'] === 'bitcoin'))
  const others = rows
    .filter((row) => {
      const coin = asRecord(row)
      const price = num(coin?.['current_price'])
      const isDollar = price !== null && Math.abs(price - 1) <= DOLLAR_RANGE
      return coin && coin['id'] !== 'bitcoin' && !isDollar && !COPY.test(str(coin['name']) ?? '')
    })
    .flatMap((row) => monthOf(row) ?? [])
    .slice(0, LARGEST)
  if (bitcoin === null || others.length < LARGEST) return null
  return (others.filter((month) => month > bitcoin).length / others.length) * 100
}

/** Each part comes from its own source, so one that is away leaves the others. */
export async function readMood(now: number, read: Read = fetchJson): Promise<MarketMood> {
  const ask = (url: string) => read(url, { timeoutMs: 20_000 }).catch(() => null)
  const [fear, all, coins] = await Promise.all([
    ask(FEAR),
    ask(`${GECKO}/global`),
    ask(
      `${GECKO}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=150&price_change_percentage=7d,30d`,
    ),
  ])
  const rows = listOf(coins)
  const total = asRecord(asRecord(all)?.['data'])
  // It comes as text, and an empty text would turn into zero: extreme fear.
  const fearText = str(asRecord(listOf(asRecord(fear)?.['data'])[0])?.['value'])
  const fearGreed = fearText === null ? null : Number(fearText)
  return {
    at: now,
    fearGreed: fearGreed !== null && fearGreed >= 0 && fearGreed <= 100 ? fearGreed : null,
    btcSharePct: num(asRecord(total?.['market_cap_percentage'])?.['btc']),
    totalUsd: num(asRecord(total?.['total_market_cap'])?.['usd']),
    beatBtcPct: beatBtcPct(rows),
    watched: watchedIn(rows),
  }
}

/** Parts of one project report apart, and share a parent. */
const projectOf = (row: Record<string, unknown> | null, idField: string): string | null =>
  str(row?.['parentProtocol']) ?? str(row?.[idField]) ?? num(row?.[idField])?.toString() ?? null

function totalsOf(answer: unknown): Map<string, number> {
  const rows = asRecord(answer)?.['protocols']
  if (!Array.isArray(rows)) throw new Error('DefiLlama did not list what projects earn.')
  const totals = new Map<string, number>()
  for (const entry of rows) {
    const row = asRecord(entry)
    const [project, month] = [projectOf(row, 'defillamaId'), num(row?.['total30d'])]
    if (project !== null && month !== null) totals.set(project, (totals.get(project) ?? 0) + month)
  }
  return totals
}

const SOLANA = 'solana:'
/**
 * What every project with a coin on Solana earned in 30 days, and gave back to its holders. Found by
 * address, because anyone can give a coin the name of a project that makes money.
 */
export async function readEarnings(now: number, read: Read = fetchJson): Promise<CoinEarnings[]> {
  const ask = (path: string) => read(`${LLAMA}/${path}`, { timeoutMs: 60_000 })
  const fees = (kind: string) =>
    ask(
      `overview/fees?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true&dataType=${kind}`,
    )
  const projects = await ask('protocols')
  if (!Array.isArray(projects)) throw new Error('DefiLlama did not list its projects.')
  const revenue = totalsOf(await fees('dailyRevenue'))
  const toHolders = totalsOf(await fees('dailyHoldersRevenue'))
  const byMint = new Map<string, { name: string; projects: Set<string> }>()
  for (const entry of projects) {
    const row = asRecord(entry)
    const [address, project] = [str(row?.['address']), projectOf(row, 'id')]
    if (!address?.startsWith(SOLANA) || project === null) continue
    const mint = address.slice(SOLANA.length)
    const known = byMint.get(mint) ?? { name: str(row?.['name']) ?? '', projects: new Set() }
    byMint.set(mint, { ...known, projects: known.projects.add(project) })
  }
  const sum = (totals: Map<string, number>, own: Set<string>) => {
    const reported = [...own].flatMap((project) => totals.get(project) ?? [])
    return reported.length ? reported.reduce((total, month) => total + month, 0) : null
  }
  return [...byMint].flatMap(([mint, { name, projects: own }]) => {
    const [revenueUsd, toHoldersUsd] = [sum(revenue, own), sum(toHolders, own)]
    return revenueUsd === null && toHoldersUsd === null
      ? []
      : [{ mint, name, revenueUsd, toHoldersUsd, checkedAt: now }]
  })
}

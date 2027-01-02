import { CHART_RANGES } from '../shared/chartRanges.ts'
import type { ChartRange } from '../shared/chartRanges.ts'
import type { Bar, Candidate, PriceTick } from '../shared/types.ts'
import { parseOhlcv } from './engine/backtest.ts'
import { mapJupiterList, mapPriceResponse } from './engine/map.ts'
import { asRecord, fetchJson, num, str } from './engine/http.ts'
import { priceGuard } from './engine/priceGuard.ts'
import {
  PRICES_AT_ONCE,
  priceTurn,
  fetchUniverse,
  isWatchingPrices,
  rideAlong,
  rodeAlong,
} from './engine/universe.ts'

/** As many as fit in one question. */
export const SEARCH_BATCH = 90
const MOST_MET = SEARCH_BATCH
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
export const isAddress = (text: string) => ADDRESS.test(text)
const chunks = <Item>(xs: Item[], size: number) =>
  Array.from({ length: Math.ceil(xs.length / size) }, (_, index) =>
    xs.slice(index * size, index * size + size),
  )

/** Pictures of coins the app has seen, also after they left the lists. */
const pictures = new Map<string, string>()
const MOST_PICTURES = 5_000
function keepPictures(coins: Candidate[]): Candidate[] {
  for (const { mint, icon } of coins) if (icon) pictures.set(mint, icon)
  for (const mint of pictures.keys()) {
    if (pictures.size <= MOST_PICTURES) break
    pictures.delete(mint)
  }
  return coins
}
/** Only for the coins that are named on the page. */
export const picturesOf = (mints: string[]): Record<string, string> =>
  Object.fromEntries(
    mints.flatMap((mint) => {
      const picture = pictures.get(mint)
      return picture ? [[mint, picture] as const] : []
    }),
  )

/** Current metrics for specific tokens. */
export async function fetchCoins(mints: string[], signal?: AbortSignal): Promise<Candidate[]> {
  const lists = await Promise.all(
    chunks(mints.filter(isAddress), SEARCH_BATCH).map((batch) =>
      fetchJson(
        `https://lite-api.jup.ag/tokens/v2/search?query=${batch.join(',')}`,
        signal ? { signal } : {},
      ),
    ),
  )
  const wanted = new Set(mints)
  return keepPictures(
    mapJupiterList(lists.flat(), Date.now()).filter((coin) => wanted.has(coin.mint)),
  )
}

/** An older price that rode along with those of open trades is not shown as new. */
const RIDE_AGE_MS = 15_000
const market = {
  turn: 0,
  priorityTurn: 0,
  metTurn: 0,
  at: 0,
  coins: [] as Candidate[],
  loading: null as Promise<Candidate[]> | null,
}

/** Coins the app has met that are still worth following, though no list names them now. */
const met = { mints: (): string[] => [] }
export function alsoFollow(mints: () => string[]) {
  met.mints = mints
}
/** One question gives the newest figures of 90 coins. Without them the lists are still good. */
async function withMet(listed: Candidate[]): Promise<Candidate[]> {
  const known = new Set(listed.map(({ mint }) => mint))
  const others = met.mints().filter((mint) => !known.has(mint))
  if (!listed.length || !others.length) return listed
  const from = market.metTurn % others.length
  market.metTurn = from + MOST_MET
  return [
    ...listed,
    ...(await fetchCoins(
      [...others.slice(from), ...others.slice(0, from)].slice(0, MOST_MET),
    ).catch(() => [])),
  ]
}

const lookedUp = new Set<string>()
/** Coins that left the lists long ago are asked about once, all in one question. */
export async function findPictures(mints: string[]): Promise<void> {
  const missing = mints.filter((mint) => !pictures.has(mint) && !lookedUp.has(mint))
  const asked = missing.slice(0, MOST_MET)
  if (!asked.length) return
  await fetchCoins(asked)
  for (const mint of asked) lookedUp.add(mint)
}

/** Every list merged. Scans and the screen share one copy, so each list is loaded only once. */
export function latestCoins(maxAgeMs: number): Promise<Candidate[]> {
  if (market.coins.length && Date.now() - market.at < maxAgeMs) return Promise.resolve(market.coins)
  market.loading ??= fetchUniverse()
    .then(withMet)
    .then(keepPictures)
    .then((coins) => {
      const at = Date.now()
      const fresh = new Map(
        market.coins
          .filter((coin) => at - coin.fetchedAt <= 120000)
          .map((coin) => [coin.mint, coin]),
      )
      for (const coin of coins) fresh.set(coin.mint, coin)
      Object.assign(market, { coins: [...fresh.values()], at: coins.length ? at : market.at })
      return market.coins
    })
    .finally(() => {
      market.loading = null
    })
  return market.loading
}

/** The list as it is now, while a newer one loads behind it. Prices on screen never wait for it. */
export function screenCoins(maxAgeMs: number): Promise<Candidate[]> {
  const newest = latestCoins(maxAgeMs)
  return market.coins.length ? Promise.resolve(market.coins) : newest
}

/** Live prices by coin, or null when it is too soon to ask again. */
export async function screenPrices(
  mints: string[],
  preferred: ReadonlySet<string> = new Set(),
): Promise<Map<string, number> | null> {
  // The coin lists come from another service, so they are the second opinion here.
  const listed = new Map<string, PriceTick>(
    market.coins.map(({ mint, priceUsd, fetchedAt }) => [
      mint,
      { mint, priceUsd, liquidityUsd: null, at: fetchedAt },
    ]),
  )
  rideAlong(mints, listed, preferred)
  const pricesOf = (ticks: PriceTick[]) => new Map(ticks.map((tick) => [tick.mint, tick.priceUsd]))
  if (isWatchingPrices()) {
    const rode = rodeAlong()
    const fresh = mints.flatMap((mint) => {
      const tick = rode.get(mint)
      return tick && Date.now() - tick.at < RIDE_AGE_MS ? [tick] : []
    })
    return fresh.length ? pricesOf(fresh) : null
  }
  if (!mints.length) return new Map()
  const batch = priceTurn(mints, preferred, PRICES_AT_ONCE, market)
  const raw = await fetchJson(`https://lite-api.jup.ag/price/v3?ids=${batch.join(',')}`, {
    timeoutMs: 3_000,
    minIntervalMs: 1_000,
  })
  const now = Date.now()
  return pricesOf(
    mapPriceResponse(raw, now).filter((tick) =>
      priceGuard.accept(tick, now, listed.get(tick.mint)),
    ),
  )
}

const depthOf = (pair: unknown) => num(asRecord(asRecord(pair)?.['liquidity'])?.['usd']) ?? 0

async function deepestPool(mint: string): Promise<string | null> {
  const raw = await fetchJson(`https://api.dexscreener.com/tokens/v1/solana/${mint}`, {
    timeoutMs: 4_000,
  })
  const pairs: unknown[] = Array.isArray(raw) ? raw : []
  const [deepest] = pairs.toSorted((left, right) => depthOf(right) - depthOf(left))
  return str(asRecord(deepest)?.['pairAddress'])
}

const SOURCE: Record<ChartRange, string> = {
  hours: 'minute?aggregate=1',
  day: 'minute?aggregate=5',
  week: 'hour?aggregate=1',
  month: 'hour?aggregate=4',
  year: 'day?aggregate=1',
  all: 'day?aggregate=1',
}
async function barsOf(
  mint: string,
  pool: string,
  isUrgent: boolean,
  range: ChartRange,
): Promise<Bar[]> {
  const history = await fetchJson(
    `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool}/ohlcv/${SOURCE[range]}&limit=${CHART_RANGES[range].candles}&currency=usd&token=${mint}`,
    { timeoutMs: 6_000, ...(isUrgent ? { priority: 'high' } : { minIntervalMs: 2_000 }) },
  )
  return parseOhlcv(history).map((candle) => ({
    time: candle.t,
    open: candle.o,
    high: candle.h,
    low: candle.l,
    close: candle.c,
  }))
}

/**
 * The candles of one range. The known pool saves a question; when it has no candles, the
 * coin's deepest pool is looked up. Empty when there are none.
 */
export async function chartBars(
  mint: string,
  pool: string | null = null,
  isUrgent = true,
  range: ChartRange = 'day',
): Promise<Bar[]> {
  try {
    const known = pool ? await barsOf(mint, pool, isUrgent, range) : []
    if (known.length) return known
    const deepest = await deepestPool(mint)
    return deepest && deepest !== pool ? await barsOf(mint, deepest, isUrgent, range) : []
  } catch {
    return []
  }
}

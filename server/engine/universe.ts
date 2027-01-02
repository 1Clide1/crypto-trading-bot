import type { Candidate, PriceTick } from '../../shared/types.ts'
import { fetchJson } from './http.ts'
import { priceGuard } from './priceGuard.ts'
import { applyRugcheck, mapDexScreenerTicks, mapJupiterList, mapPriceResponse } from './map.ts'

const JUPITER = 'https://lite-api.jup.ag'
const DEXSCREENER = 'https://api.dexscreener.com'
/** Measured: Jupiter allows about one request every 2 s, plus a burst of about 5. */
export const JUPITER_INTERVAL_MS = 1_000
/** While prices are being watched, lists are spread out so they do not use up the allowance. */
const SHARED_INTERVAL_MS = 6_000
const WATCHING_MS = 10_000
/** DexScreener serves saved answers for up to 30 s, so its prices are dated accordingly. */
const DEXSCREENER_AGE_MS = 30_000
const watch = { lastAskedAt: 0, everyMs: Infinity }
/** True while an open trade has its price checked every few seconds. */
export const isWatchingPrices = () =>
  watch.everyMs < WATCHING_MS / 2 && Date.now() - watch.lastAskedAt < WATCHING_MS

const DEXSCREENER_INTERVAL_MS = 200
const OPINION_MS = 1_000
const LISTS = [
  'toptrending/5m',
  'toptrending/1h',
  'toptraded/5m',
  'toptraded/1h',
  'toporganicscore/5m',
] as const
/** The short lists are mostly one launchpad. One of these a round brings in coins from the others. */
const DAY_LISTS = ['toptrending/24h', 'toporganicscore/24h', 'toptraded/24h'] as const
const rounds = { count: 0 }
const extraLists = [...DAY_LISTS, 'recent']
const categoryPageSize = 100

export async function fetchUniverse(signal?: AbortSignal): Promise<Candidate[]> {
  const now = Date.now()
  const byMint = new Map<string, Candidate>()
  const round = rounds.count++
  const lists = [
    ...LISTS,
    extraLists[round % extraLists.length]!,
    ...(!isWatchingPrices()
      ? ['toporganicscore/1h', extraLists[(round + 1) % extraLists.length]!]
      : []),
  ]

  const load = async (index: number): Promise<void> => {
    const list = lists[index]
    if (!list || signal?.aborted) return
    const url = `${JUPITER}/tokens/v2/${list}${list === 'recent' ? '' : `?limit=${categoryPageSize}`}`
    try {
      const raw = await fetchJson(url, {
        signal,
        minIntervalMs: isWatchingPrices() ? SHARED_INTERVAL_MS : JUPITER_INTERVAL_MS,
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
    return { ...candidate, rugRisks: null }
  }
}

/** Jupiter answers for this many coins at once, as fast as for one. */
export const PRICES_AT_ONCE = 50
/**
 * The question about open trades has room to spare, so the coins on screen ride along in turns.
 * Asking for them apart uses up the allowance, and then nothing is answered for a minute.
 */
const riders = {
  mints: [] as string[],
  opinions: new Map<string, PriceTick>(),
  turn: 0,
  priorityTurn: 0,
  preferred: new Set<string>() as ReadonlySet<string>,
  seen: new Map<string, PriceTick>(),
}
/** opinions: what another source says about them. */
export function rideAlong(
  mints: string[],
  opinions = new Map<string, PriceTick>(),
  preferred: ReadonlySet<string> = new Set(),
) {
  Object.assign(riders, { mints, opinions, preferred })
  const isShown = new Set(mints)
  for (const mint of riders.seen.keys()) if (!isShown.has(mint)) riders.seen.delete(mint)
}
/** The newest believed price of each coin on screen. It was checked when it came in, and only then. */
export const rodeAlong = (): ReadonlyMap<string, PriceTick> => riders.seen
function nextRiders(asked: string[]): string[] {
  const room = PRICES_AT_ONCE - (asked.length % PRICES_AT_ONCE || PRICES_AT_ONCE)
  const waiting = riders.mints.filter((mint) => !asked.includes(mint))
  if (!isWatchingPrices() || !waiting.length || !room) return []
  return priceTurn(waiting, riders.preferred, room, riders)
}

/** Reserve room for the next ordinary coins, even when every preferred place is busy. */
export function priceTurn(
  waiting: string[],
  preferred: ReadonlySet<string>,
  room: number,
  cursor: { turn: number; priorityTurn: number },
) {
  const first = waiting.filter((mint) => preferred.has(mint))
  const rest = waiting.filter((mint) => !preferred.has(mint))
  const rotate = (items: string[], start: number, count: number) => {
    if (!items.length) return []
    const from = start % items.length
    return [...items.slice(from), ...items.slice(0, from)].slice(0, count)
  }
  const urgent = rotate(
    first,
    cursor.priorityTurn,
    Math.max(room - rest.length, Math.ceil(room / 2)),
  )
  const ordinary = rotate(rest, cursor.turn, room - urgent.length)
  cursor.priorityTurn += urgent.length
  cursor.turn += ordinary.length
  return [...urgent, ...ordinary]
}

const batchesOf = (mints: string[], size: number) =>
  Array.from({ length: Math.ceil(mints.length / size) }, (_, index) =>
    mints.slice(index * size, index * size + size),
  )

async function fetchJupiterPrices(mints: string[], signal?: AbortSignal): Promise<PriceTick[]> {
  const pages = await Promise.all(
    batchesOf(mints, PRICES_AT_ONCE).map((batch) =>
      fetchJson(`${JUPITER}/price/v3?ids=${batch.map(encodeURIComponent).join(',')}`, {
        signal,
        timeoutMs: 2_000,
        priority: 'high',
      })
        .then((raw) => mapPriceResponse(raw, Date.now()))
        .catch(() => [] as PriceTick[]),
    ),
  )
  return pages.flat()
}

const nothingAfter = (ms: number) =>
  new Promise<PriceTick[]>((resolve) => setTimeout(() => resolve([]), ms))

async function fetchDelayedPrices(mints: string[], signal?: AbortSignal): Promise<PriceTick[]> {
  const pages = await Promise.all(
    batchesOf(mints, 30).map((batch) =>
      fetchJson(`${DEXSCREENER}/tokens/v1/solana/${batch.map(encodeURIComponent).join(',')}`, {
        signal,
        minIntervalMs: DEXSCREENER_INTERVAL_MS,
        timeoutMs: 3_000,
      })
        .then((raw) => mapDexScreenerTicks(raw, batch, Date.now() - DEXSCREENER_AGE_MS))
        .catch(() => [] as PriceTick[]),
    ),
  )
  return pages.flat()
}

/** Live prices, with delayed ones only for coins the live source did not return. */
export async function fetchPrices(mints: string[], signal?: AbortSignal): Promise<PriceTick[]> {
  const unique = [...new Set(mints.filter(Boolean))]
  if (!unique.length) return []
  const now = Date.now()
  Object.assign(watch, { everyMs: now - watch.lastAskedAt, lastAskedAt: now })
  const isAsked = new Set(unique)
  const answers = await fetchJupiterPrices([...unique, ...nextRiders(unique)], signal)
  const live = answers.filter(({ mint }) => isAsked.has(mint))
  const found = new Set(live.map((tick) => tick.mint))
  const doubtful = live.filter((tick) => !priceGuard.isPlausible(tick)).map(({ mint }) => mint)
  // The second source fills in missing prices, and gives its opinion on sudden ones. Nobody's
  // stop waits long for an opinion about another coin.
  const [missing, opinions] = await Promise.all([
    fetchDelayedPrices(
      unique.filter((mint) => !found.has(mint)),
      signal,
    ),
    Promise.race([fetchDelayedPrices(doubtful, signal), nothingAfter(OPINION_MS)]),
  ])
  // Each reading is checked here and nowhere else. Checked twice, one wrong price would confirm itself.
  const usable = [
    ...live.filter((tick) =>
      priceGuard.accept(
        tick,
        now,
        opinions.find(({ mint }) => mint === tick.mint),
      ),
    ),
    ...missing.filter((tick) => priceGuard.accept(tick, now)),
  ]
  const rode = answers.filter(
    (tick) =>
      !isAsked.has(tick.mint) && priceGuard.accept(tick, now, riders.opinions.get(tick.mint)),
  )
  // After a price that was not believed, the one before is no longer known to hold either.
  for (const { mint } of answers) riders.seen.delete(mint)
  for (const tick of [...usable, ...rode]) riders.seen.set(tick.mint, tick)
  return usable
}

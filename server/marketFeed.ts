import { inPlainWords } from './engine/http.ts'
import { MIN_MCAP_USD, SMALLEST_SHOWN_USD, atPrice } from '../shared/coinRules.ts'
import type { Candidate, FeedCoin, MarketFeed, RankedCoin } from '../shared/types.ts'

const REFRESH_MS = 8_000
const FRESH_MS = 120000
/** The best coins of every launchpad always have a place, however many another one makes. */
const SURE_PLACES = 5

/** Best first, with room for every launchpad. */
export function fairShare(ranked: RankedCoin[], places = ranked.length): RankedCoin[] {
  const taken = new Map<string | null, number>()
  const isSure = ranked.map(({ coin: { launchpadId } }) => {
    const place = taken.get(launchpadId) ?? 0
    taken.set(launchpadId, place + 1)
    return place < SURE_PLACES
  })
  const [sure, others] = [true, false].map((wanted) =>
    ranked.filter((_entry, index) => isSure[index] === wanted),
  ) as [RankedCoin[], RankedCoin[]]
  const chosen = new Set([...sure, ...others].slice(0, places))
  return ranked.filter((entry) => chosen.has(entry))
}

interface FeedDeps {
  coins: () => Promise<Candidate[]>
  /** null = nothing new for now; the last prices stay, with their age. */
  chosen?: () => ReadonlySet<string>
  prices: (mints: string[], preferred: ReadonlySet<string>) => Promise<Map<string, number> | null>
  rank: (coins: Candidate[], excluded: (coin: Candidate, reason: string) => void) => RankedCoin[]
  aboutCostPct: (coin: Candidate) => number | null
  onRanked: (ranked: RankedCoin[]) => void
  /** False while neither the user nor an agent is looking. */
  isNeeded: () => boolean
  onChange: () => void
}

/** The one feed on the trading screen: ranked coins at live prices. */
export class LiveMarketFeed {
  current: MarketFeed = { at: null, coins: [], error: null }
  #deps: FeedDeps
  #timer: NodeJS.Timeout | null = null
  #busy = false
  #askedAt = 0
  #candidates = new Map<string, Candidate>()
  constructor(deps: FeedDeps) {
    this.#deps = deps
  }

  start() {
    this.#timer = setInterval(() => void this.refresh(), REFRESH_MS)
  }
  stop() {
    if (this.#timer) clearInterval(this.#timer)
  }

  /** Everything known about a coin on screen. */
  candidateOf(mint: string): Candidate | null {
    return this.#candidates.get(mint) ?? null
  }
  /** Leaves out the coins that do not fit, without waiting for the next refresh. */
  show(isWanted: (coin: FeedCoin) => boolean) {
    this.current = { ...this.current, coins: this.current.coins.filter(isWanted) }
  }
  async refresh() {
    const isFresh = Date.now() - this.#askedAt < REFRESH_MS - 500
    if (this.#busy || isFresh || !this.#deps.isNeeded()) return
    this.#busy = true
    this.#askedAt = Date.now()
    this.show((coin) => coin.priceAt === undefined || Date.now() - coin.priceAt <= FRESH_MS)
    const before = new Map(this.current.coins.map((coin) => [coin.mint, coin.priceUsd]))
    try {
      const filtered: NonNullable<MarketFeed['filtered']> = []
      const exclude = (coin: Candidate, reason: string) =>
        filtered.push({ symbol: coin.earlyRise === 'jumped' ? null : coin.symbol, reason })
      const candidates = (await this.#deps.coins()).filter((coin) => {
        if (Date.now() - coin.fetchedAt > FRESH_MS) {
          exclude(coin, 'Price expired')
          return false
        }
        return true
      })
      const listed = this.#deps.rank(candidates, exclude)
      // Coins that may no longer be shown leave at once, with or without new prices.
      const isListed = new Set(listed.map(({ coin }) => coin.mint))
      this.show(({ mint }) => isListed.has(mint))
      const isFirst = !this.current.coins.length
      const preferred = new Set(this.#deps.chosen?.())
      for (const { coin, status } of listed) if (status === 'ready') preferred.add(coin.mint)
      const mints = listed.map(({ coin }) => coin.mint)
      const prices = await this.#deps.prices(mints, preferred).catch((error: unknown) => {
        // The list has prices of its own, which are better than an empty screen.
        if (isFirst) return null
        throw error
      })
      if (!prices && !isFirst) return
      const ranked = listed
        .map((entry) => ({
          ...entry,
          coin: atPrice(entry.coin, prices?.get(entry.coin.mint) ?? entry.coin.priceUsd),
        }))
        .filter(({ coin, status }) => {
          const floor = status === 'small' ? SMALLEST_SHOWN_USD : MIN_MCAP_USD
          if (coin.mcapUsd < floor) {
            exclude(coin, 'Price fell below the group minimum')
            return false
          }
          return true
        })
      this.#deps.onRanked(ranked)
      this.#candidates = new Map(ranked.map(({ coin }) => [coin.mint, coin]))
      this.current = {
        at: Date.now(),
        error: null,
        filtered,
        coins: ranked.map(({ coin, priority, status, why, isTest, fitPct }) => ({
          mint: coin.mint,
          symbol: coin.symbol,
          name: coin.name,
          icon: coin.icon,
          priceUsd: coin.priceUsd,
          priceAt: prices?.has(coin.mint) ? Date.now() : coin.fetchedAt,
          tickPct: before.has(coin.mint)
            ? (coin.priceUsd / before.get(coin.mint)! - 1) * 100
            : null,
          change5mPct: coin.m5.priceChangePct,
          change1hPct: coin.h1.priceChangePct,
          change24hPct: coin.h24.priceChangePct,
          holderCount: coin.holderCount,
          topHoldersPct: coin.topHoldersPct,
          bundledPct: coin.bundledPct,
          bundlers: coin.bundlers ?? null,
          listings: coin.listings ?? null,
          earnings: coin.earnings ?? null,
          wallets: coin.wallets ?? null,
          aboutCostPct: this.#deps.aboutCostPct(coin),
          mcapUsd: coin.mcapUsd,
          liquidityUsd: coin.liquidityUsd,
          buys: coin.m5.buys,
          sells: coin.m5.sells,
          launchpad: coin.launchpad,
          launchpadId: coin.launchpadId,
          isTest,
          earlyRise: coin.earlyRise ?? 'unchecked',
          priority,
          status,
          fitPct,
          why,
        })),
      }
    } catch (error) {
      this.current = { ...this.current, error: inPlainWords((error as Error).message) }
    } finally {
      this.#busy = false
      this.#deps.onChange()
    }
  }
}

import type { Candidate, MarketFeed, RankedCoin } from '../shared/types.ts'

const REFRESH_MS = 8_000
const SHOWN = 40

interface FeedDeps {
  coins: () => Promise<Candidate[]>
  /** null = nothing new for now; the last prices stay, with their age. */
  prices: (mints: string[]) => Promise<Map<string, number> | null>
  rank: (coins: Candidate[]) => RankedCoin[]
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
  constructor(deps: FeedDeps) {
    this.#deps = deps
  }

  start() {
    this.#timer = setInterval(() => void this.refresh(), REFRESH_MS)
  }
  stop() {
    if (this.#timer) clearInterval(this.#timer)
  }

  async refresh() {
    const isFresh = Date.now() - this.#askedAt < REFRESH_MS - 500
    if (this.#busy || isFresh || !this.#deps.isNeeded()) return
    this.#busy = true
    this.#askedAt = Date.now()
    const before = new Map(this.current.coins.map((coin) => [coin.mint, coin.priceUsd]))
    try {
      const listed = this.#deps.rank(await this.#deps.coins()).slice(0, SHOWN)
      const prices = await this.#deps.prices(listed.map(({ coin }) => coin.mint))
      if (!prices && this.current.coins.length) return
      const ranked = listed.map((entry) => ({
        ...entry,
        coin: { ...entry.coin, priceUsd: prices?.get(entry.coin.mint) ?? entry.coin.priceUsd },
      }))
      this.#deps.onRanked(ranked)
      this.current = {
        at: Date.now(),
        error: null,
        coins: ranked.map(({ coin, priority, status, why }) => ({
          mint: coin.mint,
          symbol: coin.symbol,
          name: coin.name,
          priceUsd: coin.priceUsd,
          tickPct: before.has(coin.mint)
            ? (coin.priceUsd / before.get(coin.mint)! - 1) * 100
            : null,
          change5mPct: coin.m5.priceChangePct,
          change1hPct: coin.h1.priceChangePct,
          mcapUsd: coin.mcapUsd,
          liquidityUsd: coin.liquidityUsd,
          buys: coin.m5.buys,
          sells: coin.m5.sells,
          launchpad: coin.launchpad,
          priority,
          status,
          why,
        })),
      }
    } catch (error) {
      this.current = { ...this.current, error: (error as Error).message }
    } finally {
      this.#busy = false
      this.#deps.onChange()
    }
  }
}

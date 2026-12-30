import type { Candidate, MarketFeed } from '../shared/types.ts'

const REFRESH_MS = 8_000
const SHOWN = 40

interface FeedDeps {
  /** null = nothing new for now; the last prices stay, with their age. */
  trending: () => Promise<Candidate[] | null>
  /** False while nobody is looking or Axiom's own feed is on screen. */
  isNeeded: () => boolean
  onChange: () => void
}

/** Real coins that are moving now, for the times when Axiom's feed is not on screen. */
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

  /** Forced when another tab is opened. */
  async refresh(force = false) {
    const isFresh = !force && Date.now() - this.#askedAt < REFRESH_MS - 500
    if ((this.#busy && !force) || isFresh || !this.#deps.isNeeded()) return
    this.#busy = true
    this.#askedAt = Date.now()
    const before = new Map(this.current.coins.map((coin) => [coin.mint, coin.priceUsd]))
    try {
      const coins = await this.#deps.trending()
      if (!coins) return
      this.current = {
        at: Date.now(),
        error: null,
        coins: coins.slice(0, SHOWN).map((coin) => ({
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

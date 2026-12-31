import type { Candidate, SavedCoin, SavedCoinRow, Settings } from '../shared/types.ts'

const EVERY_MS = 60_000
export const MOST_SAVED = 50

interface SavedDeps {
  settings: () => Pick<Settings, 'savedCoins'>
  save: (coins: SavedCoin[]) => void
  byMint: (mints: string[]) => Promise<Candidate[]>
  /** False while nobody looks. */
  isNeeded: () => boolean
  onChange: () => void
  now?: () => number
}

/** Coins the user wants to keep an eye on, also when they left the feed. Saving one buys nothing. */
export class SavedCoins {
  #deps: SavedDeps
  #known = new Map<string, Candidate>()
  #askedAt = 0
  constructor(deps: SavedDeps) {
    this.#deps = deps
  }

  has(mint: string): boolean {
    return this.#deps.settings().savedCoins.some((coin) => coin.mint === mint)
  }
  /** Prices are null until they were read, or when the coin is not listed any more. */
  get rows(): SavedCoinRow[] {
    return this.#deps.settings().savedCoins.map((coin) => {
      const latest = this.#known.get(coin.mint)
      return {
        ...coin,
        icon: latest?.icon ?? null,
        priceUsd: latest?.priceUsd ?? null,
        mcapUsd: latest?.mcapUsd ?? null,
        change24hPct: latest?.h24.priceChangePct ?? null,
      }
    })
  }
  set({ mint, symbol, name }: SavedCoin, isSaved: boolean) {
    const others = this.#deps.settings().savedCoins.filter((coin) => coin.mint !== mint)
    if (isSaved && others.length >= MOST_SAVED)
      throw new Error(`${MOST_SAVED} coins are saved already. Remove one first.`)
    this.#deps.save(isSaved ? [...others, { mint, symbol, name }] : others)
    this.#askedAt = 0
  }
  async work(): Promise<void> {
    const now = (this.#deps.now ?? Date.now)()
    const mints = this.#deps.settings().savedCoins.map(({ mint }) => mint)
    if (!mints.length || now - this.#askedAt < EVERY_MS || !this.#deps.isNeeded()) return
    this.#askedAt = now
    const coins = await this.#deps.byMint(mints)
    this.#known = new Map(coins.map((coin) => [coin.mint, coin]))
    this.#deps.onChange()
  }
}

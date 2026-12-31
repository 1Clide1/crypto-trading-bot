import { MIN_MCAP_USD, whyHidden } from '../shared/coinRules.ts'
import type { Candidate, CoinListings, Settings } from '../shared/types.ts'
import { exchangesOf, knownCoins } from './engine/listings.ts'
import type { Store } from './store.ts'

const HOUR = 60 * 60_000
/** The free source allows few questions a minute. */
const EVERY_MS = 20_000
const REFRESH_MS = 6 * HOUR
const LIST_AGE_MS = 24 * HOUR
const RETRY_MS = 10 * 60_000

interface ListingDeps {
  store: Pick<Store, 'listings' | 'saveListings' | 'hasReadHistory'>
  settings: () => Pick<Settings, 'launchpads'>
  known?: () => Promise<Map<string, string>>
  exchanges?: (coinId: string) => Promise<string[]>
  now?: () => number
}

/**
 * Knows which exchanges list a coin, and since when. A coin is found by its address only: many
 * share a name. A coin the source does not know stays unknown, which is not the same as unlisted.
 */
export class Listings {
  #deps: ListingDeps
  #waiting = new Map<string, Candidate>()
  #ids = new Map<string, string>()
  #idsAt = 0
  #againAt = new Map<string, number>()
  #askedAt = 0
  #isBusy = false
  constructor(deps: ListingDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  fill(coins: Candidate[]): Candidate[] {
    const settings = this.#deps.settings()
    const known = this.#deps.store.listings()
    return coins.map((coin) => {
      const found = known.get(coin.mint)
      const isDue = !found || this.#now() - found.checkedAt >= REFRESH_MS
      const isShown = coin.mcapUsd >= MIN_MCAP_USD && whyHidden(coin, settings) === null
      if (isDue && isShown) this.#waiting.set(coin.mint, coin)
      return found ? { ...coin, listings: found } : coin
    })
  }

  /** Asks one question, when it is time for the next. */
  async work(): Promise<void> {
    const now = this.#now()
    if (this.#isBusy || now - this.#askedAt < EVERY_MS || !this.#deps.store.hasReadHistory) return
    if (!this.#waiting.size) return
    this.#isBusy = true
    this.#askedAt = now
    try {
      if (now - this.#idsAt >= LIST_AGE_MS) {
        this.#ids = await (this.#deps.known ?? knownCoins)()
        this.#idsAt = now
      } else await this.#checkNext()
    } finally {
      this.#isBusy = false
    }
  }

  async #checkNext() {
    for (const mint of this.#waiting.keys()) if (!this.#ids.has(mint)) this.#waiting.delete(mint)
    const coin = [...this.#waiting.values()].find(
      ({ mint }) => this.#now() >= (this.#againAt.get(mint) ?? 0),
    )
    if (!coin) return
    const { mint, symbol } = coin
    this.#againAt.set(mint, this.#now() + RETRY_MS)
    const exchanges = await (this.#deps.exchanges ?? exchangesOf)(this.#ids.get(mint)!)
    this.#waiting.delete(mint)
    const before = this.#deps.store.listings().get(mint)
    const now = this.#now()
    const known = new Map(before?.on.map((listing) => [listing.exchange, listing]))
    const listed: CoinListings['on'] = exchanges.map((exchange) => ({
      exchange,
      // One that was there at the first look may be years old. Only a later one is known to be new.
      ...(known.get(exchange) ?? { firstSeenAt: now, isNew: before !== undefined }),
      goneAt: null,
    }))
    const gone = [...known.values()]
      .filter(({ exchange }) => !exchanges.includes(exchange))
      .map((listing) => ({ ...listing, goneAt: listing.goneAt ?? now }))
    const found: CoinListings = { mint, symbol, checkedAt: now, on: [...listed, ...gone] }
    this.#deps.store.saveListings(found)
  }
}

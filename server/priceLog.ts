import { SMALLEST_SHOWN_USD, whyNotShown } from '../shared/coinRules.ts'
import type { Candidate, Settings } from '../shared/types.ts'
import { shownFacts } from './engine/funnel.ts'
import { SEARCH_BATCH } from './coinFeed.ts'
import type { Store } from './store.ts'

const EVERY_MS = 60_000
/** Coins that fell out of the feed are followed this much longer, so failures stay in the data. */
const FOLLOW_MS = 14 * 24 * 60 * 60_000
/** Lists that cannot be loaded are shown again as they were. Their prices are not of this minute. */
const OLDEST_MS = 2 * 60_000

interface LogDeps {
  store: Pick<Store, 'savePrice' | 'health' | 'coinsSeenSince'>
  settings: () => Settings
  /** The lists as they are now. */
  coins: () => Promise<Candidate[]>
  /** The same facts for coins that are no longer in the lists. One slow request, never urgent. */
  lookUp: (mints: string[]) => Promise<Candidate[]>
  /** Coins whose look is not over yet, whatever was thought of them. */
  alsoFollow?: () => ReadonlySet<string>
  now?: () => number
}

/**
 * Writes down every coin the feed may show, once a minute, and keeps following those that leave.
 * Without the ones that failed, every test on this data would look better than it is.
 */
export class PriceLog {
  #deps: LogDeps
  #lastSeen = new Map<string, number>()
  /** When a coin that left was last looked up, so all of them get their turn. */
  #lookedUp = new Map<string, number>()
  #hasHistory = false
  #at = 0
  #isBusy = false
  constructor(deps: LogDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  async work(): Promise<void> {
    const now = this.#now()
    if (this.#isBusy || now - this.#at < EVERY_MS || !this.#deps.store.health.isUp) return
    this.#isBusy = true
    this.#at = now
    try {
      if (!this.#hasHistory) await this.#readHistory(now)
      const listed = await this.#deps.coins()
      const settings = this.#deps.settings()
      const shown = listed.filter((coin) => !shownFacts(coin, settings, now))
      const keptOut = listed.filter(
        (coin) =>
          (coin.earlyRise === 'jumped' || !whyNotShown(coin, settings)) &&
          coin.mcapUsd >= SMALLEST_SHOWN_USD,
      )
      for (const { mint } of [...shown, ...keptOut]) this.#lastSeen.set(mint, now)
      for (const [mint, at] of this.#lastSeen)
        if (now - at > FOLLOW_MS) {
          this.#lastSeen.delete(mint)
          this.#lookedUp.delete(mint)
        }
      const inLists = new Map(listed.map((coin) => [coin.mint, coin]))
      const looks = this.#deps.alsoFollow?.() ?? new Set<string>()
      const followed = [...new Set([...this.#lastSeen.keys(), ...looks])]
      const gone = followed
        .filter((mint) => !inLists.has(mint))
        .toSorted((left, right) => this.#turnOf(left) - this.#turnOf(right))
        .slice(0, SEARCH_BATCH)
      const shownMints = new Set(shown.map((coin) => coin.mint))
      for (const coin of followed.flatMap((mint) => inLists.get(mint) ?? [])) {
        const visible = shownMints.has(coin.mint)
        if (visible || looks.has(coin.mint) || now - this.#turnOf(coin.mint) >= 5 * EVERY_MS) {
          this.#save(coin, now, visible)
          if (!visible) this.#lookedUp.set(coin.mint, now)
        }
      }
      if (!gone.length) return
      // When this fails, the same coins are first in line a minute later.
      for (const coin of await this.#deps.lookUp(gone)) this.#save(coin, now, false)
      for (const mint of gone) this.#lookedUp.set(mint, now)
    } finally {
      this.#isBusy = false
    }
  }

  #turnOf = (mint: string) => this.#lookedUp.get(mint) ?? 0
  /** Coins that left before a restart are followed as well. */
  async #readHistory(now: number) {
    const seen = await this.#deps.store.coinsSeenSince(now - FOLLOW_MS)
    for (const [mint, at] of seen) this.#lastSeen.set(mint, at)
    this.#hasHistory = true
  }

  #save(coin: Candidate, at: number, inFeed: boolean) {
    if (at - coin.fetchedAt > OLDEST_MS) return
    this.#deps.store.savePrice({
      mint: coin.mint,
      symbol: coin.symbol,
      at,
      priceUsd: coin.priceUsd,
      mcapUsd: coin.mcapUsd,
      liquidityUsd: coin.liquidityUsd,
      m5Pct: coin.m5.priceChangePct,
      h1Pct: coin.h1.priceChangePct,
      h24Pct: coin.h24.priceChangePct,
      buys: coin.m5.buys,
      sells: coin.m5.sells,
      buyVolumeUsd: coin.m5.buyVolumeUsd,
      sellVolumeUsd: coin.m5.sellVolumeUsd,
      holders: coin.holderCount,
      topHoldersPct: coin.topHoldersPct,
      launchpadId: coin.launchpadId,
      inFeed,
    })
  }
}

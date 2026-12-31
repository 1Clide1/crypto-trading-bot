import { MIN_MCAP_USD } from '../shared/coinRules.ts'
import type { Candidate, CoinOrigin } from '../shared/types.ts'
import { confirmOrigin } from './engine/origin.ts'
import type { Store } from './store.ts'

/** Free Solana servers allow little, and prices and stops come first. */
const EVERY_MS = 12_000
const ASK_AGAIN_MS = 24 * 60 * 60_000
const FULL_PERCENT = 100

interface OriginDeps {
  store: Pick<Store, 'origins' | 'saveOrigin'>
  confirm?: typeof confirmOrigin
  now?: () => number
}

/**
 * Finds out where coins without a launchpad label were created. That never changes, so each coin
 * is confirmed once and remembered. Until then the coin stays out.
 */
export class Origins {
  #deps: OriginDeps
  #waiting = new Map<string, string>()
  #askedAt = 0
  #isBusy = false
  constructor(deps: OriginDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  /** Fills in what is known, and remembers which coins still have to be looked up. */
  fill(coins: Candidate[]): Candidate[] {
    const known = this.#deps.store.origins()
    return coins.map((coin) => {
      const origin = known.get(coin.mint)
      const transferFeePct = origin?.transferFeePct ?? null
      if (coin.launchpadId !== null) return { ...coin, transferFeePct }
      if (origin?.launchpadId) return { ...coin, launchpadId: origin.launchpadId, transferFeePct }
      const isDue = !origin || this.#now() - origin.checkedAt >= ASK_AGAIN_MS
      if (isDue && coin.mcapUsd >= MIN_MCAP_USD) this.#waiting.set(coin.mint, coin.symbol)
      return { ...coin, transferFeePct }
    })
  }

  get waiting(): number {
    return this.#waiting.size
  }

  /** Looks up one coin, when it is time for the next. */
  async work(): Promise<void> {
    const [next] = this.#waiting
    if (!next || this.#isBusy || this.#now() - this.#askedAt < EVERY_MS) return
    const [mint, symbol] = next
    this.#isBusy = true
    this.#askedAt = this.#now()
    try {
      const { launchpadId, transferFeeBps } = await (this.#deps.confirm ?? confirmOrigin)(mint)
      const origin: CoinOrigin = {
        mint,
        symbol,
        launchpadId,
        checkedAt: this.#now(),
        transferFeePct: transferFeeBps === null ? null : transferFeeBps / FULL_PERCENT,
      }
      this.#deps.store.saveOrigin(origin)
    } finally {
      this.#waiting.delete(mint)
      this.#isBusy = false
    }
  }
}

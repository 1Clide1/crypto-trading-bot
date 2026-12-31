import { EARLY_MS, MIN_MCAP_USD, OLDEST_CHECK_MS } from '../shared/coinRules.ts'
import type { Candidate, EarlyRise } from '../shared/types.ts'
import { bornAt, earlyPeakUsd } from './engine/earlyRise.ts'
import type { Store } from './store.ts'

/** The free source allows few questions, and charts need it too. */
const EVERY_MS = 15_000
const RETRY_MS = 10 * 60_000
/** One wrong price in a list must not mark a coin for good. */
const CONFIRM_MS = 60_000

interface EarlyRiseDeps {
  store: Pick<Store, 'earlyRises' | 'saveEarlyRise'>
  peakUsd?: (coin: Candidate) => Promise<number | null>
  now?: () => number
}

/**
 * Finds coins that were worth $1M about an hour after they were made. The user counts those as
 * scams. The past never changes, so each coin is checked once and remembered for good.
 */
export class EarlyRises {
  #deps: EarlyRiseDeps
  #waiting = new Map<string, Candidate>()
  #againAt = new Map<string, number>()
  /** Since when a very new coin has been worth $1M. */
  #largeSince = new Map<string, number>()
  #askedAt = 0
  #isBusy = false
  constructor(deps: EarlyRiseDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  fill(coins: Candidate[]): Candidate[] {
    return coins.map((coin) => ({ ...coin, earlyRise: this.#earlyRiseOf(coin) }))
  }
  #earlyRiseOf(coin: Candidate): EarlyRise {
    const known = this.#deps.store.earlyRises().get(coin.mint)
    if (known) return known.verdict
    const born = bornAt(coin)
    if (born === null) return 'unchecked'
    const now = this.#now()
    const isLarge = coin.mcapUsd >= MIN_MCAP_USD
    if (coin.fetchedAt - born < EARLY_MS) {
      if (!isLarge) {
        this.#largeSince.delete(coin.mint)
        return 'unchecked'
      }
      const since = this.#largeSince.get(coin.mint) ?? coin.fetchedAt
      this.#largeSince.set(coin.mint, since)
      // The same list is looked at many times, so only a newer one confirms it.
      if (coin.fetchedAt - since >= CONFIRM_MS) this.#save(coin, 'jumped', coin.mcapUsd)
      return 'jumped'
    }
    if (now - born >= OLDEST_CHECK_MS) return 'old'
    if (now >= (this.#againAt.get(coin.mint) ?? 0)) this.#waiting.set(coin.mint, coin)
    return 'unchecked'
  }

  get waiting(): number {
    return this.#waiting.size
  }

  /** Checks one coin, when it is time for the next. Coins large enough to buy go first. */
  async work(): Promise<void> {
    const now = this.#now()
    if (this.#isBusy || now - this.#askedAt < EVERY_MS) return
    const [coin] = [...this.#waiting.values()].toSorted(
      (left, right) => Number(right.mcapUsd >= MIN_MCAP_USD) - Number(left.mcapUsd >= MIN_MCAP_USD),
    )
    if (!coin) return
    this.#isBusy = true
    this.#askedAt = now
    this.#waiting.delete(coin.mint)
    this.#againAt.set(coin.mint, now + RETRY_MS)
    try {
      const peakUsd = await (this.#deps.peakUsd ?? earlyPeakUsd)(coin)
      if (peakUsd !== null) this.#save(coin, peakUsd >= MIN_MCAP_USD ? 'jumped' : 'fine', peakUsd)
    } finally {
      this.#isBusy = false
    }
  }

  #save(coin: Candidate, verdict: 'fine' | 'jumped', peakUsd: number) {
    this.#largeSince.delete(coin.mint)
    this.#deps.store.saveEarlyRise({
      mint: coin.mint,
      symbol: coin.symbol,
      bornAt: Math.round(bornAt(coin)!),
      verdict,
      peakUsd,
      checkedAt: this.#now(),
    })
  }
}

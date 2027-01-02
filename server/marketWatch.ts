import type { CoinEarnings, MarketMood, MarketStrip } from '../shared/market.ts'
import type { Candidate } from '../shared/types.ts'
import { readEarnings, readMood } from './engine/market.ts'
import type { Store } from './store.ts'

const MINUTE = 60_000
const MOOD_EVERY_MS = 30 * MINUTE
/** These figures change once a day, and the answers are large. */
const EARNINGS_EVERY_MS = 24 * 60 * MINUTE
/** Older figures say nothing about now: the project may have stopped. */
const EARNINGS_KEPT_MS = 3 * EARNINGS_EVERY_MS
const RETRY_MS = 10 * MINUTE

interface WatchDeps {
  store: Pick<Store, 'moods' | 'saveMood' | 'earnings' | 'saveEarnings' | 'hasReadHistory'>
  mood?: (now: number) => Promise<MarketMood>
  earnings?: (now: number) => Promise<CoinEarnings[]>
  now?: () => number
  strip?: (now: number) => Promise<MarketStrip>
}

/** Follows the mood of the whole market, and which coins on Solana belong to a project that earns. */
export class MarketWatch {
  #deps: WatchDeps
  #moodAt = 0
  #earningsAt = 0
  #isBusy = false
  #strip?: MarketStrip
  #nextStrip = 0
  #readingStrip = false
  get display(): MarketMood | null {
    const mood = this.mood
    return mood && this.#strip ? { ...mood, strip: this.#strip } : mood
  }
  async #refreshStrip(now: number, read: NonNullable<WatchDeps['strip']>) {
    this.#readingStrip = true
    this.#nextStrip = now + MINUTE
    try {
      const update = await read(now)
      this.#strip =
        update.coins.length || !this.#strip
          ? update
          : { ...this.#strip, unavailable: update.unavailable }
    } finally {
      this.#readingStrip = false
    }
  }
  constructor(deps: WatchDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  /** The latest, also when it is a little old: it says when it is from. */
  get mood(): MarketMood | null {
    return this.#deps.store.moods().at(-1) ?? null
  }
  fill(coins: Candidate[]): Candidate[] {
    const known = this.#deps.store.earnings()
    return coins.map((coin) => {
      const earnings = known.get(coin.mint)
      return earnings && this.#now() - earnings.checkedAt < EARNINGS_KEPT_MS
        ? { ...coin, earnings }
        : coin
    })
  }

  async work(): Promise<void> {
    const { store } = this.#deps
    if (!store.hasReadHistory) return
    if (this.#deps.strip && !this.#readingStrip && this.#now() >= this.#nextStrip)
      void this.#refreshStrip(this.#now(), this.#deps.strip).catch(() => {})
    if (this.#isBusy) return
    this.#isBusy = true
    try {
      const now = this.#now()
      const lastMood = Math.max(this.#moodAt, this.mood?.at ?? 0)
      const lastEarnings = Math.max(
        this.#earningsAt,
        ...[...store.earnings().values()].map(({ checkedAt }) => checkedAt),
      )
      if (now - lastMood >= MOOD_EVERY_MS) await this.#readMood(now)
      else if (now - lastEarnings >= EARNINGS_EVERY_MS) await this.#readEarnings(now)
    } finally {
      this.#isBusy = false
    }
  }
  async #readMood(now: number) {
    this.#moodAt = now
    const mood = await (this.#deps.mood ?? readMood)(now)
    const isEmpty = mood.fearGreed === null && mood.btcSharePct === null && !mood.watched.length
    if (isEmpty) this.#moodAt = now - MOOD_EVERY_MS + RETRY_MS
    else this.#deps.store.saveMood(mood)
  }
  async #readEarnings(now: number) {
    this.#earningsAt = now - EARNINGS_EVERY_MS + RETRY_MS
    for (const earnings of await (this.#deps.earnings ?? readEarnings)(now))
      this.#deps.store.saveEarnings(earnings)
    this.#earningsAt = now
  }
}

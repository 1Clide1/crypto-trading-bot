import { LOOK_HOURS, isLookReason } from '../shared/looks.ts'
import type { LookReason, LookResult } from '../shared/looks.ts'
import type { Candidate, Rejection, Settings } from '../shared/types.ts'
import { whatWeThinkOf } from './engine/funnel.ts'
import type { Store } from './store.ts'

const HOUR = 60 * 60_000
const AGAIN_MS = 6 * HOUR
const SETTLE_EVERY_MS = 2 * 60_000
const JUST_BOUGHT_MS = 10 * 60_000

interface LookDeps {
  store: Pick<Store, 'saveLook' | 'looksSince' | 'settleLooks' | 'health'>
  settings: () => Settings
  now?: () => number
}

/**
 * Writes down what the desk thinks of every coin in the lists, wanted or not. The price log then
 * follows each one for a few hours, which shows whether passing it over was right. It only
 * measures: no rule gets looser because of it.
 */
export class CoinLooks {
  results: LookResult[] = []
  #deps: LookDeps
  /** When each coin was last looked at, for each reason. */
  #lookedAt = new Map<string, { mint: string; at: number }>()
  #known = new Map<string, Pick<Candidate, 'symbol' | 'priceUsd'>>()
  #hasHistory = false
  #settledAt = 0
  #isBusy = false
  constructor(deps: LookDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  /** Coins whose price is still needed, also after they left the lists. */
  get following(): Set<string> {
    const since = this.#now() - LOOK_HOURS * HOUR
    return new Set(
      [...this.#lookedAt.values()].flatMap(({ mint, at }) => (at >= since ? mint : [])),
    )
  }

  note(coins: Candidate[]) {
    if (!this.#hasHistory) return
    const settings = this.#deps.settings()
    this.#known = new Map(coins.map((coin) => [coin.mint, coin]))
    for (const coin of coins) {
      const reason = whatWeThinkOf(coin, settings, this.#now())
      if (reason) this.#add(coin.mint, reason)
      // Follows the price from when the app saw the buy, which is what a copier would have paid.
      if (coin.wallets && this.#now() - coin.wallets.lastBuyAt < JUST_BOUGHT_MS)
        this.#add(coin.mint, 'wallets')
    }
  }
  /** A no that needed more than the lists: the safety report, or the models. */
  turnedDown({ mint, check }: Pick<Rejection, 'mint' | 'check'>) {
    if (this.#hasHistory && isLookReason(check)) this.#add(mint, check)
  }
  /** Follows a coin that models are compared on. False when that was done shortly before. */
  startTrial({ mint, symbol, priceUsd }: Candidate, at: number): boolean {
    if (!this.#hasHistory) return false
    this.#known.set(mint, { symbol, priceUsd })
    return this.#add(mint, 'trial', at)
  }
  #add(mint: string, reason: LookReason, at = this.#now()): boolean {
    const coin = this.#known.get(mint)
    const key = `${reason}:${mint}`
    if (!coin || at - (this.#lookedAt.get(key)?.at ?? 0) < AGAIN_MS) return false
    this.#lookedAt.set(key, { mint, at })
    this.#deps.store.saveLook({ mint, symbol: coin.symbol, at, reason, priceUsd: coin.priceUsd })
    return true
  }

  async work(): Promise<void> {
    const now = this.#now()
    const { store } = this.#deps
    if (this.#isBusy || !store.health.isUp || now - this.#settledAt < SETTLE_EVERY_MS) return
    this.#isBusy = true
    try {
      if (!this.#hasHistory)
        for (const { mint, reason, at } of await store.looksSince(now - AGAIN_MS))
          this.#lookedAt.set(`${reason}:${mint}`, { mint, at })
      this.#hasHistory = true
      for (const [key, { at }] of this.#lookedAt)
        if (now - at >= AGAIN_MS) this.#lookedAt.delete(key)
      this.results = await store.settleLooks(now)
      this.#settledAt = now
    } finally {
      this.#isBusy = false
    }
  }
}

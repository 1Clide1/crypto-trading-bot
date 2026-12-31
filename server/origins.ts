import { isAddress } from '@solana/kit'
import { MIN_MCAP_USD } from '../shared/coinRules.ts'
import type { Candidate, CoinOrigin } from '../shared/types.ts'
import { MOST_FEES, confirmOrigin, transferFeesBps } from './engine/origin.ts'
import type { Store } from './store.ts'

/** Free Solana servers allow little, and prices and stops come first. */
const EVERY_MS = 12_000
const DAY_MS = 24 * 60 * 60_000
/** After no answer, others go first for a while. */
const RETRY_MS = 5 * 60_000
const FULL_PERCENT = 100
/** The earliest time a record may hold: it was not checked yet. */
const NEVER = Date.UTC(2024, 0, 1)

interface OriginDeps {
  store: Pick<Store, 'origins' | 'saveOrigin'>
  confirm?: typeof confirmOrigin
  readFees?: (mints: string[]) => Promise<Map<string, number | null>>
  now?: () => number
}

/**
 * Finds out where coins without a launchpad label were created, and what every coin takes from a
 * transfer. Where it was created never changes, so it is confirmed once. The fee can change, so it
 * is read again every day. Until both are known the coin is not bought.
 */
export class Origins {
  #deps: OriginDeps
  /** Coins to look up, with their symbol. */
  #waiting = new Map<string, string>()
  #needsFee = new Map<string, string>()
  /** Not before this time. */
  #confirmAgainAt = new Map<string, number>()
  #feeAgainAt = new Map<string, number>()
  /** Smaller after a failure, until the one coin that Solana refuses is asked about alone. */
  #feesAtOnce = MOST_FEES
  #askedAt = 0
  #isBusy = false
  constructor(deps: OriginDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  /** Fills in what is known, and remembers which coins still have to be looked up. */
  fill(coins: Candidate[]): Candidate[] {
    const now = this.#now()
    const known = this.#deps.store.origins()
    return coins.map((coin) => {
      const origin = known.get(coin.mint)
      const launchpadId = origin?.launchpadId ?? coin.launchpadId
      if (coin.mcapUsd >= MIN_MCAP_USD && isAddress(coin.mint)) {
        if (now >= (this.#feeAgainAt.get(coin.mint) ?? 0))
          this.#needsFee.set(coin.mint, coin.symbol)
        const isDue = !origin || now - origin.checkedAt >= DAY_MS
        if (launchpadId === null && isDue && now >= (this.#confirmAgainAt.get(coin.mint) ?? 0))
          this.#waiting.set(coin.mint, coin.symbol)
      }
      return { ...coin, launchpadId, transferFeePct: origin?.transferFeePct ?? null }
    })
  }

  get waiting(): number {
    return this.#waiting.size
  }

  /** Asks Solana one question, when it is time for the next. */
  async work(): Promise<void> {
    if (this.#isBusy || this.#now() - this.#askedAt < EVERY_MS) return
    if (!this.#needsFee.size && !this.#waiting.size) return
    this.#isBusy = true
    this.#askedAt = this.#now()
    try {
      // One question covers all fees, so it goes first.
      if (this.#needsFee.size) await this.#readFees()
      else await this.#confirmNext()
    } finally {
      this.#isBusy = false
    }
  }

  async #readFees() {
    const asked = [...this.#needsFee].slice(0, this.#feesAtOnce)
    for (const [mint] of asked) {
      this.#needsFee.delete(mint)
      this.#feeAgainAt.set(mint, this.#now() + RETRY_MS)
    }
    const read = this.#deps.readFees ?? transferFeesBps
    const fees = await read(asked.map(([mint]) => mint)).catch((error: unknown) => {
      this.#feesAtOnce = Math.max(1, Math.ceil(asked.length / 2))
      if (asked.length > 1)
        for (const [mint, symbol] of asked) {
          this.#feeAgainAt.delete(mint)
          this.#needsFee.set(mint, symbol)
        }
      throw error
    })
    this.#feesAtOnce = Math.min(MOST_FEES, this.#feesAtOnce * 2)
    for (const [mint, symbol] of asked) {
      const feeBps = fees.get(mint) ?? null
      if (feeBps === null) continue
      this.#feeAgainAt.set(mint, this.#now() + DAY_MS)
      this.#save(mint, symbol, { transferFeePct: feeBps / FULL_PERCENT })
    }
  }

  async #confirmNext() {
    const [next] = this.#waiting
    if (!next) return
    const [mint, symbol] = next
    this.#waiting.delete(mint)
    this.#confirmAgainAt.set(mint, this.#now() + RETRY_MS)
    const { launchpadId, transferFeeBps } = await (this.#deps.confirm ?? confirmOrigin)(mint)
    this.#confirmAgainAt.set(mint, this.#now() + DAY_MS)
    this.#save(mint, symbol, {
      launchpadId,
      ...(transferFeeBps === null ? {} : { transferFeePct: transferFeeBps / FULL_PERCENT }),
    })
  }

  #save(mint: string, symbol: string, found: Partial<CoinOrigin>) {
    const before = this.#deps.store.origins().get(mint)
    this.#deps.store.saveOrigin({
      ...{ mint, symbol, launchpadId: null, transferFeePct: null },
      ...before,
      ...found,
      // Reading only the fee says nothing about where the coin was created.
      checkedAt: 'launchpadId' in found ? this.#now() : (before?.checkedAt ?? NEVER),
    })
  }
}

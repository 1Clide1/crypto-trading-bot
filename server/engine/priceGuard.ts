import type { PriceTick } from '../../shared/types.ts'

/** A price this many times higher or lower than the last one has to be confirmed. */
export const JUMP = 2
/** Prices count as the same when neither is more than this many times the other. */
export const AGREE = 1.35
/** Two low readings confirm a fall when they come this close together. */
const FALL_MS = 60_000
/** Two callers asking at the same moment get the same reading, which proves nothing more. */
const APART_MS = 1_500
/** A rise nobody else can confirm has to last this long, over this many readings. */
const RISE_MS = 60_000
const RISE_READINGS = 5

interface Doubt {
  isFall: boolean
  priceUsd: number
  firstAt: number
  lastAt: number
  readings: number
}

export const apart = (left: number, right: number) => Math.max(left / right, right / left)

/**
 * Keeps one wrong reading from becoming a profit. A source once reported a coin at thousands of
 * times its price for a moment. A wrong loss is less harmful than a missed crash, so falls are
 * believed quickly and rises only when a second source agrees.
 */
export class PriceGuard {
  #trusted = new Map<string, number>()
  #doubts = new Map<string, Doubt>()
  /** Told about each price that was not believed. */
  onRefused: (tick: PriceTick, last: number | null) => void = () => {}

  /** Starts from a price that is already known, so the first reading has something to compare with. */
  remember(mint: string, priceUsd: number) {
    if (!this.#trusted.has(mint)) this.#trusted.set(mint, priceUsd)
  }

  /** False when the second source should be asked: a sudden jump, or a coin seen for the first time. */
  isPlausible({ mint, priceUsd }: PriceTick): boolean {
    const last = this.#trusted.get(mint)
    return last !== undefined && apart(priceUsd, last) < JUMP
  }

  /** True when the price may be used. `second` is what the other source says, if it knows. */
  accept(tick: PriceTick, now: number, second?: PriceTick): boolean {
    const isGood = this.isPlausible(tick) || this.#isConfirmed(tick, now, second)
    if (isGood) {
      this.#trusted.set(tick.mint, tick.priceUsd)
      this.#doubts.delete(tick.mint)
    } else this.onRefused(tick, this.#trusted.get(tick.mint) ?? null)
    return isGood
  }

  #isConfirmed({ mint, priceUsd }: PriceTick, now: number, second?: PriceTick): boolean {
    if (second && apart(priceUsd, second.priceUsd) <= AGREE) return true
    const last = this.#trusted.get(mint)
    if (last === undefined) return second === undefined
    const isFall = priceUsd < last
    const before = this.#doubts.get(mint)
    const isSame =
      before?.isFall === isFall && (isFall || apart(priceUsd, before.priceUsd) <= AGREE)
    // The same reading, seen by a second caller, is still one reading.
    if (isSame && now - before.lastAt < APART_MS) return false
    const doubt: Doubt = {
      isFall,
      priceUsd,
      lastAt: now,
      firstAt: isSame ? before.firstAt : now,
      readings: isSame ? before.readings + 1 : 1,
    }
    this.#doubts.set(mint, doubt)
    // A coin being drained is lower at every reading, so falls do not have to agree with each other.
    if (isFall) return isSame && now - before.lastAt <= FALL_MS
    return !second && doubt.readings >= RISE_READINGS && now - doubt.firstAt >= RISE_MS
  }

  clear() {
    this.#trusted.clear()
    this.#doubts.clear()
  }
}

/** Shared, so every part of the app compares with the same last price. */
export const priceGuard = new PriceGuard()

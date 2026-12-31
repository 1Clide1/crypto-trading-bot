import type { PriceTick } from '../../shared/types.ts'

/** A price this many times higher or lower than the last one has to be confirmed. */
export const JUMP = 2
/** Prices count as the same when neither is more than this many times the other. */
const AGREE = 1.35
/** After this long a coin may really be anywhere, so there is nothing to compare with. */
const COMPARE_MS = 10 * 60_000
/** Without a second source, a new level has to hold for this long and this many readings. */
const HOLD_MS = 9_000
const HOLD_READINGS = 4

interface Level {
  priceUsd: number
  firstAt: number
  readings: number
}

const apart = (left: number, right: number) => Math.max(left / right, right / left)

/**
 * Keeps one wrong reading from becoming a profit or a sale. A source once reported a coin at
 * thousands of times its price for a moment. Real crashes pass as soon as they are confirmed.
 */
export class PriceGuard {
  #trusted = new Map<string, { priceUsd: number; seenAt: number }>()
  #doubted = new Map<string, Level>()

  isPlausible({ mint, priceUsd }: PriceTick, now: number): boolean {
    const last = this.#trusted.get(mint)
    return !last || now - last.seenAt > COMPARE_MS || apart(priceUsd, last.priceUsd) < JUMP
  }

  /** True when the price may be used. `second` is what another source says, when it was asked. */
  accept(tick: PriceTick, now: number, second?: PriceTick): boolean {
    const { mint, priceUsd } = tick
    const isGood =
      this.isPlausible(tick, now) ||
      (second !== undefined && apart(priceUsd, second.priceUsd) <= AGREE) ||
      this.#hasHeld(tick, now)
    if (isGood) {
      this.#trusted.set(mint, { priceUsd, seenAt: now })
      this.#doubted.delete(mint)
    }
    return isGood
  }

  #hasHeld({ mint, priceUsd }: PriceTick, now: number): boolean {
    const before = this.#doubted.get(mint)
    const level =
      before && apart(priceUsd, before.priceUsd) <= AGREE
        ? { ...before, readings: before.readings + 1 }
        : { priceUsd, firstAt: now, readings: 1 }
    this.#doubted.set(mint, level)
    return level.readings >= HOLD_READINGS && now - level.firstAt >= HOLD_MS
  }

  clear() {
    this.#trusted.clear()
    this.#doubted.clear()
  }
}

/** Shared, so every part of the app compares with the same last price. */
export const priceGuard = new PriceGuard()

import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  STALE_MS,
  WRITE_OFF_MS,
  buy,
  exit,
  mark,
  sell,
  withoutPrice,
} from '../../server/engine/paper.ts'
import { STRATEGIES, cappedStopPct } from '../../server/engine/strategies.ts'
import type { ExitReason, Position, PriceTick, Settings } from '../../shared/types.ts'
import { candidate } from '../engine/helpers.ts'
import { between, holds } from './check.ts'
import { START, orders } from './inputs.ts'

const EVERY_MS = 3_000
type Reading = { ratio: number; lateMs: number } | null
/** A price relative to the entry, or nothing. Prices can come late, repeated or out of order. */
const readings: fc.Arbitrary<Reading[]> = fc.array(
  fc.oneof(
    { weight: 6, arbitrary: between(0.85, 1.3).map((ratio) => ({ ratio, lateMs: 0 })) },
    { weight: 1, arbitrary: between(0.0001, 20).map((ratio) => ({ ratio, lateMs: 0 })) },
    { weight: 1, arbitrary: fc.record({ ratio: between(0.5, 2), lateMs: fc.nat(120_000) }) },
    { weight: 1, arbitrary: fc.constant(null) },
  ),
  { minLength: 1, maxLength: 60 },
)
/** Neither a stop nor a target, so only the time limit can end the trade. */
const calm: fc.Arbitrary<Reading[]> = fc.array(
  between(0.99, 1.01).map((ratio) => ({ ratio, lateMs: 0 })),
  { minLength: 100, maxLength: 120 },
)
const walks = fc.record({
  order: orders,
  path: fc.oneof({ weight: 6, arbitrary: readings }, { weight: 1, arbitrary: calm }),
  everyMs: fc.oneof(fc.integer({ min: EVERY_MS, max: 70_000 }), fc.constant(55_000)),
})

interface Step {
  before: Position
  marked: Position
  tick: PriceTick | null
  now: number
  reason: ExitReason | null
  closed: boolean
}
/** The desk's price loop, without the desk: mark, ask for an exit, sell. */
function walk({
  order,
  path,
  everyMs,
}: typeof walks extends fc.Arbitrary<infer Walk> ? Walk : never) {
  const { settings, strategy, priceUsd, liquidityUsd, sizeUsd } = order
  const { position } = buy({
    strategy,
    candidate: candidate({ priceUsd, liquidityUsd }),
    sizeUsd,
    confidence: 0.7,
    decisionId: null,
    settings,
    now: START,
    id: 'p',
  })
  const steps = path.reduce<Step[]>((done, reading, index) => {
    const before = done.at(-1)?.closed ? null : (done.at(-1)?.marked ?? position)
    if (!before) return done
    const now = START + (index + 1) * everyMs
    const tick = reading && {
      mint: position.mint,
      priceUsd: position.entryPrice * reading.ratio,
      liquidityUsd: null,
      at: now - reading.lateMs,
    }
    const marked = tick ? mark(before, tick) : before
    const decision = exit(marked, settings, now)
    const sale = decision && sell(marked, decision, settings, now)
    return [
      ...done,
      {
        before,
        marked: sale?.position ?? marked,
        tick,
        now,
        reason: decision?.reason ?? null,
        closed: Boolean(sale?.trade),
      },
    ]
  }, [])
  return { steps, settings, position }
}
const stopPriceOf = (position: Position, settings: Settings) =>
  position.entryPrice * (1 - cappedStopPct(position.strategy, settings) / 100)

describe('exits', () => {
  it('a stop is never wider than the settings or the strategy allow', () =>
    holds(orders, ({ strategy, settings }) => {
      const stopPct = cappedStopPct(strategy, settings)
      expect(stopPct).toBeLessThanOrEqual(settings.hardStopPct)
      expect(stopPct).toBeLessThanOrEqual(
        STRATEGIES.find(({ id }) => id === strategy)!.exit.stopPct,
      )
    }))
  it('always sells everything on the first new price at or below the stop', () =>
    holds(walks, (input) => {
      const { steps, settings, position } = walk(input)
      const stopPrice = stopPriceOf(position, settings)
      for (const { tick, before, closed, marked, now } of steps) {
        if (!tick || tick.at < before.lastPriceAt || tick.priceUsd > stopPrice) continue
        // A price that is a minute old on arrival is not one it could still sell at.
        if (now - tick.at >= STALE_MS) continue
        expect(closed).toBe(true)
        expect(marked.tokensRemaining).toBe(0)
      }
    }))
  it('never reports a stop while the price is above it', () =>
    holds(walks, (input) => {
      const { steps, settings, position } = walk(input)
      for (const { reason, marked } of steps)
        if (reason === 'stop')
          expect(marked.lastPrice).toBeLessThanOrEqual(stopPriceOf(position, settings) * (1 + 1e-8))
    }))
  it('never goes back to an older price', () =>
    holds(walks, (input) => {
      for (const { before, marked } of walk(input).steps)
        expect(marked.lastPriceAt).toBeGreaterThanOrEqual(before.lastPriceAt)
    }))
  it('takes each target once, and at most one per price', () =>
    holds(walks, (input) => {
      for (const { before, marked, reason } of walk(input).steps)
        expect(marked.takeProfitsHit - before.takeProfitsHit).toBe(reason === 'take-profit' ? 1 : 0)
    }))
  it('never stays open past its time limit while it has a price', () =>
    holds(walks, (input) => {
      const { steps, position } = walk(input)
      const { maxHoldMinutes } = STRATEGIES.find(({ id }) => id === position.strategy)!.exit
      for (const { marked, now, closed, reason } of steps) {
        if (closed || now - marked.lastPriceAt >= STALE_MS) continue
        // A target that is hit at that moment sells its slice first; the rest goes 3 seconds later.
        if (reason === null) expect(now - marked.openedAt).toBeLessThan(maxHoldMinutes * 60_000)
      }
    }))
  it('never sells at a price older than a minute, and writes a coin off only after a day', () =>
    holds(walks, (input) => {
      const { steps, settings } = walk(input)
      for (const { marked, now, reason } of steps)
        if (reason !== null) expect(now - marked.lastPriceAt).toBeLessThan(STALE_MS)
      const last = steps.at(-1)!
      if (last.closed) return
      const later = last.marked.lastPriceAt + 3 * WRITE_OFF_MS
      const silentFor = (ms: number) => exit(withoutPrice(last.marked, ms), settings, later)
      expect(silentFor(STALE_MS)).toBeNull()
      expect(silentFor(WRITE_OFF_MS - 1)).toBeNull()
      const end = silentFor(WRITE_OFF_MS)!
      expect(sell(last.marked, end, settings, last.now).fill.netUsd).toBe(0)
    }))
  it('a closed position is never sold again', () =>
    holds(walks, (input) => {
      const { steps, settings } = walk(input)
      const last = steps.at(-1)!
      if (!last.closed) return
      expect(exit(last.marked, settings, last.now + 1e9)).toBeNull()
      const again = sell(last.marked, { sellFraction: 1, reason: 'stop', detail: '' }, settings, 0)
      expect(again.trade).toBeNull()
      expect(again.fill.netUsd).toBe(0)
    }))
})

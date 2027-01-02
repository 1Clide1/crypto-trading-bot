import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { recentMovePct } from '../../shared/coinRules.ts'
import type { Window } from '../../shared/types.ts'
import { between, holds } from './check.ts'

const windowOf = (priceChangePct: number | null): Window => ({
  priceChangePct,
  buyVolumeUsd: 0,
  sellVolumeUsd: 0,
  buys: 0,
  sells: 0,
  traders: 0,
  holderChangePct: null,
})

const maybeChange = fc.option(between(-99, 500), { nil: null, freq: 4 })

describe('recentMovePct', () => {
  it('stays null when all windows are unknown, ignores direction, and scales each window honestly', async () => {
    const seen = { allNull: 0, h1Led: 0, h6Led: 0, h24Led: 0, negative: 0 }
    await holds(
      fc.record({
        h1: maybeChange,
        h6: maybeChange,
        h24: maybeChange,
      }),
      ({ h1, h6, h24 }) => {
        const coin = { h1: windowOf(h1), h6: windowOf(h6), h24: windowOf(h24) }
        const move = recentMovePct(coin)
        if (h1 === null && h6 === null && h24 === null) {
          seen.allNull++
          expect(move).toBeNull()
          return
        }
        const scaled = [
          h1 === null ? null : Math.abs(h1),
          h6 === null ? null : Math.abs(h6) / 2.5,
          h24 === null ? null : Math.abs(h24) / 5,
        ]
        const expected = Math.max(...scaled.filter((value): value is number => value !== null))
        expect(move).toBeCloseTo(expected, 12)
        expect(move!).toBeGreaterThanOrEqual(0)

        // Flipping signs never changes the measured size of a move.
        const flipped = recentMovePct({
          h1: windowOf(h1 === null ? null : -h1),
          h6: windowOf(h6 === null ? null : -h6),
          h24: windowOf(h24 === null ? null : -h24),
        })
        expect(flipped).toBeCloseTo(move!, 12)

        if ((h1 ?? 0) < 0 || (h6 ?? 0) < 0 || (h24 ?? 0) < 0) seen.negative++
        if (scaled[0] === expected) seen.h1Led++
        if (scaled[1] === expected) seen.h6Led++
        if (scaled[2] === expected) seen.h24Led++
      },
      400,
    )
    expect(seen.allNull).toBeGreaterThan(2)
    expect(seen.negative).toBeGreaterThan(30)
    expect(seen.h1Led).toBeGreaterThan(30)
    expect(seen.h6Led).toBeGreaterThan(30)
    expect(seen.h24Led).toBeGreaterThan(30)
  })
})

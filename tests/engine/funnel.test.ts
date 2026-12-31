import { describe, expect, it } from 'vitest'
import { factCheck, funnel } from '../../server/engine/funnel.ts'
import { scoreCandidate } from '../../server/engine/score.ts'
import { signalsFor } from '../../server/engine/strategies.ts'
import { candidate, settings, win } from './helpers.ts'

describe('funnel and signals', () => {
  it('skips benched mints silently', () => {
    const coin = candidate()
    const result = funnel([coin], settings, new Set([coin.mint]), Date.now())
    expect(result.survivors).toHaveLength(0)
    expect(result.rejections).toHaveLength(0)
  })

  it('rejects low mcap before scoring', () => {
    const coin = candidate({ mcapUsd: 1000 })
    const result = funnel([coin], settings, new Set(), Date.now())
    expect(result.rejections[0]?.check).toBe('min-mcap')
    expect(result.rejections[0]?.stage).toBe('free')
  })

  it('emits a scalp signal on a fast 5m rise with buy flow', () => {
    const coin = candidate({
      m5: win({ priceChangePct: 5, buyVolumeUsd: 3000, sellVolumeUsd: 1000 }),
      h1: win({ priceChangePct: 2 }),
    })
    const scalp = signalsFor(coin).find((signal) => signal.strategy === 'scalp')
    expect(scalp?.enter).toBe(true)
  })

  it('emits a pullback signal on a dip inside an uptrend', () => {
    const coin = candidate({
      m5: win({ priceChangePct: -3 }),
      h1: win({ priceChangePct: 8 }),
      h6: win({ priceChangePct: 4 }),
    })
    const pb = signalsFor(coin).find((signal) => signal.strategy === 'pullback')
    expect(pb?.enter).toBe(true)
  })

  it('lets unknown authorities through the pre-enrich funnel', () => {
    const coin = candidate({ mintAuthorityDisabled: null, freezeAuthorityDisabled: null })
    const result = funnel([coin], { ...settings, minScore: 0 }, new Set(), Date.now())
    expect(result.survivors).toHaveLength(1)
  })

  it('vetoes a known-enabled mint authority before enrich', () => {
    const coin = candidate({ mintAuthorityDisabled: false })
    const result = funnel([coin], { ...settings, minScore: 0 }, new Set(), Date.now())
    expect(result.rejections[0]?.check).toBe('mint-authority')
  })

  it('benches min-score and no-entry for at most 1 minute', () => {
    const low = candidate({
      organicScore: 0,
      holderCount: 1,
      m5: win({ priceChangePct: -1, buyVolumeUsd: 1, sellVolumeUsd: 9 }),
      h1: win({ priceChangePct: -2 }),
    })
    const scored = funnel([low], settings, new Set(), Date.now())
    const scoreRej = scored.rejections.find(
      (x) => x.check === 'min-score' || x.check === 'no-entry',
    )
    expect(scoreRej?.benchMinutes).toBeLessThanOrEqual(1)
  })

  it('emits a runner signal when momentum is held', () => {
    const coin = candidate({
      m5: win({ priceChangePct: 1 }),
      h1: win({ priceChangePct: 10 }),
      h6: win({ priceChangePct: 20 }),
    })
    const run = signalsFor(coin).find((signal) => signal.strategy === 'runner')
    expect(run?.enter).toBe(true)
  })
  it('buys a sharp fall, but not a collapse', () => {
    const rebound = (m5: number, h1: number) =>
      signalsFor(
        candidate({ m5: win({ priceChangePct: m5 }), h1: win({ priceChangePct: h1 }) }),
      ).find(({ strategy }) => strategy === 'rebound')!.enter
    expect([rebound(-6, 0), rebound(1, -18), rebound(-2, -5), rebound(-40, -60)]).toEqual([
      true,
      true,
      false,
      false,
    ])
  })
  it('does not take quality points from a dip for falling', () => {
    const at = (m5: number) =>
      scoreCandidate(
        candidate({ m5: win({ priceChangePct: m5 }), h1: win({ priceChangePct: 10 }) }),
        settings,
      )
    expect(at(-3).parts.map(({ key }) => key)).not.toContain('momentum')
    expect(at(0).parts.map(({ key }) => key)).toContain('momentum')
    expect(at(-3).total).toBeGreaterThan(at(0).total)
  })
  it('turns down a coin when linked wallets hold too much, and only then', () => {
    const check = (bundledPct: number | null) =>
      factCheck(candidate({ bundledPct }), { ...settings, maxBundledPct: 25 }, 0)?.check
    expect(check(54)).toBe('bundled')
    expect(check(25)).toBeUndefined()
    expect(check(null)).toBe('bundled')
  })
})

import { describe, expect, it } from 'vitest'
import { funnel } from '../../server/engine/funnel.ts'
import { signalsFor } from '../../server/engine/strategies.ts'
import { candidate, settings, win } from './helpers.ts'

describe('funnel and signals', () => {
  it('skips benched mints silently', () => {
    const c = candidate()
    const r = funnel([c], settings, new Set([c.mint]), Date.now())
    expect(r.survivors).toHaveLength(0)
    expect(r.rejections).toHaveLength(0)
  })

  it('rejects low mcap before scoring', () => {
    const c = candidate({ mcapUsd: 1000 })
    const r = funnel([c], settings, new Set(), Date.now())
    expect(r.rejections[0]?.check).toBe('min-mcap')
    expect(r.rejections[0]?.stage).toBe('free')
  })

  it('emits a scalp signal on a fast 5m rise with buy flow', () => {
    const c = candidate({
      m5: win({ priceChangePct: 5, buyVolumeUsd: 3000, sellVolumeUsd: 1000 }),
      h1: win({ priceChangePct: 2 }),
    })
    const scalp = signalsFor(c).find((s) => s.strategy === 'scalp')
    expect(scalp?.enter).toBe(true)
  })

  it('emits a pullback signal on a dip inside an uptrend', () => {
    const c = candidate({
      m5: win({ priceChangePct: -3 }),
      h1: win({ priceChangePct: 8 }),
      h6: win({ priceChangePct: 4 }),
    })
    const pb = signalsFor(c).find((s) => s.strategy === 'pullback')
    expect(pb?.enter).toBe(true)
  })

  it('emits a runner signal when momentum is held', () => {
    const c = candidate({
      m5: win({ priceChangePct: 1 }),
      h1: win({ priceChangePct: 10 }),
      h6: win({ priceChangePct: 20 }),
    })
    const run = signalsFor(c).find((s) => s.strategy === 'runner')
    expect(run?.enter).toBe(true)
  })
})

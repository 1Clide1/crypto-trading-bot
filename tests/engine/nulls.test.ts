import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyRugcheck, mapJupiterList, mapJupiterToken, mapPriceResponse, mapWindow } from '../../server/engine/map.ts'
import { scoreCandidate } from '../../server/engine/score.ts'
import { factCheck } from '../../server/engine/funnel.ts'
import { candidate, settings } from './helpers.ts'

const fixtures = path.resolve('tests/engine/fixtures')

function load(name: string): unknown {
  return JSON.parse(readFileSync(path.join(fixtures, name), 'utf8')) as unknown
}

describe('null handling and recorded fixtures', () => {
  it('maps missing window fields to null, not zero, for percent changes', () => {
    const w = mapWindow({ buyVolume: 10, numBuys: 2 })
    expect(w.priceChangePct).toBeNull()
    expect(w.holderChangePct).toBeNull()
    expect(w.sellVolumeUsd).toBe(0)
  })

  it('maps a missing stats object to a null-change window', () => {
    const w = mapWindow(undefined)
    expect(w.priceChangePct).toBeNull()
    expect(w.holderChangePct).toBeNull()
  })

  it('maps recorded Jupiter rows and drops excluded tokens', () => {
    const rows = load('jup-toptrending-5m.json')
    const mapped = mapJupiterList(rows, 1_700_000_000_000)
    expect(mapped.length).toBeGreaterThan(0)
    expect(mapped.every((c) => c.bundlerPct === null)).toBe(true)
    expect(mapped.some((c) => c.symbol === 'cbBTC' || c.symbol === 'GLDx' || c.symbol === 'GOOGLx')).toBe(false)
    const bonk = mapped.find((c) => c.symbol === 'Bonk')
    expect(bonk).toBeTruthy()
    expect(bonk!.m5.priceChangePct).not.toBeNull()
    expect(Math.abs(bonk!.m5.priceChangePct!)).toBeLessThan(50)
  })

  it('keeps missing audit flags as null', () => {
    const raw = {
      id: 'MintMissing1111111111111111111111111111111',
      symbol: 'MISS',
      name: 'Missing Fields',
      usdPrice: 1,
      mcap: 2_000_000,
      liquidity: 100_000,
      stats5m: { priceChange: 4, buyVolume: 10, sellVolume: 5, numBuys: 2, numSells: 1, numTraders: 2 },
      audit: { topHoldersPercentage: 12 },
    }
    const c = mapJupiterToken(raw, Date.now())
    expect(c).not.toBeNull()
    expect(c!.mintAuthorityDisabled).toBeNull()
    expect(c!.freezeAuthorityDisabled).toBeNull()
    expect(c!.devPct).toBeNull()
    expect(c!.holderCount).toBeNull()
    expect(c!.organicScore).toBeNull()
    expect(c!.m5.holderChangePct).toBeNull()
    expect(c!.bundlerPct).toBeNull()
  })

  it('never fills bundlerPct from RugCheck insiders', () => {
    const c = candidate({ bundlerPct: null, insiderWallets: null })
    const enriched = applyRugcheck(c, load('rugcheck-2027.json'))
    expect(enriched.bundlerPct).toBeNull()
    expect(enriched.insiderWallets).toBe(2499)
    expect(enriched.lpLockedPct).toBe(100)
    expect(enriched.pairAddress).toBeTruthy()
  })

  it('maps recorded Jupiter prices and leaves omitted mints out', () => {
    const ticks = mapPriceResponse(load('jup-price-v3.json'), 123)
    expect(ticks.length).toBe(2)
    expect(ticks.every((t) => t.priceUsd > 0)).toBe(true)
    expect(ticks.every((t) => t.liquidityUsd !== null)).toBe(true)
  })

  it('explains unknown bundler share and does not treat it as a fact veto', () => {
    const c = candidate({ bundlerPct: null })
    const score = scoreCandidate(c, settings)
    const bund = score.parts.find((p) => p.key === 'bundler')
    expect(bund?.detail).toMatch(/unknown/)
    expect(bund!.points).toBeLessThan(bund!.max)
    expect(factCheck(c, settings, Date.now())).toBeNull()
  })

  it('treats unknown authorities as a fact failure, not as fine', () => {
    const c = candidate({ mintAuthorityDisabled: null })
    const rej = factCheck(c, settings, Date.now())
    expect(rej?.check).toBe('mint-authority')
  })
})

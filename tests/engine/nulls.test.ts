import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyRugcheck,
  mapJupiterList,
  mapJupiterToken,
  mapPriceResponse,
  mapWindow,
} from '../../server/engine/map.ts'
import { knowableScore, scoreCandidate } from '../../server/engine/score.ts'
import { factCheck } from '../../server/engine/funnel.ts'
import { candidate, settings } from './helpers.ts'

const fixtures = path.resolve('tests/engine/fixtures')

function load(name: string): unknown {
  return JSON.parse(readFileSync(path.join(fixtures, name), 'utf8')) as unknown
}

describe('null handling and recorded fixtures', () => {
  it('maps missing window fields to null, not zero, for percent changes', () => {
    const window = mapWindow({ buyVolume: 10, numBuys: 2 })
    expect(window.priceChangePct).toBeNull()
    expect(window.holderChangePct).toBeNull()
    expect(window.sellVolumeUsd).toBe(0)
  })

  it('maps a missing stats object to a null-change window', () => {
    const window = mapWindow(undefined)
    expect(window.priceChangePct).toBeNull()
    expect(window.holderChangePct).toBeNull()
  })

  it('maps recorded Jupiter rows and drops excluded tokens', () => {
    const rows = load('jup-toptrending-5m.json')
    const mapped = mapJupiterList(rows, 1_700_000_000_000)
    expect(mapped.length).toBeGreaterThan(0)
    expect(mapped.every((coin) => coin.bundlerPct === null)).toBe(true)
    expect(
      mapped.some(
        (coin) => coin.symbol === 'cbBTC' || coin.symbol === 'GLDx' || coin.symbol === 'GOOGLx',
      ),
    ).toBe(false)
    const bonk = mapped.find((coin) => coin.symbol === 'Bonk')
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
      stats5m: {
        priceChange: 4,
        buyVolume: 10,
        sellVolume: 5,
        numBuys: 2,
        numSells: 1,
        numTraders: 2,
      },
      audit: { topHoldersPercentage: 12 },
    }
    const coin = mapJupiterToken(raw, Date.now())
    expect(coin).not.toBeNull()
    expect(coin!.mintAuthorityDisabled).toBeNull()
    expect(coin!.freezeAuthorityDisabled).toBeNull()
    expect(coin!.devPct).toBeNull()
    expect(coin!.holderCount).toBeNull()
    expect(coin!.organicScore).toBeNull()
    expect(coin!.m5.holderChangePct).toBeNull()
    expect(coin!.bundlerPct).toBeNull()
  })

  it('never fills bundlerPct from RugCheck insiders', () => {
    const coin = candidate({ bundlerPct: null, insiderWallets: null })
    const enriched = applyRugcheck(coin, load('rugcheck-2027.json'))
    expect(enriched.bundlerPct).toBeNull()
    expect(enriched.insiderWallets).toBe(2499)
    expect(enriched.lpLockedPct).toBe(100)
    expect(enriched.pairAddress).toBeTruthy()
  })

  it('maps recorded Jupiter prices and leaves omitted mints out', () => {
    const ticks = mapPriceResponse(load('jup-price-v3.json'), 123)
    expect(ticks.length).toBe(2)
    expect(ticks.every((tick) => tick.priceUsd > 0)).toBe(true)
    expect(ticks.every((tick) => tick.liquidityUsd !== null)).toBe(true)
  })

  it('explains unknown bundler share and does not treat it as a fact veto', () => {
    const coin = candidate({ bundlerPct: null })
    const score = scoreCandidate(coin, settings)
    const bund = score.parts.find((part) => part.key === 'bundler')
    expect(bund?.detail).toMatch(/unknown/)
    expect(bund!.points).toBeLessThan(bund!.max)
    expect(factCheck(coin, settings, Date.now())).toBeNull()
    expect(knowableScore(coin, score)).toBeGreaterThan(score.total)
  })

  it('scores a $5M coin above a $1M coin on the log mcap scale', () => {
    const low = scoreCandidate(candidate({ mcapUsd: 1_000_000 }), settings)
    const high = scoreCandidate(candidate({ mcapUsd: 5_000_000 }), settings)
    const lowM = low.parts.find((part) => part.key === 'mcap')!
    const highM = high.parts.find((part) => part.key === 'mcap')!
    expect(highM.points).toBeGreaterThan(lowM.points)
  })

  it('fills omitted Jupiter authorities from RugCheck', () => {
    const coin = candidate({ mintAuthorityDisabled: null, freezeAuthorityDisabled: null })
    const enriched = applyRugcheck(coin, load('rugcheck-2027.json'))
    expect(enriched.mintAuthorityDisabled).toBe(true)
    expect(enriched.freezeAuthorityDisabled).toBe(true)
  })

  it('treats unknown authorities as a fact failure, not as fine', () => {
    const coin = candidate({ mintAuthorityDisabled: null })
    const rej = factCheck(coin, settings, Date.now())
    expect(rej?.check).toBe('mint-authority')
  })
})

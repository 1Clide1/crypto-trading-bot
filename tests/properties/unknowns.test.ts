import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { judgeState } from '../../server/agents/judges.ts'
import { analytics } from '../../server/engine/analytics.ts'
import { factCheck, funnel, preEnrichFacts } from '../../server/engine/funnel.ts'
import { mapJupiterToken, mapPriceResponse } from '../../server/engine/map.ts'
import { scoreCandidate } from '../../server/engine/score.ts'
import { signalsFor } from '../../server/engine/strategies.ts'
import { RULES } from '../../shared/playbook.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { Candidate } from '../../shared/types.ts'
import { between, holds } from './check.ts'
import { START, coins } from './inputs.ts'

/** What a source sends instead of a number when it has none. */
const missing = fc.constantFrom(undefined, null, '', 'n/a', NaN, Infinity, {}, [])
const maybe = (min: number, max: number) => fc.oneof(between(min, max), missing)
const stats = fc.record({ priceChange: maybe(-99, 900), holderChange: maybe(-99, 900) })
const rows = fc.record({
  usdPrice: maybe(1e-9, 100),
  mcap: maybe(1, 1e9),
  liquidity: maybe(0, 1e9),
  holderCount: maybe(0, 1e6),
  organicScore: maybe(0, 100),
  topHolders: maybe(0, 100),
  dev: maybe(0, 100),
  mintOff: fc.oneof(fc.boolean(), missing),
  freezeOff: fc.oneof(fc.boolean(), missing),
  stats,
})
const known = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null
const knownFlag = (value: unknown) => (typeof value === 'boolean' ? value : null)

const FACTS = [
  'holderCount',
  'organicScore',
  'topHoldersPct',
  'devPct',
  'mintAuthorityDisabled',
  'freezeAuthorityDisabled',
] as const satisfies readonly (keyof Candidate)[]

const WORST_ALLOWED = {
  holderCount: 1,
  organicScore: 0,
  topHoldersPct: DEFAULT_SETTINGS.maxTopHoldersPct,
  devPct: 100,
  mintAuthorityDisabled: false,
  freezeAuthorityDisabled: false,
} as const

describe('unknowns', () => {
  it('a figure the source left out stays null, never zero', () =>
    holds(rows, (row) => {
      const coin = mapJupiterToken(
        {
          id: 'mint',
          symbol: 'COIN',
          name: 'Coin',
          usdPrice: row.usdPrice,
          mcap: row.mcap,
          liquidity: row.liquidity,
          holderCount: row.holderCount,
          organicScore: row.organicScore,
          audit: {
            topHoldersPercentage: row.topHolders,
            devBalancePercentage: row.dev,
            mintAuthorityDisabled: row.mintOff,
            freezeAuthorityDisabled: row.freezeOff,
          },
          stats5m: row.stats,
        },
        START,
      )
      const isPriced = [row.usdPrice, row.mcap, row.liquidity].every((it) => known(it) !== null)
      expect(coin !== null).toBe(isPriced)
      if (!coin) return
      expect(coin).toMatchObject({
        holderCount: known(row.holderCount),
        organicScore: known(row.organicScore),
        topHoldersPct: known(row.topHolders),
        devPct: known(row.dev),
        mintAuthorityDisabled: knownFlag(row.mintOff),
        freezeAuthorityDisabled: knownFlag(row.freezeOff),
        bundledPct: null,
        ageMinutes: null,
      })
      expect(coin.m5.priceChangePct).toBe(known(row.stats.priceChange))
      expect(coin.m5.holderChangePct).toBe(known(row.stats.holderChange))
    }))
  it('a price that cannot be read gives no price at all', () =>
    holds(fc.oneof(missing, between(-10, 10)), (usdPrice) => {
      const ticks = mapPriceResponse({ coin: { usdPrice } }, START)
      const isUsable = typeof usdPrice === 'number' && Number.isFinite(usdPrice) && usdPrice > 0
      expect(ticks.map(({ priceUsd }) => priceUsd)).toEqual(isUsable ? [usdPrice] : [])
    }))
  it('unknown authorities never pass the last safety check', () =>
    holds(coins, (coin) => {
      if (coin.mintAuthorityDisabled && coin.freezeAuthorityDisabled) return
      expect(factCheck(coin, DEFAULT_SETTINGS, START)).not.toBeNull()
    }))
  it('an unknown fact earns no more quality points than the worst value that is allowed', () =>
    holds(fc.tuple(coins, fc.constantFrom(...FACTS)), ([coin, fact]) => {
      const worst = { ...coin, [fact]: WORST_ALLOWED[fact] }
      const unknown = { ...coin, [fact]: null }
      const total = (of: Candidate) => scoreCandidate(of, DEFAULT_SETTINGS).total
      expect(total(unknown)).toBeLessThanOrEqual(total(worst) + 1e-9)
    }))
  it('no strategy wants a coin whose price changes are unknown', () =>
    holds(coins, (coin) => {
      const blank = (of: 'm5' | 'h1' | 'h6') => ({ ...coin[of], priceChangePct: null })
      const unknown = { ...coin, m5: blank('m5'), h1: blank('h1'), h6: blank('h6') }
      expect(signalsFor(unknown).filter(({ enter }) => enter)).toEqual([])
    }))
  it('only coins within every limit get through the filters', () =>
    holds(fc.array(coins, { maxLength: 20 }), (list) => {
      const { minMcapUsd, maxMcapUsd, minLiquidityUsd, minScore } = DEFAULT_SETTINGS
      const { survivors, rejections } = funnel(list, DEFAULT_SETTINGS, new Set(), START)
      expect(survivors.length + rejections.length).toBe(list.length)
      for (const { candidate, score, signals } of survivors) {
        expect(candidate.mcapUsd).toBeGreaterThanOrEqual(minMcapUsd)
        expect(candidate.mcapUsd).toBeLessThanOrEqual(maxMcapUsd)
        expect(candidate.liquidityUsd).toBeGreaterThanOrEqual(minLiquidityUsd)
        // Quality and entry may be missed by a little, and nothing else.
        const least = RULES.closeEnoughPct
        expect(score.total).toBeGreaterThanOrEqual((minScore * least) / 100 - 1e-9)
        expect(signals.some(({ closePct }) => closePct >= least)).toBe(true)
        expect(preEnrichFacts(candidate, DEFAULT_SETTINGS, START)).toBeNull()
      }
    }))
  it('the agents are told what is unknown', () =>
    holds(coins, (coin) => {
      const told = judgeState(coin)
      expect(told.top_10_holders_pct === null).toBe(coin.topHoldersPct === null)
      expect(told.held_by_linked_wallets_pct === null).toBe(coin.bundledPct === null)
      expect(told.holders === null).toBe(coin.holderCount === null)
      expect(told.last_5m.price_change_pct === null).toBe(coin.m5.priceChangePct === null)
    }))
  it('without trades every average is unknown and nothing is ready for real money', () => {
    const none = { trades: [], decisions: [], equity: [], settings: DEFAULT_SETTINGS, now: START }
    const { strategies, judges, readiness, best } = analytics(none)
    for (const { winRatePct, avgPnlPct, profitFactor, confidenceProfitablePct } of strategies)
      expect([winRatePct, avgPnlPct, profitFactor, confidenceProfitablePct]).toEqual(
        Array(4).fill(null),
      )
    expect(judges.map(({ brier }) => brier)).toEqual(Array(4).fill(null))
    expect(best).toBeNull()
    expect(readiness.checks.filter(({ passed }) => passed)).toEqual([])
  })
})

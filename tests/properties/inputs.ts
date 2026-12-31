import * as fc from 'fast-check'
import { STRATEGIES } from '../../server/engine/strategies.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { Candidate, Settings, StrategyId } from '../../shared/types.ts'
import { candidate } from '../engine/helpers.ts'
import { anySize, between } from './check.ts'

export const START = 1_700_000_000_000
export const strategies: fc.Arbitrary<StrategyId> = fc.constantFrom(
  ...STRATEGIES.map(({ id }) => id),
)
export const prices = anySize(1e-9, 1e4)

/** Everything the Settings page accepts for costs and limits. */
export const costSettings: fc.Arbitrary<Settings> = fc
  .record({
    feePct: between(0, 10),
    fixedFeeUsd: between(0, 1),
    hardStopPct: between(2, 10),
    maxPositionPct: between(1, 25),
    riskPerTradePct: between(0.1, 3),
  })
  .map((changes) => ({ ...DEFAULT_SETTINGS, ...changes }))

export const orders = fc.record({
  strategy: strategies,
  settings: costSettings,
  priceUsd: prices,
  liquidityUsd: anySize(1_000, 1e9),
  sizeUsd: between(5, 1_000),
})

const share = fc.option(between(0, 100))
const change = fc.option(between(-99, 500))
const windows = fc.record({
  priceChangePct: change,
  buyVolumeUsd: between(0, 1e6),
  sellVolumeUsd: between(0, 1e6),
  buys: fc.nat(5_000),
  sells: fc.nat(5_000),
  traders: fc.nat(5_000),
  holderChangePct: change,
})
/** Coins with any mix of good, bad and unknown figures. */
export const coins: fc.Arbitrary<Candidate> = fc
  .record({
    priceUsd: prices,
    mcapUsd: anySize(1e4, 1e10),
    liquidityUsd: anySize(1e3, 1e9),
    holderCount: fc.option(fc.nat(1e6)),
    ageMinutes: fc.option(between(0, 1e6)),
    m5: windows,
    h1: windows,
    h6: windows,
    h24: windows,
    organicScore: share,
    topHoldersPct: share,
    devPct: share,
    bundledPct: share,
    mintAuthorityDisabled: fc.option(fc.boolean()),
    freezeAuthorityDisabled: fc.option(fc.boolean()),
    lpLockedPct: share,
    rugRisks: fc.option(fc.subarray(['Honeypot', 'Low liquidity', 'Freeze enabled'])),
  })
  .map(candidate)

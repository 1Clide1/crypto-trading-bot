import type { Pool } from '../../shared/types.ts'
import {
  DEFAULT_SETTINGS,
  type Candidate,
  type Position,
  type Settings,
  type Window,
} from '../../shared/types.ts'

export const settings: Settings = { ...DEFAULT_SETTINGS, feePct: 1, fixedFeeUsd: 0.1 }

export function win(over: Partial<Window> = {}): Window {
  return {
    priceChangePct: 0,
    buyVolumeUsd: 1000,
    sellVolumeUsd: 800,
    buys: 10,
    sells: 8,
    traders: 12,
    holderChangePct: 0,
    ...over,
  }
}

export function candidate(over: Partial<Candidate> = {}): Candidate {
  return {
    mint: 'Mint111111111111111111111111111111111111111',
    symbol: 'TEST',
    name: 'Test Coin',
    icon: null,
    pairAddress: 'Pair111',
    priceUsd: 1,
    mcapUsd: 5_000_000,
    liquidityUsd: 200_000,
    holderCount: 2000,
    ageMinutes: 120,
    m5: win({ priceChangePct: 4, buyVolumeUsd: 2000, sellVolumeUsd: 800 }),
    h1: win({ priceChangePct: 6 }),
    h6: win({ priceChangePct: 10 }),
    h24: win({ priceChangePct: 12 }),
    organicScore: 70,
    topHoldersPct: 20,
    devPct: 1,
    insiderWallets: null,
    bundledPct: 5,
    launchpad: 'pump.fun',
    launchpadId: 'pump-fun',
    transferFeePct: 0,
    earlyRise: 'fine',
    mintAuthorityDisabled: true,
    freezeAuthorityDisabled: true,
    lpLockedPct: 90,
    rugRisks: [],
    fetchedAt: 1_700_000_000_000,
    ...over,
  }
}

/** The pool in use, with Scalp in charge. */
export const pool = (over: Partial<Pool> = {}): Pool => {
  const usd = over.startUsd ?? 100
  return {
    number: 1,
    strategy: 'scalp',
    byHandAtStartUsd: 0,
    startUsd: usd,
    cashUsd: usd,
    equityUsd: usd,
    peakUsd: usd,
    dayStartEquityUsd: usd,
    dayStartedAt: 1_704_100_000_000,
    startedAt: 1_704_100_000_000,
    endedAt: null,
    strategySince: 1_704_100_000_000,
    strategyStartUsd: usd,
    ...over,
  }
}
export function position(over: Partial<Position> = {}): Position {
  return {
    id: 'p1',
    strategy: 'scalp',
    mint: 'Mint111111111111111111111111111111111111111',
    symbol: 'TEST',
    icon: null,
    pairAddress: 'Pair111',
    openedAt: 1_700_000_000_000,
    entryPrice: 1,
    costUsd: 100,
    tokens: 100,
    tokensRemaining: 100,
    realizedUsd: 0,
    feesUsd: 1.1,
    peakPrice: 1,
    lastPrice: 1,
    lastPriceAt: 1_700_000_000_000,
    takeProfitsHit: 0,
    liquidityUsd: 200_000,
    confidence: 0.7,
    decisionId: null,
    ...over,
  }
}

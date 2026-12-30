import type { Candidate, Score, ScorePart, Settings } from '../../shared/types.ts'

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value))
}

function part(key: string, label: string, points: number, max: number, detail: string): ScorePart {
  return { key, label, points: clamp(points, 0, max), max, detail }
}

function mcapPart(coin: Candidate, settings: Settings): ScorePart {
  const base = `mcap $${Math.round(coin.mcapUsd).toLocaleString('en-US')}`
  if (coin.mcapUsd < settings.minMcapUsd) {
    return part(
      'mcap',
      'Market cap',
      0,
      12,
      `${base} below min $${settings.minMcapUsd.toLocaleString('en-US')}`,
    )
  }
  if (coin.mcapUsd > settings.maxMcapUsd) {
    return part(
      'mcap',
      'Market cap',
      0,
      12,
      `${base} above max $${settings.maxMcapUsd.toLocaleString('en-US')}`,
    )
  }
  const low = Math.log(Math.max(settings.minMcapUsd, 1))
  const high = Math.log(Math.max(settings.maxMcapUsd, settings.minMcapUsd + 1))
  const ratio = high > low ? (Math.log(coin.mcapUsd) - low) / (high - low) : 0
  return part(
    'mcap',
    'Market cap',
    4 + 8 * clamp(ratio, 0, 1),
    12,
    `${base} inside band; log scale so a $5M coin outscores a $1M coin`,
  )
}

function liquidityPart(coin: Candidate, settings: Settings): ScorePart {
  const base = `liquidity $${Math.round(coin.liquidityUsd).toLocaleString('en-US')}`
  if (coin.liquidityUsd >= settings.minLiquidityUsd) {
    const points = clamp(
      4 + (6 * Math.log10(coin.liquidityUsd / settings.minLiquidityUsd + 1)) / Math.log10(20),
      0,
      10,
    )
    return part('liquidity', 'Liquidity', points, 10, `${base} meets the floor`)
  }
  return part(
    'liquidity',
    'Liquidity',
    0,
    10,
    `${base} below min $${settings.minLiquidityUsd.toLocaleString('en-US')}`,
  )
}

function momentumPart(coin: Candidate): ScorePart {
  const fiveMin =
    coin.m5.priceChangePct === null
      ? { points: 0, detail: '5m change unknown' }
      : {
          points: coin.m5.priceChangePct > 0 ? clamp(coin.m5.priceChangePct / 8, 0, 1) * 10 : 0,
          detail: `5m ${coin.m5.priceChangePct.toFixed(2)}%`,
        }
  const hour =
    coin.h1.priceChangePct === null
      ? { points: 0, detail: '1h change unknown' }
      : {
          points: coin.h1.priceChangePct > 0 ? clamp(coin.h1.priceChangePct / 15, 0, 1) * 12 : 0,
          detail: `1h ${coin.h1.priceChangePct.toFixed(2)}%`,
        }
  return part(
    'momentum',
    'Rising fast',
    fiveMin.points + hour.points,
    22,
    `${fiveMin.detail}; ${hour.detail}`,
  )
}

function holdersPart(coin: Candidate): ScorePart {
  const count =
    coin.holderCount === null
      ? { points: 0, detail: 'holder count unknown' }
      : {
          points: clamp(Math.log10(Math.max(coin.holderCount, 1)) / 5, 0, 1) * 6,
          detail: `${coin.holderCount} holders`,
        }
  const change =
    coin.h1.holderChangePct === null
      ? { points: 0, detail: '1h holder change unknown' }
      : {
          points: coin.h1.holderChangePct > 0 ? clamp(coin.h1.holderChangePct / 5, 0, 1) * 4 : 0,
          detail: `1h holders ${coin.h1.holderChangePct.toFixed(2)}%`,
        }
  return part(
    'holders',
    'Holders',
    count.points + change.points,
    10,
    `${count.detail}; ${change.detail}`,
  )
}

function concentrationPart(coin: Candidate, settings: Settings): ScorePart {
  const top =
    coin.topHoldersPct === null
      ? { points: 6, detail: 'top holders unknown' }
      : coin.topHoldersPct > settings.maxTopHoldersPct
        ? { points: 0, detail: `top holders ${coin.topHoldersPct.toFixed(1)}%` }
        : {
            points: 12 - clamp(coin.topHoldersPct / settings.maxTopHoldersPct, 0, 1) * 6,
            detail: `top holders ${coin.topHoldersPct.toFixed(1)}%`,
          }
  const dev =
    coin.devPct === null
      ? { penalty: 3, detail: 'dev balance unknown' }
      : {
          penalty: coin.devPct > 10 ? 3 : coin.devPct > 5 ? 1.5 : 0,
          detail: `dev ${coin.devPct.toFixed(2)}%`,
        }
  const points =
    coin.topHoldersPct !== null && coin.topHoldersPct > settings.maxTopHoldersPct
      ? 0
      : top.points - dev.penalty
  return part('concentration', 'Concentration', points, 12, `${top.detail}; ${dev.detail}`)
}

function authoritiesPart(coin: Candidate): ScorePart {
  const mint =
    coin.mintAuthorityDisabled === true
      ? { points: 4, detail: 'mint authority disabled' }
      : {
          points: 0,
          detail:
            coin.mintAuthorityDisabled === false
              ? 'mint authority still enabled'
              : 'mint authority unknown',
        }
  const freeze =
    coin.freezeAuthorityDisabled === true
      ? { points: 4, detail: 'freeze authority disabled' }
      : {
          points: 0,
          detail:
            coin.freezeAuthorityDisabled === false
              ? 'freeze authority still enabled'
              : 'freeze authority unknown',
        }
  return part(
    'authorities',
    'Authorities',
    mint.points + freeze.points,
    8,
    `${mint.detail}; ${freeze.detail}`,
  )
}

function bundlerPart(coin: Candidate, settings: Settings): ScorePart {
  if (coin.bundlerPct === null) {
    return part(
      'bundler',
      'Bundler share',
      1,
      6,
      'bundler share unknown (Axiom has not been read); costs points, not a veto',
    )
  }
  if (coin.bundlerPct > settings.maxBundlerPct) {
    return part(
      'bundler',
      'Bundler share',
      0,
      6,
      `bundler ${coin.bundlerPct.toFixed(1)}% above max ${settings.maxBundlerPct}%`,
    )
  }
  return part(
    'bundler',
    'Bundler share',
    6 * (1 - coin.bundlerPct / Math.max(settings.maxBundlerPct, 1)),
    6,
    `bundler ${coin.bundlerPct.toFixed(1)}%`,
  )
}

export function scoreCandidate(coin: Candidate, settings: Settings): Score {
  const flowTotal = coin.m5.buyVolumeUsd + coin.m5.sellVolumeUsd
  const flow =
    flowTotal > 0
      ? part(
          'flow',
          'Buy flow',
          clamp((coin.m5.buyVolumeUsd / flowTotal - 0.4) / 0.3, 0, 1) * 10,
          10,
          `5m buy share ${((coin.m5.buyVolumeUsd / flowTotal) * 100).toFixed(1)}%`,
        )
      : part('flow', 'Buy flow', 0, 10, '5m buy/sell volume not reported')

  const organic =
    coin.organicScore === null
      ? part('organic', 'Organic score', 0, 10, 'organic score unknown')
      : part(
          'organic',
          'Organic score',
          clamp(coin.organicScore / 100, 0, 1) * 10,
          10,
          `organic score ${coin.organicScore.toFixed(1)}`,
        )

  const parts = [
    mcapPart(coin, settings),
    liquidityPart(coin, settings),
    momentumPart(coin),
    organic,
    holdersPart(coin),
    flow,
    concentrationPart(coin, settings),
    authoritiesPart(coin),
    bundlerPart(coin, settings),
  ]
  const total = clamp(
    parts.reduce((sum, scorePart) => sum + scorePart.points, 0),
    0,
    100,
  )
  return { total, parts }
}

/**
 * Pre-Axiom funnel score. Unknown bundler share is left out of the denominator.
 * After Axiom fills bundlerPct, callers should use score.total.
 */
export function knowableScore(coin: Candidate, score: Score): number {
  if (coin.bundlerPct !== null) return score.total
  const bundler = score.parts.find((scorePart) => scorePart.key === 'bundler')
  const earned = score.total - (bundler?.points ?? 0)
  const knowable = 100 - (bundler?.max ?? 0)
  if (!(knowable > 0)) return 0
  return clamp((earned / knowable) * 100, 0, 100)
}

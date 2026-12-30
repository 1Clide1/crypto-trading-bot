import type { Candidate, Score, ScorePart, Settings } from '../../shared/types.ts'

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n))
}

function part(key: string, label: string, points: number, max: number, detail: string): ScorePart {
  return { key, label, points: clamp(points, 0, max), max, detail }
}

export function scoreCandidate(c: Candidate, s: Settings): Score {
  const parts: ScorePart[] = []

  // Higher market cap inside the allowed band scores more. User asked for higher-mcap coins.
  let mcapPts = 0
  let mcapDetail = `mcap $${Math.round(c.mcapUsd).toLocaleString('en-US')}`
  if (c.mcapUsd < s.minMcapUsd) {
    mcapDetail += ` below min $${s.minMcapUsd.toLocaleString('en-US')}`
  } else if (c.mcapUsd > s.maxMcapUsd) {
    mcapDetail += ` above max $${s.maxMcapUsd.toLocaleString('en-US')}`
  } else {
    const span = Math.max(1, s.maxMcapUsd - s.minMcapUsd)
    mcapPts = 4 + 8 * ((c.mcapUsd - s.minMcapUsd) / span)
    mcapDetail += ' inside band; higher mcap scores more'
  }
  parts.push(part('mcap', 'Market cap', mcapPts, 12, mcapDetail))

  let liqPts = 0
  let liqDetail = `liquidity $${Math.round(c.liquidityUsd).toLocaleString('en-US')}`
  if (c.liquidityUsd >= s.minLiquidityUsd) {
    liqPts = clamp(4 + 6 * Math.log10(c.liquidityUsd / s.minLiquidityUsd + 1) / Math.log10(20), 0, 10)
    liqDetail += ' meets the floor'
  } else {
    liqDetail += ` below min $${s.minLiquidityUsd.toLocaleString('en-US')}`
  }
  parts.push(part('liquidity', 'Liquidity', liqPts, 10, liqDetail))

  let mom = 0
  const bits: string[] = []
  if (c.m5.priceChangePct === null) bits.push('5m change unknown')
  else {
    bits.push(`5m ${c.m5.priceChangePct.toFixed(2)}%`)
    if (c.m5.priceChangePct > 0) mom += clamp(c.m5.priceChangePct / 8, 0, 1) * 10
  }
  if (c.h1.priceChangePct === null) bits.push('1h change unknown')
  else {
    bits.push(`1h ${c.h1.priceChangePct.toFixed(2)}%`)
    if (c.h1.priceChangePct > 0) mom += clamp(c.h1.priceChangePct / 15, 0, 1) * 12
  }
  parts.push(part('momentum', 'Rising fast', mom, 22, bits.join('; ')))

  let orgPts = 0
  let orgDetail = 'organic score unknown'
  if (c.organicScore !== null) {
    orgPts = clamp(c.organicScore / 100, 0, 1) * 10
    orgDetail = `organic score ${c.organicScore.toFixed(1)}`
  }
  parts.push(part('organic', 'Organic score', orgPts, 10, orgDetail))

  let holdPts = 0
  const holdBits: string[] = []
  if (c.holderCount === null) holdBits.push('holder count unknown')
  else {
    holdBits.push(`${c.holderCount} holders`)
    holdPts += clamp(Math.log10(Math.max(c.holderCount, 1)) / 5, 0, 1) * 6
  }
  if (c.h1.holderChangePct === null) holdBits.push('1h holder change unknown')
  else {
    holdBits.push(`1h holders ${c.h1.holderChangePct.toFixed(2)}%`)
    if (c.h1.holderChangePct > 0) holdPts += clamp(c.h1.holderChangePct / 5, 0, 1) * 4
  }
  parts.push(part('holders', 'Holders', holdPts, 10, holdBits.join('; ')))

  const buy = c.m5.buyVolumeUsd
  const sell = c.m5.sellVolumeUsd
  const flowTotal = buy + sell
  let flowPts = 0
  let flowDetail = '5m buy/sell volume not reported'
  if (flowTotal > 0) {
    const ratio = buy / flowTotal
    flowPts = clamp((ratio - 0.4) / 0.3, 0, 1) * 10
    flowDetail = `5m buy share ${(ratio * 100).toFixed(1)}%`
  }
  parts.push(part('flow', 'Buy flow', flowPts, 10, flowDetail))

  let concPts = 12
  const concBits: string[] = []
  if (c.topHoldersPct === null) {
    concPts -= 6
    concBits.push('top holders unknown')
  } else {
    concBits.push(`top holders ${c.topHoldersPct.toFixed(1)}%`)
    if (c.topHoldersPct > s.maxTopHoldersPct) concPts = 0
    else concPts -= clamp(c.topHoldersPct / s.maxTopHoldersPct, 0, 1) * 6
  }
  if (c.devPct === null) {
    concPts -= 3
    concBits.push('dev balance unknown')
  } else {
    concBits.push(`dev ${c.devPct.toFixed(2)}%`)
    if (c.devPct > 10) concPts -= 3
    else if (c.devPct > 5) concPts -= 1.5
  }
  parts.push(part('concentration', 'Concentration', concPts, 12, concBits.join('; ')))

  let authPts = 0
  const authBits: string[] = []
  if (c.mintAuthorityDisabled === true) {
    authPts += 4
    authBits.push('mint authority disabled')
  } else if (c.mintAuthorityDisabled === false) authBits.push('mint authority still enabled')
  else authBits.push('mint authority unknown')
  if (c.freezeAuthorityDisabled === true) {
    authPts += 4
    authBits.push('freeze authority disabled')
  } else if (c.freezeAuthorityDisabled === false) authBits.push('freeze authority still enabled')
  else authBits.push('freeze authority unknown')
  parts.push(part('authorities', 'Authorities', authPts, 8, authBits.join('; ')))

  let bundPts = 0
  let bundDetail: string
  if (c.bundlerPct === null) {
    bundPts = 1
    bundDetail = 'bundler share unknown (Axiom has not been read); costs points, not a veto'
  } else if (c.bundlerPct > s.maxBundlerPct) {
    bundPts = 0
    bundDetail = `bundler ${c.bundlerPct.toFixed(1)}% above max ${s.maxBundlerPct}%`
  } else {
    bundPts = 6 * (1 - c.bundlerPct / Math.max(s.maxBundlerPct, 1))
    bundDetail = `bundler ${c.bundlerPct.toFixed(1)}%`
  }
  parts.push(part('bundler', 'Bundler share', bundPts, 6, bundDetail))

  const total = clamp(parts.reduce((a, p) => a + p.points, 0), 0, 100)
  return { total, parts }
}

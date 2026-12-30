import type { Candidate, FunnelResult, Rejection, ScoredCandidate, Settings } from '../../shared/types.ts'
import { isExcludedToken } from './exclusions.ts'
import { scoreCandidate } from './score.ts'
import { signalsFor } from './strategies.ts'

function rejection(
  c: Candidate,
  stage: Rejection['stage'],
  check: string,
  detail: string,
  benchMinutes: number,
  now: number,
): Rejection {
  return { mint: c.mint, symbol: c.symbol, stage, check, detail, benchMinutes, at: now }
}

export function factCheck(c: Candidate, s: Settings, now: number): Rejection | null {
  if (c.mintAuthorityDisabled !== true) {
    return rejection(
      c,
      'facts',
      'mint-authority',
      c.mintAuthorityDisabled === false ? 'mint authority is still enabled' : 'mint authority unknown',
      120,
      now,
    )
  }
  if (c.freezeAuthorityDisabled !== true) {
    return rejection(
      c,
      'facts',
      'freeze-authority',
      c.freezeAuthorityDisabled === false ? 'freeze authority is still enabled' : 'freeze authority unknown',
      120,
      now,
    )
  }
  if (c.topHoldersPct !== null && c.topHoldersPct > s.maxTopHoldersPct) {
    return rejection(c, 'facts', 'top-holders', `top holders ${c.topHoldersPct.toFixed(1)}% > ${s.maxTopHoldersPct}%`, 60, now)
  }
  if (c.bundlerPct !== null && c.bundlerPct > s.maxBundlerPct) {
    return rejection(c, 'facts', 'bundler', `bundler ${c.bundlerPct.toFixed(1)}% > ${s.maxBundlerPct}%`, 60, now)
  }
  const danger = c.rugRisks.filter((r) => /rug|honeypot|freeze|mint/i.test(r))
  if (danger.length > 0) {
    return rejection(c, 'facts', 'rug-risk', danger.join(', '), 180, now)
  }
  return null
}

export function funnel(cs: Candidate[], s: Settings, benched: ReadonlySet<string>, now: number): FunnelResult {
  const survivors: ScoredCandidate[] = []
  const rejections: Rejection[] = []

  for (const c of cs) {
    if (benched.has(c.mint)) continue

    if (isExcludedToken({ mint: c.mint, symbol: c.symbol, name: c.name })) {
      rejections.push(rejection(c, 'free', 'excluded', 'stable, wrapped SOL, LST, tokenized stock, or major', 24 * 60, now))
      continue
    }
    if (!(c.priceUsd > 0)) {
      rejections.push(rejection(c, 'free', 'price', 'no usable price', 15, now))
      continue
    }
    if (c.mcapUsd < s.minMcapUsd) {
      rejections.push(rejection(c, 'free', 'min-mcap', `mcap $${Math.round(c.mcapUsd)} < $${s.minMcapUsd}`, 30, now))
      continue
    }
    if (c.mcapUsd > s.maxMcapUsd) {
      rejections.push(rejection(c, 'free', 'max-mcap', `mcap $${Math.round(c.mcapUsd)} > $${s.maxMcapUsd}`, 30, now))
      continue
    }
    if (c.liquidityUsd < s.minLiquidityUsd) {
      rejections.push(rejection(c, 'free', 'min-liquidity', `liquidity $${Math.round(c.liquidityUsd)} < $${s.minLiquidityUsd}`, 30, now))
      continue
    }

    const score = scoreCandidate(c, s)
    if (score.total < s.minScore) {
      rejections.push(rejection(c, 'signal', 'min-score', `score ${score.total.toFixed(1)} < ${s.minScore}`, 15, now))
      continue
    }

    const signals = signalsFor(c)
    if (!signals.some((x) => x.enter)) {
      rejections.push(rejection(c, 'signal', 'no-entry', 'no strategy wants to enter', 5, now))
      continue
    }

    const fact = factCheck(c, s, now)
    if (fact) {
      rejections.push(fact)
      continue
    }

    survivors.push({ candidate: c, score, signals })
  }

  survivors.sort((a, b) => b.score.total - a.score.total)
  return { survivors, rejections }
}

import type {
  Candidate,
  FunnelResult,
  Rejection,
  ScoredCandidate,
  Settings,
} from '../../shared/types.ts'
import {
  MIN_MCAP_USD,
  SMALLEST_SHOWN_USD,
  isEarlyRiseKnown,
  whyHidden,
  whyNotShown,
} from '../../shared/coinRules.ts'
import { isLookReason } from '../../shared/looks.ts'
import type { LookReason } from '../../shared/looks.ts'
import { RULES } from '../../shared/playbook.ts'
import { transferCostPct } from './fills.ts'
import { isExcludedToken } from './exclusions.ts'
import { scoreCandidate } from './score.ts'
import { fitPctOf, isCloseEnough, qualityPct, signalsFor } from './strategies.ts'

function rejection(
  coin: Candidate,
  stage: Rejection['stage'],
  check: string,
  detail: string,
  benchMinutes: number,
  now: number,
): Rejection {
  return { mint: coin.mint, symbol: coin.symbol, stage, check, detail, benchMinutes, at: now }
}

function transferFeeProblem(coin: Candidate, now: number): Rejection | null {
  const costPct = transferCostPct(coin)
  if (costPct === null || costPct <= RULES.maxCostPct) return null
  const detail = `the coin itself takes ${costPct.toFixed(1)}% to buy and sell`
  return rejection(coin, 'facts', 'transfer-fee', detail, 120, now)
}

/** Facts that keep a coin off the screen. The size is checked by who asks. */
export function shownFacts(coin: Candidate, settings: Settings, now: number): Rejection | null {
  const hidden = whyNotShown(coin, settings)
  // Not benched: a switch the user turns on counts at once.
  if (hidden) return rejection(coin, 'free', 'launchpad', hidden, 0, now)
  const feeProblem = transferFeeProblem(coin, now)
  if (feeProblem) return feeProblem
  if (coin.mintAuthorityDisabled === false) {
    return rejection(coin, 'facts', 'mint-authority', 'mint authority is still enabled', 120, now)
  }
  if (coin.freezeAuthorityDisabled === false) {
    return rejection(
      coin,
      'facts',
      'freeze-authority',
      'freeze authority is still enabled',
      120,
      now,
    )
  }
  if (coin.topHoldersPct !== null && coin.topHoldersPct > settings.maxTopHoldersPct) {
    return rejection(
      coin,
      'facts',
      'top-holders',
      `top holders ${coin.topHoldersPct.toFixed(1)}% > ${settings.maxTopHoldersPct}%`,
      60,
      now,
    )
  }
  return null
}

export function preEnrichFacts(coin: Candidate, settings: Settings, now: number): Rejection | null {
  const hidden = whyHidden(coin, settings)
  return hidden
    ? rejection(coin, 'free', 'launchpad', hidden, 0, now)
    : shownFacts(coin, settings, now)
}

export function factCheck(coin: Candidate, settings: Settings, now: number): Rejection | null {
  const hidden = whyHidden(coin, settings)
  if (hidden) return rejection(coin, 'free', 'launchpad', hidden, 0, now)
  const feeProblem = transferFeeProblem(coin, now)
  if (feeProblem) return feeProblem
  if (transferCostPct(coin) === null)
    return rejection(
      coin,
      'facts',
      'transfer-fee',
      'what it takes per transfer is not known yet',
      0,
      now,
    )
  if (!isEarlyRiseKnown(coin))
    return rejection(
      coin,
      'facts',
      'early-rise',
      'how fast it rose at first is not checked yet',
      0,
      now,
    )
  if (coin.mintAuthorityDisabled !== true) {
    return rejection(
      coin,
      'facts',
      'mint-authority',
      coin.mintAuthorityDisabled === false
        ? 'mint authority is still enabled'
        : 'mint authority unknown',
      120,
      now,
    )
  }
  if (coin.freezeAuthorityDisabled !== true) {
    return rejection(
      coin,
      'facts',
      'freeze-authority',
      coin.freezeAuthorityDisabled === false
        ? 'freeze authority is still enabled'
        : 'freeze authority unknown',
      120,
      now,
    )
  }
  if (coin.topHoldersPct === null || coin.topHoldersPct > settings.maxTopHoldersPct) {
    return rejection(
      coin,
      'facts',
      'top-holders',
      coin.topHoldersPct === null
        ? 'share of the top holders unknown'
        : `top holders ${coin.topHoldersPct.toFixed(1)}% > ${settings.maxTopHoldersPct}%`,
      coin.topHoldersPct === null ? 10 : 60,
      now,
    )
  }
  if (coin.bundledPct === null || coin.bundledPct > settings.maxBundledPct) {
    return rejection(
      coin,
      'facts',
      'bundled',
      coin.bundledPct === null
        ? 'share held by linked wallets unknown'
        : `linked wallets hold ${coin.bundledPct.toFixed(1)}% > ${settings.maxBundledPct}%`,
      coin.bundledPct === null ? 10 : 60,
      now,
    )
  }
  if (coin.rugRisks === null)
    return rejection(coin, 'facts', 'rug-risk', 'the safety report could not be read', 10, now)
  const danger = coin.rugRisks.filter((risk) => /rug|honeypot|freeze|mint/i.test(risk))
  if (danger.length > 0) {
    return rejection(coin, 'facts', 'rug-risk', danger.join(', '), 180, now)
  }
  return null
}

export function funnel(
  coins: Candidate[],
  settings: Settings,
  benched: ReadonlySet<string>,
  now: number,
): FunnelResult {
  const survivors: ScoredCandidate[] = []
  const rejections: Rejection[] = []

  for (const coin of coins) {
    if (benched.has(coin.mint)) continue

    if (isExcludedToken({ mint: coin.mint, symbol: coin.symbol, name: coin.name })) {
      rejections.push(
        rejection(
          coin,
          'free',
          'excluded',
          'stable, wrapped SOL, LST, tokenized stock, or major',
          24 * 60,
          now,
        ),
      )
      continue
    }
    if (!(coin.priceUsd > 0)) {
      rejections.push(rejection(coin, 'free', 'price', 'no usable price', 15, now))
      continue
    }
    if (coin.mcapUsd < settings.minMcapUsd) {
      rejections.push(
        rejection(
          coin,
          'free',
          'min-mcap',
          `mcap $${Math.round(coin.mcapUsd)} < $${settings.minMcapUsd}`,
          30,
          now,
        ),
      )
      continue
    }
    if (coin.mcapUsd > settings.maxMcapUsd) {
      rejections.push(
        rejection(
          coin,
          'free',
          'max-mcap',
          `mcap $${Math.round(coin.mcapUsd)} > $${settings.maxMcapUsd}`,
          30,
          now,
        ),
      )
      continue
    }
    const hidden = whyHidden(coin, settings)
    if (hidden) {
      rejections.push(rejection(coin, 'free', 'launchpad', hidden, 0, now))
      continue
    }
    if (coin.liquidityUsd < settings.minLiquidityUsd) {
      rejections.push(
        rejection(
          coin,
          'free',
          'min-liquidity',
          `liquidity $${Math.round(coin.liquidityUsd)} < $${settings.minLiquidityUsd}`,
          30,
          now,
        ),
      )
      continue
    }

    const score = scoreCandidate(coin, settings)
    if (!isCloseEnough(qualityPct(score.total, settings))) {
      rejections.push(
        rejection(
          coin,
          'signal',
          'min-score',
          `knowable score ${score.total.toFixed(1)} < ${settings.minScore}`,
          1,
          now,
        ),
      )
      continue
    }

    const signals = signalsFor(coin)
    if (!signals.some(({ closePct }) => isCloseEnough(closePct))) {
      rejections.push(rejection(coin, 'signal', 'no-entry', 'no strategy wants to enter', 1, now))
      continue
    }

    const fact = preEnrichFacts(coin, settings, now)
    if (fact) {
      rejections.push(fact)
      continue
    }

    survivors.push({ candidate: coin, score, signals })
  }

  survivors.sort((left, right) => right.score.total - left.score.total)
  return { survivors, rejections }
}

/**
 * What the lists alone say about a coin, safety first. null for coins that are not followed at all:
 * stablecoins and the like, and those too small to show.
 */
export function whatWeThinkOf(coin: Candidate, settings: Settings, now: number): LookReason | null {
  const isFollowed = coin.priceUsd > 0 && coin.mcapUsd >= SMALLEST_SHOWN_USD
  if (!isFollowed || isExcludedToken(coin)) return null
  if (coin.earlyRise === 'jumped') return 'scam'
  const problem = shownFacts(coin, settings, now)
  if (!problem && coin.mcapUsd < MIN_MCAP_USD) return 'small'
  const { survivors, rejections } = funnel([coin], settings, new Set(), now)
  const check = (problem ?? rejections[0])?.check
  if (check === undefined)
    return survivors[0] && fitPctOf(survivors[0], settings, 'any') < 100 ? 'close' : 'wanted'
  return isLookReason(check) ? check : null
}

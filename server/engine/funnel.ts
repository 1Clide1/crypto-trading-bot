import type {
  Candidate,
  FunnelResult,
  Rejection,
  ScoredCandidate,
  Settings,
} from '../../shared/types.ts'
import { isExcludedToken } from './exclusions.ts'
import { knowableScore, scoreCandidate } from './score.ts'
import { signalsFor } from './strategies.ts'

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

export function preEnrichFacts(coin: Candidate, settings: Settings, now: number): Rejection | null {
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
  if (coin.bundlerPct !== null && coin.bundlerPct > settings.maxBundlerPct) {
    return rejection(
      coin,
      'facts',
      'bundler',
      `bundler ${coin.bundlerPct.toFixed(1)}% > ${settings.maxBundlerPct}%`,
      60,
      now,
    )
  }
  return null
}

export function factCheck(coin: Candidate, settings: Settings, now: number): Rejection | null {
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
  if (coin.bundlerPct !== null && coin.bundlerPct > settings.maxBundlerPct) {
    return rejection(
      coin,
      'facts',
      'bundler',
      `bundler ${coin.bundlerPct.toFixed(1)}% > ${settings.maxBundlerPct}%`,
      60,
      now,
    )
  }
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
    const gate = knowableScore(coin, score)
    if (gate < settings.minScore) {
      rejections.push(
        rejection(
          coin,
          'signal',
          'min-score',
          `knowable score ${gate.toFixed(1)} < ${settings.minScore}`,
          1,
          now,
        ),
      )
      continue
    }

    const signals = signalsFor(coin)
    if (!signals.some((signal) => signal.enter)) {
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

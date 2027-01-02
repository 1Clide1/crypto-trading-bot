import { LONG_WIN_RATE, SURE_PCT, WIN_RATE } from './profit.ts'
import type { CapGroup } from './coinRules.ts'
import type { ExitPlan, FeedPlan, FeedTrait, Settings } from './types.ts'

export const RUNNER_EXIT: ExitPlan = {
  stopPct: 10,
  trail: { armPct: 20, trailPct: 12 },
  maxHoldMinutes: 720,
  takeProfits: [],
  stakeOutPct: 75,
  stakeProfitPct: 10,
  afterStakeTrailPct: 35,
}

/** The numbers behind the rules. The code enforces them; the page and the agents quote them. */
export const RULES = {
  /** Above this, a coin is never bought. Either model is enough to block it. */
  maxManipulated: 0.6,
  maxMoveSpent: 0.7,
  /** The most a price may move while the judges are thinking. */
  maxDriftPct: 5,
  /** Buying and selling again may cost at most this much of the trade. */
  maxCostPct: 3,
  smallestTradeUsd: 5,
  /** Part of the normal size, until a strategy has passed its tests. */
  unprovenSize: 0.5,
  /** When the strategy in charge is replaced. */
  switchAfterTrades: 10,
  failureWindow: 20,
  switchAfterDropPct: 10,
  /** Below an even chance the agents themselves expect to lose. */
  practiceConfidence: 0.5,
  minutesPerFeedPlan: 10,
  /** How long the second model may take before the first goes ahead without it. */
  secondOpinionSeconds: 11,
  /** Below this many measured coins, a difference is mostly luck. */
  enoughCoins: 20,
  /** A proven strategy buys only when similar coins made at least this on average, after costs. */
  provenResultPct: 1,
  /** From this much of what the rules ask, a coin may be bought on paper, to learn from. */
  closeEnoughPct: 85,
  /**
   * Models only pick coins that lately moved this much in an hour. On 250,000 hours of 108 coins, a
   * calmer one gained 5% in the next hour 1% to 10% of the time, which is not worth the costs.
   */
  leastMovePct: 4,
  /** Paper trades and tests count every fee this much higher than measured, to be on the safe side. */
  costMargin: 1.25,
  /** And a stop sells this much under the last price, because a falling price does not wait. */
  stopSlipPct: 1,
} as const

/** The pool is empty when even the most it may put in one coin is under the smallest trade. */
export const emptyBelowUsd = ({ maxCoinPct }: Pick<Settings, 'maxCoinPct'>): number =>
  RULES.smallestTradeUsd / (maxCoinPct / 100)

/** Day trading starts with the smaller coins, which move the most. Only for the order. */
export const FOCUS_GROUPS: readonly CapGroup[] = ['1-3', '3-10']

export const TRAITS: Record<FeedTrait, { name: string; parts: string[] }> = {
  rising: { name: 'fast risers', parts: ['momentum'] },
  buyers: { name: 'more buying than selling', parts: ['flow'] },
  organic: { name: 'real traders', parts: ['organic'] },
  holders: { name: 'growing holders', parts: ['holders'] },
  size: { name: 'larger coins', parts: ['mcap'] },
  liquidity: { name: 'deep liquidity', parts: ['liquidity'] },
  safety: { name: 'safe ownership', parts: ['concentration', 'authorities'] },
}

const STYLES: Record<FeedPlan['style'], string> = {
  any: 'any strategy',
  scalp: 'quick rises (Scalp)',
  pullback: 'dips in an uptrend (Pullback)',
  runner: 'long climbs (Runner)',
  rebound: 'sharp falls (Rebound)',
  reclaim: 'Reclaim',
  average: 'Average',
  breakout: 'Breakout',
  crash: 'Crash',
  swing: 'Swing',
  trend: 'Trend',
  range: 'Range',
  snapback: 'Snapback',
  fifty: 'Fifty',
  hold: 'Hold',
}

export const describePlan = ({ style, prefer, launchpad }: FeedPlan) =>
  [
    STYLES[style],
    ...prefer.map((trait) => TRAITS[trait].name),
    ...(launchpad ? [`from ${launchpad}`] : []),
  ].join(', ')

const usd = (value: number) => `$${value.toLocaleString('en-US')}`
const share = (fraction: number) => `${Math.round(fraction * 100)}%`

/** The rules every paper trade follows, in the order they apply. */
export function playbook(settings: Settings): { title: string; rules: string[] }[] {
  return [
    {
      title: 'Who does what',
      rules: [
        settings.trader === 'bot'
          ? 'The models look for good coins, choose the strategy and test. A bot then buys and sells those coins exactly at the rules, the targets and the stop of the strategy, without asking a model again. It never acts by itself. You can let the models decide every trade instead under Settings, Trading.'
          : 'Claude is quicker, so once a coin is chosen it decides every buy and every early sale. It also runs the screen.',
        `Grok decides what the feed looks for and how it is filtered; Claude steps in if Grok gets stuck. Grok also checks each coin for manipulation while Claude decides. It can block a buy. If it takes longer than ${RULES.secondOpinionSeconds} seconds, Claude goes ahead on paper, and the coin is sold again if Grok then objects.`,
        'Real money stays locked until paper trading has proven a strategy. After that it copies a trade only when both have checked it.',
        'If one of them runs out of usage, the other does both jobs.',
      ],
    },
    {
      title: 'The pool',
      rules: [
        `There is one paper balance. It starts with ${usd(settings.poolStartUsd)}, and one strategy at a time trades it. The others are tried on the same coins without money.`,
        `The strategy is replaced when more of its last ${RULES.failureWindow} trades fail than it can afford, after at least ${RULES.switchAfterTrades} trades, or at once when the pool has fallen ${RULES.switchAfterDropPct}% since it took over. Code decides that; the agents choose the next one from the best results.`,
        `Under ${usd(emptyBelowUsd(settings))} the pool is empty. It then starts again with ${usd(settings.poolStartUsd)}. Every refill is counted and is never profit.`,
      ],
    },
    {
      title: 'Choosing a coin',
      rules: [
        'Work the one feed from the top. Ready coins first: a strategy already wants to buy those.',
        `The feed puts first whatever is working: the strategy that trades the pool, the launchpad with the best measured results, and the traits that matter now. It is reviewed every ${RULES.minutesPerFeedPlan} minutes, so each choice gets a fair try.`,
        `A coin does not have to meet every quality and entry rule exactly. From ${RULES.closeEnoughPct}% of what they ask it is a contender: it may be bought on paper at ${share(RULES.unprovenSize)} of the normal size, never with real money. Safety rules and liquidity have no such margin.`,
        `A model that compares the whole feed gets only coins that lately moved at least ${RULES.leastMovePct}% in an hour, up or down. A calm coin hardly ever gains enough to pay for buying and selling it.`,
        'Coins worth $1M to $10M come first, because smaller coins move more in a day.',
        'A coin that was already worth $1M about an hour after it was made is a scam. It is never shown or bought. Until that is checked, a coin is not bought either.',
        'Coins under $1M are listed below the others, only to look at.',
        `Ignore a difference measured on fewer than ${RULES.enoughCoins} coins. That is luck.`,
      ],
    },
    {
      title: 'Buying',
      rules: [
        `Only coins worth ${usd(settings.minMcapUsd)} to ${usd(settings.maxMcapUsd)}, with at least ${usd(settings.minLiquidityUsd)} of liquidity, top holders under ${settings.maxTopHoldersPct}%, and no way for the maker to create or freeze coins.`,
        `Never when wallets linked to each other hold more than ${settings.maxBundledPct}% of the coin together. One person may be behind them, and can sell on everyone else. The balances are read from Solana.`,
        `Never when either model sees more than ${share(RULES.maxManipulated)} risk of manipulation, when the move looks more than ${share(RULES.maxMoveSpent)} likely to be over, or when the price moves more than ${RULES.maxDriftPct}% during the check.`,
        settings.trader === 'bot'
          ? 'The bot buys a coin that a model chose in the last six hours, as soon as it meets every rule of the strategy in charge, and never when it only nearly does.'
          : `Buy when Claude gives at least ${share(settings.minConfidence)} for +10% coming before -10%, or odds worth the same for the target and stop of the strategy in charge. That is about what it takes to come out ahead after costs. A strategy with a far target needs lower odds, because it wins more when it is right.`,
        ...(settings.practiceBuys
          ? [
              `Until a strategy has passed its tests, ${share(RULES.practiceConfidence)}, or odds worth the same, is enough, so there are results to learn from. It then trades at ${share(RULES.unprovenSize)} of the normal size, and real money never copies it.`,
            ]
          : []),
        `Never when similar coins clearly did worse than the strategy usually does. A proven strategy buys only when they made at least ${RULES.provenResultPct}% on average after costs. With fewer than ${RULES.enoughCoins} similar coins this is not known, and does not count.`,
        `Never with more than ${settings.maxSlippagePct}% slippage: that is how much more a buy may pay than the price it was decided on. Taking a profit is held to it on the first try. A stop has more room, because it has to go through.`,
        `Never when buying and selling the coin costs more than ${RULES.maxCostPct}% together, by live quotes.`,
        `At most ${settings.maxCoinPct}% of the pool in one coin, at least ${usd(RULES.smallestTradeUsd)} per trade, ${settings.maxOpenCoins} open trades at once, and each coin only once, ever.`,
      ],
    },
    {
      title: 'What success means',
      rules: [
        `A strategy is profitable when at least ${WIN_RATE.profitable}% of its trades win and it makes money after costs. Aim for ${WIN_RATE.goal}% or more. Strategies that hold for days or longer need at least ${LONG_WIN_RATE.profitable}%, ideally ${LONG_WIN_RATE.goal}%, a profit after costs that is ${SURE_PCT}% sure to be no luck, and more than random buying, Bitcoin and Solana made.`,
        `Paper trades and tests are a little too strict on purpose: every fee counts ${share(RULES.costMargin - 1)} higher than measured, and a stop sells ${RULES.stopSlipPct}% under the price. Real trades meet worse moments than a test does.`,
        'Never reach a win rate by taking tiny profits, holding losing trades longer or loosening a stop.',
      ],
    },
    {
      title: 'Selling',
      rules: [
        `Every trade has a stop from the start, never wider than ${settings.hardStopPct}%. It sells everything at once, without asking an agent.`,
        'Take profit in slices on the way up, then trail the price. Every trade also has a time limit.',
        settings.trader === 'bot'
          ? 'The bot sells at the stop, at the targets, when the price falls back from its peak, or when the time is over. No agent sells early.'
          : 'Sell early when the reason for buying is gone. Never hold on hoping it comes back.',
        `When the pool loses ${settings.dailyLossLimitPct}% in a day, everything is sold and nothing is bought until tomorrow.`,
      ],
    },
  ]
}

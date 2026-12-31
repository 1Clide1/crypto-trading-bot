import { WALLET_RULES } from '../../shared/wallets.ts'
import type { TrackedWallet, WalletTrade } from '../../shared/wallets.ts'
import type {
  CoinOrigin,
  BundlerCheck,
  CoinListings,
  EarlyRiseRecord,
  Decision,
  EquityPoint,
  FeedPick,
  JudgeAnswer,
  JudgeFailure,
  Position,
  StrategyId,
  Trade,
  Tryout,
  Pool,
  StrategySwitch,
} from '../../shared/types.ts'
import type { CoinEarnings, MarketMood } from '../../shared/market.ts'
import type { Database } from './connect.ts'
import type { UsageCall } from './records.ts'

const MOODS_KEPT = 48
const number = (value: string) => Number(value)
const maybe = (value: string | null) => (value === null ? null : Number(value))
const strategyOf = (versionId: string) => versionId.split('@')[0] as StrategyId
/** Leaves a field out instead of filling it in, when it was never known. */
const known = <Value>(name: string, value: Value | null) =>
  value === null ? {} : { [name]: value }

/** Everything the running app needs to remember, read back in the app's own form. */
export interface History {
  pools: Pool[]
  switches: StrategySwitch[]
  /** Also of pools the user cleared, so no number is used twice. */
  lastPoolNumber: number
  trades: Trade[]
  positions: Position[]
  equity: EquityPoint[]
  decisions: Decision[]
  picks: FeedPick[]
  tryouts: Tryout[]
  calls: UsageCall[]
  origins: CoinOrigin[]
  earlyRises: EarlyRiseRecord[]
  /** The latest of each coin. */
  bundlerChecks: BundlerCheck[]
  listings: CoinListings[]
  /** Of the last days. The database keeps them all. */
  moods: MarketMood[]
  /** The latest of each coin. */
  earnings: CoinEarnings[]
  wallets: TrackedWallet[]
  /** Of the days that count. The database keeps them all. */
  walletTrades: WalletTrade[]
  /** null when nothing was ever saved. */
  settings: unknown
  live: unknown
}

/** What is kept of a trade without a column of its own. It was checked before it was saved. */
const storyOf = (story: unknown) =>
  (story ?? {}) as Partial<
    Pick<
      Position,
      | 'icon'
      | 'pairAddress'
      | 'silentMs'
      | 'doubtsLiquidity'
      | 'launchpadId'
      | 'projection'
      | 'exitPlan'
    >
  >

/** How much of a time the app was running, in percent. null: nothing was recorded yet. */
export async function uptimePct(db: Database, from: number, to: number): Promise<number | null> {
  const rows = await db
    .selectFrom('uptime')
    .select(['started_at', 'last_seen_at'])
    .where('last_seen_at', '>', new Date(from))
    .where('started_at', '<', new Date(to))
    .execute()
  if (!rows.length || to <= from) return null
  // Two copies of the app at once do not make it run twice as long.
  const spans = rows
    .map(({ started_at, last_seen_at }) => ({
      from: Math.max(from, started_at.getTime()),
      to: Math.min(to, last_seen_at.getTime()),
    }))
    .toSorted((left, right) => left.from - right.from)
  const state = { until: from, ran: 0 }
  for (const span of spans) {
    state.ran += Math.max(0, span.to - Math.max(span.from, state.until))
    state.until = Math.max(state.until, span.to)
  }
  return Math.min(100, (state.ran / (to - from)) * 100)
}

export async function readHistory(db: Database, callsSince: number): Promise<History> {
  // The one in use, and those that ran empty since the user last started again.
  const used = db
    .selectFrom('pools')
    .where('kind', '=', 'pool')
    .where((where) =>
      where.or([where('end_reason', 'is', null), where('end_reason', '=', 'empty')]),
    )
  const [
    pools,
    switches,
    lastPool,
    trades,
    equity,
    decisions,
    answers,
    picks,
    tryouts,
    calls,
    settings,
    live,
    origins,
    earlyRises,
    listed,
    exchanges,
    bundlerChecks,
    moods,
    earnings,
    wallets,
    walletTrades,
  ] = await Promise.all([
    used.selectAll().orderBy('number').execute(),
    db
      .selectFrom('strategy_switches')
      .innerJoin('pools', 'pools.id', 'strategy_switches.pool_id')
      .selectAll('strategy_switches')
      .select('pools.number')
      .where('strategy_switches.pool_id', 'in', used.select('id'))
      .orderBy('strategy_switches.at')
      .execute(),
    db
      .selectFrom('pools')
      .select(({ fn }) => fn.max('number').as('number'))
      .executeTakeFirst(),
    db
      .selectFrom('trades')
      .innerJoin('coins', 'coins.mint', 'trades.mint')
      .innerJoin('pools', 'pools.id', 'trades.pool_id')
      .selectAll('trades')
      .select(['coins.symbol', 'pools.number as pool'])
      .where('trades.pool_id', 'in', used.select('id'))
      .where('trades.status', '<>', 'void')
      .orderBy('trades.closed_at')
      .orderBy('trades.opened_at')
      .execute(),
    db
      .selectFrom('pool_values')
      .innerJoin('pools', 'pools.id', 'pool_values.pool_id')
      .select(['pool_values.at', 'pool_values.value_usd', 'pools.number'])
      .where('pool_values.pool_id', 'in', used.select('id'))
      .orderBy('pool_values.at')
      .execute(),
    db
      .selectFrom('decisions')
      .innerJoin('coins', 'coins.mint', 'decisions.mint')
      .selectAll('decisions')
      .select('coins.symbol')
      .orderBy('decisions.at')
      .execute(),
    db
      .selectFrom('model_answers')
      .leftJoin('briefings', 'briefings.id', 'model_answers.briefing_id')
      .selectAll('model_answers')
      .select('briefings.content as briefing')
      .orderBy('decision_id')
      .orderBy('place')
      .execute(),
    db.selectFrom('feed_picks').selectAll().orderBy('at').execute(),
    db.selectFrom('background_trades').selectAll().orderBy('at').execute(),
    db
      .selectFrom('usage_calls')
      .selectAll()
      .where('at', '>=', new Date(callsSince))
      .orderBy('at')
      .execute(),
    db.selectFrom('settings').select('value').where('id', '=', 'main').executeTakeFirst(),
    db.selectFrom('live_ledgers').select('value').where('id', '=', 'ledger').executeTakeFirst(),
    db.selectFrom('coins').selectAll().where('origin_checked_at', 'is not', null).execute(),
    db.selectFrom('coins').selectAll().where('early_checked_at', 'is not', null).execute(),
    db
      .selectFrom('coins')
      .select(['mint', 'symbol', 'listings_checked_at'])
      .where('listings_checked_at', 'is not', null)
      .execute(),
    db.selectFrom('exchange_listings').selectAll().orderBy('exchange').execute(),
    db
      .selectFrom('bundler_checks')
      .innerJoin('coins', 'coins.mint', 'bundler_checks.mint')
      .distinctOn('bundler_checks.mint')
      .selectAll('bundler_checks')
      .select('coins.symbol')
      .orderBy('bundler_checks.mint')
      .orderBy('bundler_checks.at', 'desc')
      .execute(),
    db.selectFrom('market_moods').selectAll().orderBy('at', 'desc').limit(MOODS_KEPT).execute(),
    db
      .selectFrom('coin_earnings')
      .distinctOn('mint')
      .selectAll()
      .orderBy('mint')
      .orderBy('checked_at', 'desc')
      .execute(),
    db.selectFrom('tracked_wallets').selectAll().execute(),
    db
      .selectFrom('wallet_trades')
      .selectAll()
      .where('at', '>', new Date(Date.now() - WALLET_RULES.days * 24 * 60 * 60_000))
      .orderBy('at')
      .execute(),
  ])
  const answersOf = Map.groupBy(answers, (answer) => answer.decision_id)
  return {
    settings: settings?.value ?? null,
    live: live?.value ?? null,
    origins: origins.map((row) => ({
      mint: row.mint,
      symbol: row.symbol ?? '',
      launchpadId: row.origin === 'confirmed' ? row.launchpad_id : null,
      checkedAt: row.origin_checked_at!.getTime(),
      transferFeePct: maybe(row.transfer_fee_pct),
    })),
    listings: listed.map((row) => ({
      mint: row.mint,
      symbol: row.symbol ?? '',
      checkedAt: row.listings_checked_at!.getTime(),
      on: exchanges
        .filter(({ mint }) => mint === row.mint)
        .map(({ exchange, first_seen_at, gone_at, is_new }) => ({
          exchange,
          firstSeenAt: first_seen_at.getTime(),
          goneAt: gone_at?.getTime() ?? null,
          isNew: is_new,
        })),
    })),
    moods: moods.toReversed().map((row) => ({
      at: row.at.getTime(),
      fearGreed: row.fear_greed,
      btcSharePct: maybe(row.btc_share_pct),
      totalUsd: maybe(row.total_usd),
      beatBtcPct: maybe(row.beat_btc_pct),
      watched: row.watched as MarketMood['watched'],
    })),
    wallets: wallets.map((row) => ({
      ...{ address: row.address, label: row.label ?? row.address, sources: row.sources },
      ...{ status: row.status as TrackedWallet['status'], note: row.note ?? '' },
      ...{
        trades30d: row.trades_30d ?? 0,
        split: (row.launchpad_split ?? {}) as TrackedWallet['split'],
      },
      ...{ addedAt: row.added_at.getTime(), readTo: row.checked_at?.getTime() ?? 0 },
      gaps: (row.gaps as number[] | null) ?? [],
    })),
    walletTrades: walletTrades.flatMap((row) =>
      row.price_usd === null || row.amount_usd === null
        ? []
        : [
            {
              ...{ signature: row.signature, wallet: row.wallet, mint: row.mint },
              ...{ side: row.side as WalletTrade['side'], tokens: number(row.tokens) },
              ...{ at: row.at.getTime(), seenAt: row.seen_at.getTime() },
              ...{ priceUsd: number(row.price_usd), amountUsd: number(row.amount_usd) },
            },
          ],
    ),
    earnings: earnings.map((row) => ({
      mint: row.mint,
      name: row.name,
      revenueUsd: maybe(row.revenue_30d_usd),
      toHoldersUsd: maybe(row.to_holders_30d_usd),
      checkedAt: row.checked_at.getTime(),
    })),
    bundlerChecks: bundlerChecks.map((row) => ({
      id: row.id,
      mint: row.mint,
      symbol: row.symbol ?? '',
      at: row.at.getTime(),
      wallets: row.wallets,
      groups: row.group_shares as BundlerCheck['groups'],
      heldPct: maybe(row.held_pct),
      launchBoughtPct: maybe(row.launch_bought_pct),
      direction: row.direction as BundlerCheck['direction'],
      problem: row.problem,
    })),
    earlyRises: earlyRises.map((row) => ({
      mint: row.mint,
      symbol: row.symbol ?? '',
      bornAt: row.created_at!.getTime(),
      verdict: row.early_rise === 'jumped' ? 'jumped' : 'fine',
      peakUsd: number(row.early_peak_usd!),
      checkedAt: row.early_checked_at!.getTime(),
    })),
    pools: pools.map((row) => ({
      number: row.number!,
      strategy: strategyOf(row.active_version_id!),
      startUsd: number(row.start_usd),
      cashUsd: number(row.cash_usd),
      equityUsd: number(row.value_usd),
      peakUsd: number(row.peak_usd!),
      dayStartEquityUsd: number(row.day_start_usd),
      dayStartedAt: (row.day_started_at ?? row.started_at).getTime(),
      startedAt: row.started_at.getTime(),
      endedAt: row.ended_at?.getTime() ?? null,
      strategySince: row.strategy_since!.getTime(),
      strategyStartUsd: number(row.strategy_start_usd!),
      byHandAtStartUsd: number(row.strategy_start_by_hand_usd),
    })),
    switches: switches.map((row) => ({
      id: row.id,
      pool: row.number!,
      at: row.at.getTime(),
      from: row.from_version === null ? null : strategyOf(row.from_version),
      to: strategyOf(row.to_version),
      trigger: row.trigger as StrategySwitch['trigger'],
      reason: row.reason,
      chosenBy: row.chosen_by as StrategySwitch['chosenBy'],
      poolUsd: number(row.pool_usd),
    })),
    lastPoolNumber: lastPool?.number ?? 0,
    trades: trades.flatMap((row) =>
      row.status === 'closed'
        ? [
            {
              id: row.id,
              strategy: strategyOf(row.strategy_version_id),
              mint: row.mint,
              symbol: row.symbol ?? '',
              openedAt: row.opened_at.getTime(),
              closedAt: row.closed_at!.getTime(),
              costUsd: number(row.cost_usd),
              proceedsUsd: number(row.proceeds_usd!),
              pnlUsd: number(row.pnl_usd!),
              pnlPct: number(row.pnl_pct!),
              feesUsd: number(row.fees_usd),
              exitReason: row.exit_reason as Trade['exitReason'],
              confidence: maybe(row.confidence),
              ...known('pickedBy', row.picked_by),
              ...known('entryMcapUsd', maybe(row.entry_mcap_usd)),
              ...(row.is_practice ? { isPractice: true } : {}),
              ...known('fitPct', maybe(row.fit_pct)),
              ...known('pool', row.pool),
              ...known('projection', storyOf(row.story).projection ?? null),
            },
          ]
        : [],
    ),
    positions: trades.flatMap((row) => {
      if (row.status !== 'open') return []
      const story = storyOf(row.story)
      return [
        {
          id: row.id,
          strategy: strategyOf(row.strategy_version_id),
          mint: row.mint,
          symbol: row.symbol ?? '',
          icon: story.icon ?? null,
          pairAddress: story.pairAddress ?? null,
          openedAt: row.opened_at.getTime(),
          entryPrice: number(row.entry_price!),
          costUsd: number(row.cost_usd),
          tokens: number(row.tokens!),
          tokensRemaining: number(row.tokens_left!),
          realizedUsd: maybe(row.realized_usd) ?? 0,
          feesUsd: number(row.fees_usd),
          peakPrice: maybe(row.best_price) ?? number(row.entry_price!),
          lastPrice: number(row.last_price!),
          lastPriceAt: (row.last_price_at ?? row.opened_at).getTime(),
          takeProfitsHit: row.targets_hit ?? 0,
          liquidityUsd: maybe(row.liquidity_usd) ?? 0,
          confidence: maybe(row.confidence),
          decisionId: row.decision_id,
          ...known('lowPrice', maybe(row.worst_price)),
          ...known('launchpadId', story.launchpadId ?? null),
          ...known('silentMs', story.silentMs ?? null),
          ...known('doubtsLiquidity', story.doubtsLiquidity ?? null),
          ...known('roundTripPct', maybe(row.round_trip_pct)),
          ...known('pickedBy', row.picked_by),
          ...known('entryMcapUsd', maybe(row.entry_mcap_usd)),
          ...(row.is_practice ? { isPractice: true } : {}),
          ...known('fitPct', maybe(row.fit_pct)),
          ...known('pool', row.pool),
          ...known('projection', story.projection ?? null),
          ...known('exitPlan', story.exitPlan ?? null),
        },
      ]
    }),
    equity: equity.map((row) => ({
      at: row.at.getTime(),
      pool: row.number!,
      equityUsd: number(row.value_usd),
    })),
    decisions: decisions.map((row) => {
      const own = answersOf.get(row.id) ?? []
      return {
        id: row.id,
        at: row.at.getTime(),
        mint: row.mint,
        symbol: row.symbol ?? '',
        priceUsd: number(row.price_usd),
        score: number(row.score),
        answers: own.flatMap((answer): JudgeAnswer[] =>
          answer.error === null
            ? [
                {
                  provider: answer.provider as JudgeAnswer['provider'],
                  seat: answer.seat,
                  model: answer.model ?? '',
                  pUpFirst: number(answer.p_up_first!),
                  pMoveAlreadySpent: number(answer.p_move_spent!),
                  pManipulated: number(answer.p_manipulated!),
                  bestStrategy: answer.best_strategy as JudgeAnswer['bestStrategy'],
                  note: answer.note ?? '',
                  latencyMs: answer.latency_ms,
                  tokens: answer.tokens ?? 0,
                  ...(answer.briefing ? { briefing: answer.briefing } : {}),
                },
              ]
            : [],
        ),
        failures: own.flatMap((answer): JudgeFailure[] =>
          answer.error === null
            ? []
            : [
                {
                  provider: answer.provider as JudgeFailure['provider'],
                  seat: answer.seat,
                  error: answer.error,
                  latencyMs: answer.latency_ms,
                },
              ],
        ),
        confidence: maybe(row.confidence),
        action: row.action as Decision['action'],
        reason: row.reason,
        strategies: row.strategies as StrategyId[],
        outcome: row.outcome,
        resolvedAt: row.resolved_at?.getTime() ?? null,
        ...(row.target_pct === null || row.stop_pct === null || row.within_minutes === null
          ? {}
          : {
              question: {
                ...{ targetPct: number(row.target_pct), stopPct: number(row.stop_pct) },
                minutes: row.within_minutes,
              },
            }),
      }
    }),
    picks: picks.map((row) => ({
      mint: row.mint,
      group: row.place as FeedPick['group'],
      at: row.at.getTime(),
      priceUsd: number(row.price_usd),
      outcome: row.outcome as FeedPick['outcome'],
      changePct: maybe(row.change_pct),
      ...known('facts', row.facts),
    })),
    tryouts: tryouts.map((row) => {
      const measured = (field: string, value: unknown) =>
        row.unknown_fields.includes(field) ? {} : { [field]: value }
      return {
        id: row.id,
        strategy: strategyOf(row.strategy_version_id),
        mint: row.mint,
        at: row.at.getTime(),
        priceUsd: number(row.price_usd),
        status: row.status as Tryout['status'],
        position: row.position as Position | null,
        resultPct: maybe(row.result_pct),
        upFirst: row.up_first as Tryout['upFirst'],
        ...known('checkedAt', row.checked_at?.getTime() ?? null),
        ...measured('launchpad', row.launchpad_label),
        ...measured('bundledPct', maybe(row.bundled_pct)),
        ...measured('listings', row.listings),
        ...measured('newestListingDays', maybe(row.newest_listing_days)),
        ...measured('peakPct', maybe(row.peak_pct)),
        ...measured('endPct', maybe(row.end_pct)),
        ...known('pick', row.pick as Tryout['pick'] | null),
        ...known('exitPlan', row.exit_plan as Tryout['exitPlan'] | null),
      }
    }),
    calls: calls.map((row) => ({
      at: row.at.getTime(),
      provider: row.provider,
      tokens: row.tokens,
      id: row.id,
      latencyMs: row.latency_ms,
      ok: row.is_ok,
      model: row.model,
      job: row.job,
      tokensIn: row.tokens_in,
      tokensOut: row.tokens_out,
      costUsd: maybe(row.cost_usd),
    })),
  }
}

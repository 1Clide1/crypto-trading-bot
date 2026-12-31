import type {
  Account,
  CoinOrigin,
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
} from '../../shared/types.ts'
import type { Database } from './connect.ts'
import type { UsageCall } from './records.ts'

const number = (value: string) => Number(value)
const maybe = (value: string | null) => (value === null ? null : Number(value))
const strategyOf = (versionId: string) => versionId.split('@')[0] as StrategyId
/** Leaves a field out instead of filling it in, when it was never known. */
const known = <Value>(name: string, value: Value | null) =>
  value === null ? {} : { [name]: value }

/** Everything the running app needs to remember, read back in the app's own form. */
export interface History {
  accounts: Account[]
  trades: Trade[]
  positions: Position[]
  equity: EquityPoint[]
  decisions: Decision[]
  picks: FeedPick[]
  tryouts: Tryout[]
  calls: UsageCall[]
  origins: CoinOrigin[]
  earlyRises: EarlyRiseRecord[]
  /** null when nothing was ever saved. */
  settings: unknown
  live: unknown
}

export async function readHistory(db: Database, callsSince: number): Promise<History> {
  const banks = db.selectFrom('pools').where('kind', '=', 'bank').where('status', '<>', 'closed')
  const [
    accounts,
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
  ] = await Promise.all([
    banks.selectAll().orderBy('id').execute(),
    db
      .selectFrom('trades')
      .innerJoin('coins', 'coins.mint', 'trades.mint')
      .selectAll('trades')
      .select('coins.symbol')
      .where('trades.pool_id', 'in', banks.select('id'))
      .where('trades.status', '<>', 'void')
      .orderBy('trades.closed_at')
      .orderBy('trades.opened_at')
      .execute(),
    db
      .selectFrom('pool_values')
      .innerJoin('pools', 'pools.id', 'pool_values.pool_id')
      .select(['pool_values.at', 'pool_values.value_usd', 'pools.strategy_id'])
      .where('pool_values.pool_id', 'in', banks.select('id'))
      .orderBy('pool_values.at')
      .execute(),
    db
      .selectFrom('decisions')
      .innerJoin('coins', 'coins.mint', 'decisions.mint')
      .selectAll('decisions')
      .select('coins.symbol')
      .orderBy('decisions.at')
      .execute(),
    db.selectFrom('model_answers').selectAll().orderBy('decision_id').orderBy('place').execute(),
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
    earlyRises: earlyRises.map((row) => ({
      mint: row.mint,
      symbol: row.symbol ?? '',
      bornAt: row.created_at!.getTime(),
      verdict: row.early_rise === 'jumped' ? 'jumped' : 'fine',
      peakUsd: number(row.early_peak_usd!),
      checkedAt: row.early_checked_at!.getTime(),
    })),
    accounts: accounts.map((row) => ({
      strategy: row.strategy_id as StrategyId,
      startUsd: number(row.start_usd),
      cashUsd: number(row.cash_usd),
      dayStartEquityUsd: number(row.day_start_usd),
      ...known('dayStartedAt', row.day_started_at?.getTime() ?? null),
      equityUsd: number(row.value_usd),
    })),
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
            },
          ]
        : [],
    ),
    positions: trades.flatMap((row) => {
      if (row.status !== 'open') return []
      const story = (row.story ?? {}) as Partial<
        Pick<Position, 'icon' | 'pairAddress' | 'silentMs' | 'doubtsLiquidity' | 'launchpadId'>
      >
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
        },
      ]
    }),
    equity: equity.map((row) => ({
      at: row.at.getTime(),
      strategy: row.strategy_id as StrategyId,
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
        ...measured('peakPct', maybe(row.peak_pct)),
        ...measured('endPct', maybe(row.end_pct)),
      }
    }),
    calls: calls.map((row) => ({
      at: row.at.getTime(),
      provider: row.provider,
      tokens: row.tokens,
      latencyMs: row.latency_ms,
      ok: row.is_ok,
    })),
  }
}

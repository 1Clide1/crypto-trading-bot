import type { ColumnType, Generated } from 'kysely'

/** Exact in the database. It arrives as text, so no digits are lost on the way. */
type Exact = ColumnType<string, number | string, number | string>
type MaybeExact = ColumnType<string | null, number | string | null, number | string | null>
type Json = ColumnType<unknown, string | null, string | null>

interface Candle {
  series_id: number
  at: Date
  open: Exact
  high: Exact
  low: Exact
  close: Exact
  volume_usd: MaybeExact
}

/** Only these write to the real database. Anything else came from a test, and is removed. */
export const PRICE_SOURCE = 'jupiter'
export const CANDLE_SOURCES = ['geckoterminal', 'coinbase'] as const

export interface Tables {
  candle_series: {
    id: Generated<number>
    mint: string | null
    benchmark: string | null
    minutes: number
    source: string
    read_at: Date | null
    note: string | null
  }
  candles: Candle
  'blind.candles': Candle
  'blind.blocks': {
    id: string
    from_at: Date
    to_at: Date
    versions_tested: Generated<number>
    opened_at: Date | null
  }
  launchpads: {
    id: string
    name: string
    jupiter_label: string | null
    released_on: Date | null
    date_note: string | null
    source_url: string | null
    is_active: boolean | null
    access: Generated<string>
    added_at: Generated<Date>
    access_changed_at: Date | null
  }
  launchpad_switches: { launchpad_id: string; at: Date; was: string; access: string }
  coins: {
    mint: string
    symbol: string | null
    name: string | null
    launchpad_id: string | null
    origin: Generated<string>
    origin_checked_at: Date | null
    token_program: string | null
    transfer_fee_pct: MaybeExact
    created_at: Date | null
    first_seen_at: Generated<Date>
    early_rise: string | null
    early_peak_usd: MaybeExact
    early_checked_at: Date | null
    listings_checked_at: Date | null
  }
  prices: {
    mint: string
    at: Date
    source: string
    price_usd: Exact
    mcap_usd: MaybeExact
    liquidity_usd: MaybeExact
    change_5m_pct: MaybeExact
    change_1h_pct: MaybeExact
    change_24h_pct: MaybeExact
    buys_5m: number | null
    sells_5m: number | null
    buy_volume_5m_usd: MaybeExact
    sell_volume_5m_usd: MaybeExact
    holders: number | null
    top_holders_pct: MaybeExact
    in_feed: boolean | null
  }
  exchange_listings: {
    mint: string
    exchange: string
    first_seen_at: Date
    is_new: boolean
    gone_at: Date | null
  }
  backtests: {
    id: string
    at: Date
    strategy_version_id: string | null
    stage: string
    trades: number
    average_pct: MaybeExact
    won_pct: MaybeExact
    has_passed: boolean | null
    details: Json
  }
  projections: {
    id: string
    at: Date
    kind: string
    decision_id: string | null
    pool_id: number | null
    strategy_version_id: string | null
    days: MaybeExact
    target_first: MaybeExact
    low: Exact
    middle: Exact
    high: Exact
    based_on: number
    actual: MaybeExact
    resolved_at: Date | null
  }
  market_moods: {
    at: Date
    fear_greed: number | null
    btc_share_pct: MaybeExact
    total_usd: MaybeExact
    beat_btc_pct: MaybeExact
    watched: Json
  }
  coin_earnings: {
    mint: string
    checked_at: Date
    name: string
    revenue_30d_usd: MaybeExact
    to_holders_30d_usd: MaybeExact
  }
  model_trials: {
    mint: string
    at: Date
    provider: string
    model: string
    p_up_first: MaybeExact
    latency_ms: number
    cost_usd: MaybeExact
    error: string | null
    is_later: Generated<boolean>
  }
  model_questions: { mint: string; at: Date; prompt: string }
  coin_looks: {
    mint: string
    at: Date
    reason: string
    price_usd: Exact
    outcome: Generated<string>
    hour_pct: MaybeExact
  }
  bundler_checks: {
    id: string
    mint: string
    at: Date
    source: string
    wallets: number | null
    groups: number | null
    held_pct: MaybeExact
    launch_bought_pct: MaybeExact
    direction: string | null
    problem: string | null
    group_shares: Json
  }
  tracked_wallets: {
    address: string
    label: string | null
    sources: string[]
    status: string
    trades_30d: number | null
    launchpad_split: Json
    added_at: Generated<Date>
    checked_at: Date | null
    note: string | null
    gaps: ColumnType<unknown, string | undefined, string>
  }
  wallet_trades: {
    signature: string
    wallet: string
    mint: string
    side: string
    at: Date
    seen_at: Date
    tokens: Exact
    price_usd: MaybeExact
    amount_usd: MaybeExact
  }
  strategies: { id: string; name: string; style: string; evidence: string | null }
  agent_exams: {
    id: string
    at: Date
    provider: string
    model: string
    job: string
    together: number
    asked: number
    right_answers: number
    unusable: number
    usual_ms: number | null
    slow_ms: number | null
    example: string | null
  }
  improvements: {
    id: string
    at: Date
    area: string
    idea: string
    change: Json
    fingerprint: string
    status: string
    reason: string | null
    from_version: string | null
    to_version: string | null
    finished_at: Date | null
  }
  strategy_versions: {
    id: string
    strategy_id: string
    version: number
    settings: Json
    status: Generated<string>
    parent_id: string | null
    created_at: Generated<Date>
    created_by: string
    reason: string | null
  }
  pools: {
    id: Generated<number>
    kind: string
    strategy_id: string | null
    start_usd: Exact
    cash_usd: Exact
    day_start_usd: Exact
    day_started_at: Date | null
    value_usd: Exact
    status: Generated<string>
    started_at: Generated<Date>
    ended_at: Date | null
    note: string | null
    number: number | null
    end_reason: string | null
    active_version_id: string | null
    strategy_since: Date | null
    strategy_start_usd: MaybeExact
    strategy_start_by_hand_usd: ColumnType<string, number | undefined, number>
    peak_usd: MaybeExact
  }
  strategy_switches: {
    id: string
    pool_id: number
    at: Date
    from_version: string | null
    to_version: string
    trigger: string
    reason: string
    chosen_by: string
    pool_usd: Exact
  }
  pool_values: { pool_id: number; at: Date; value_usd: Exact }
  decisions: {
    id: string
    at: Date
    mint: string
    strategy_version_id: string | null
    shortlist_id: string | null
    price_usd: Exact
    score: Exact
    confidence: MaybeExact
    action: string
    reason: string
    strategies: string[]
    outcome: boolean | null
    resolved_at: Date | null
    target_pct: MaybeExact
    stop_pct: MaybeExact
    within_minutes: number | null
  }
  system_checks: {
    id: string
    at: Date
    part: string
    status: string
    reason: string
    took_ms: number | null
  }
  briefings: {
    id: string
    at: Date
    role: string
    provider: string | null
    tokens: number | null
    content: string
  }
  model_answers: {
    decision_id: string
    place: number
    provider: string
    seat: string
    model: string | null
    briefing_id: string | null
    p_up_first: MaybeExact
    p_move_spent: MaybeExact
    p_manipulated: MaybeExact
    best_strategy: string | null
    note: string | null
    error: string | null
    latency_ms: number
    tokens: number | null
  }
  trades: {
    id: string
    pool_id: number
    strategy_version_id: string
    mint: string
    decision_id: string | null
    status: string
    opened_at: Date
    closed_at: Date | null
    cost_usd: Exact
    fees_usd: Exact
    entry_price: MaybeExact
    entry_mcap_usd: MaybeExact
    tokens: MaybeExact
    tokens_left: MaybeExact
    realized_usd: MaybeExact
    best_price: MaybeExact
    worst_price: MaybeExact
    last_price: MaybeExact
    last_price_at: Date | null
    targets_hit: number | null
    liquidity_usd: MaybeExact
    round_trip_pct: MaybeExact
    confidence: MaybeExact
    picked_by: string | null
    is_practice: boolean
    fit_pct: MaybeExact
    proceeds_usd: MaybeExact
    pnl_usd: MaybeExact
    pnl_pct: MaybeExact
    exit_reason: string | null
    void_reason: string | null
    story: Json
  }
  trade_costs: {
    trade_id: string
    at: Date
    side: string
    fee_usd: Exact
    impact_pct: MaybeExact
    is_estimate: boolean
  }
  background_trades: {
    id: string
    strategy_version_id: string
    mint: string
    at: Date
    price_usd: Exact
    status: string
    result_pct: MaybeExact
    up_first: string
    peak_pct: MaybeExact
    end_pct: MaybeExact
    checked_at: Date | null
    launchpad_label: string | null
    bundled_pct: MaybeExact
    listings: number | null
    newest_listing_days: MaybeExact
    position: Json
    unknown_fields: Generated<string[]>
    pick: Json
    exit_plan: Json
  }
  feed_picks: {
    id: string
    mint: string
    place: string
    at: Date
    price_usd: Exact
    outcome: string
    change_pct: MaybeExact
    facts: Json
  }
  usage_calls: {
    id: string
    at: Date
    provider: string
    tokens: number
    latency_ms: number
    is_ok: boolean
    model: string | null
    job: string | null
    tokens_in: number | null
    tokens_out: number | null
    cost_usd: MaybeExact
  }
  uptime: { started_at: Date; last_seen_at: Date; end_reason: string | null }
  data_issues: {
    id: string
    at: Date
    source: string
    reason: string
    record: Json
    resolved_at: Date | null
    resolution: string | null
  }
  settings: { id: string; value: Json; changed_at: Date }
  live_ledgers: { id: string; value: Json; changed_at: Date }
}

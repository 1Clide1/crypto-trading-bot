import { PAPER_IDS } from '../../shared/types.ts'
import type { TrackedWallet, WalletTrade } from '../../shared/wallets.ts'
import type { Transaction } from 'kysely'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type {
  BundlerCheck,
  CheckedPart,
  CoinListings,
  CoinOrigin,
  Decision,
  EquityPoint,
  EarlyRiseRecord,
  FeedPick,
  LaunchpadAccess,
  Pool,
  Position,
  Settings,
  StrategyId,
  StrategySwitch,
  Trade,
  Tryout,
} from '../../shared/types.ts'
import { LAUNCHPADS } from '../../shared/launchpads.ts'
import type { CoinEarnings, MarketMood } from '../../shared/market.ts'
import { LOOK_REASONS } from '../../shared/looks.ts'
import type { CoinLook, LookReason } from '../../shared/looks.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { TrialAnswer, TrialQuestion } from '../agents/judges.ts'
import type { LiveLedger } from '../live/broker.ts'
import { writeCandles } from './candles.ts'
import type { CandleRecord } from './candles.ts'
import { CANDLE_SOURCES, PRICE_SOURCE } from './tables.ts'
import type { Tables } from './tables.ts'

export interface UsageCall {
  /** Missing in what was saved before each call had one. */
  id?: string
  at: number
  provider: string
  tokens: number
  latencyMs: number
  ok: boolean
  model: string | null
  job: string | null
  tokensIn: number | null
  tokensOut: number | null
  /** null: the provider does not say. */
  costUsd: number | null
}
/** Every kind of record the app saves, under the name it waits in the queue with. */
export interface Records {
  settings: Settings
  pool: Pool
  strategySwitch: StrategySwitch
  decision: Decision
  position: Position
  trade: Trade
  equity: EquityPoint
  call: UsageCall
  pick: FeedPick
  tryout: Tryout
  live: LiveLedger
  origin: CoinOrigin
  earlyRise: EarlyRiseRecord
  bundlerCheck: BundlerCheck
  listing: CoinListings
  look: CoinLook
  mood: MarketMood
  trial: TrialAnswer & { mint: string; at: number; isLater: boolean }
  question: TrialQuestion
  earnings: CoinEarnings
  check: CheckedPart & { id: string; at: number }
  wallet: TrackedWallet
  walletTrade: WalletTrade
  candles: CandleRecord
  price: {
    mint: string
    symbol: string
    at: number
    priceUsd: number
    mcapUsd: number
    liquidityUsd: number
    m5Pct: number | null
    h1Pct: number | null
    h24Pct: number | null
    buys: number
    sells: number
    buyVolumeUsd: number
    sellVolumeUsd: number
    holders: number | null
    topHoldersPct: number | null
    launchpadId: string | null
    /** False when it had left the lists and was only followed. */
    inFeed?: boolean
  }
  uptime: { startedAt: number; lastSeenAt: number; endReason: string | null }
  /** The user turned a launchpad on or off. */
  switch: { launchpadId: string; at: number; was: LaunchpadAccess; access: LaunchpadAccess }
  cost: {
    tradeId: string
    at: number
    side: 'buy' | 'sell'
    feeUsd: number
    impactPct: number
    /** True when no live quote was available, so the usual costs were assumed. */
    isEstimate: boolean
  }
  /** Closes the current balances so new ones can start. Nothing is deleted. */
  restart: { at: number; lastPool: number }
}
export type Kind = keyof Records

const EARLIEST = Date.UTC(2024, 0, 1)
const LATEST = Date.UTC(2100, 0, 1)
const time = z.number().int().min(EARLIEST).max(LATEST)
const price = z.number().positive()
const amount = z.number().nonnegative()
const chance = z.number().min(0).max(1)
const percent = z.number().min(0).max(100)
/** Nothing can lose more than all of it. */
const change = z.number().min(-100)
const text = z.string()
const strategy = z.enum(['scalp', 'pullback', 'runner', 'rebound', ...PAPER_IDS])
const access = z.enum(['off', 'test', 'full'])
const provider = z.enum(['claude', 'grok', 'openai', 'gemini', 'local'])
const pickedBy = z.enum(['rule', 'agents', 'both', 'user'])

export const exitPlan = z
  .strictObject({
    stakeOutPct: z.number().positive().optional(),
    stakeProfitPct: z.number().nonnegative().optional(),
    afterStakeTrailPct: z.number().positive().lt(100).optional(),
    stopPct: z.number().positive().max(100),
    takeProfits: z.array(
      z.strictObject({ atPct: z.number().positive(), sellFraction: z.number().positive().max(1) }),
    ),
    trail: z
      .strictObject({ armPct: z.number().positive(), trailPct: z.number().positive() })
      .nullable(),
    maxHoldMinutes: z.number().positive(),
  })
  .refine(
    (plan) =>
      plan.stakeOutPct === undefined
        ? plan.stakeProfitPct === undefined && plan.afterStakeTrailPct === undefined
        : plan.stakeProfitPct !== undefined &&
          plan.stakeProfitPct < plan.stakeOutPct &&
          plan.afterStakeTrailPct !== undefined &&
          plan.trail !== null &&
          !plan.takeProfits.length,
    'Incomplete or conflicting stake recovery plan',
  )
const projection = z.strictObject({
  targetPct: change,
  targetFirstPct: percent.nullable(),
  lowPct: change,
  middlePct: change,
  highPct: change,
  basedOn: z.number().int().positive(),
  alike: text.min(1),
})

const position = z.strictObject({
  id: text.min(1),
  strategy,
  mint: text.min(1),
  symbol: text,
  icon: text.nullable(),
  pairAddress: text.nullable(),
  openedAt: time,
  entryPrice: price,
  costUsd: price,
  tokens: price,
  tokensRemaining: amount,
  realizedUsd: amount,
  feesUsd: amount,
  peakPrice: price,
  lowPrice: price.optional(),
  lastPrice: price,
  lastPriceAt: time,
  takeProfitsHit: z.number().int().nonnegative(),
  liquidityUsd: amount,
  confidence: chance.nullable(),
  decisionId: text.nullable(),
  roundTripPct: amount.optional(),
  pickedBy: pickedBy.optional(),
  entryMcapUsd: price.optional(),
  launchpadId: text.optional(),
  isPractice: z.boolean().optional(),
  fitPct: percent.optional(),
  exitPlan: exitPlan.optional(),
  projection: projection.optional(),
  pool: z.number().int().positive().optional(),
  silentMs: amount.optional(),
  doubtsLiquidity: z.literal(true).optional(),
})
const hasNoExtraTokens = (value: { tokens: number; tokensRemaining: number }) =>
  value.tokensRemaining <= value.tokens

/** A trade can be this far from its own sums because of how computers round. */
const ROUNDING_USD = 0.000001

/** The same text always has the same id. */
const briefingId = (content: string) =>
  createHash('sha256').update(content).digest('hex').slice(0, 32)

const answer = z.strictObject({
  provider,
  seat: text,
  model: text,
  pUpFirst: chance,
  pMoveAlreadySpent: chance,
  pManipulated: chance,
  bestStrategy: z.union([strategy, z.literal('none')]),
  note: text,
  latencyMs: amount,
  tokens: amount,
  briefing: text.min(1).optional(),
})
const failure = z.strictObject({ provider, seat: text, error: text, latencyMs: amount })

const facts = z.strictObject({
  m5Pct: change.nullable(),
  h1Pct: change.nullable(),
  h6Pct: change.nullable(),
  h24Pct: change.nullable(),
  buySharePct: percent.nullable(),
  traders: amount,
  organicScore: z.number().nullable(),
  topHoldersPct: percent.nullable(),
  liquidityUsd: amount,
  mcapUsd: amount,
  ageMinutes: amount.nullable(),
  launchpad: text.nullable(),
})

/** The first of two checks. The second is the database's own types, ranges and links. */
export const SCHEMAS: { [Name in Kind]: z.ZodType<Records[Name]> } = {
  settings: z.record(
    text,
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.record(text, access),
      z.record(text, z.boolean()),
      z.array(text),
      z.array(z.strictObject({ mint: text.min(1), symbol: text, name: text })),
      z.null(),
    ]),
  ) as never,
  pool: z.strictObject({
    number: z.number().int().positive(),
    strategy,
    startUsd: price,
    cashUsd: amount,
    equityUsd: amount,
    peakUsd: amount,
    dayStartEquityUsd: amount,
    dayStartedAt: time,
    startedAt: time,
    endedAt: time.nullable(),
    strategySince: time,
    strategyStartUsd: amount,
    byHandAtStartUsd: z.number().optional(),
  }),
  strategySwitch: z
    .strictObject({
      id: text.min(1),
      pool: z.number().int().positive(),
      at: time,
      from: strategy.nullable(),
      to: strategy,
      trigger: z.enum(['start', 'refill', 'backtest', 'failures', 'drop']),
      reason: text.min(1),
      chosenBy: z.union([provider, z.literal('code')]),
      poolUsd: amount,
    })
    .refine(({ from, to }) => from !== to, { error: 'It changes to the same strategy.' }),
  decision: z
    .strictObject({
      id: text.min(1),
      at: time,
      mint: text.min(1),
      symbol: text,
      priceUsd: price,
      score: percent,
      answers: z.array(answer),
      failures: z.array(failure),
      confidence: chance.nullable(),
      action: z.enum(['buy', 'skip']),
      reason: text,
      strategies: z.array(strategy),
      outcome: z.boolean().nullable(),
      resolvedAt: time.nullable(),
      question: z
        .strictObject({ targetPct: price, stopPct: price, minutes: z.number().int().positive() })
        .optional(),
    })
    .refine(({ outcome, resolvedAt }) => outcome === null || resolvedAt !== null, {
      error: 'A graded decision needs the time it was graded.',
    }),
  position: position.refine(hasNoExtraTokens, { error: 'It holds more than it bought.' }),
  trade: z
    .strictObject({
      id: text.min(1),
      strategy,
      mint: text.min(1),
      symbol: text,
      openedAt: time,
      closedAt: time,
      costUsd: price,
      proceedsUsd: amount,
      pnlUsd: z.number(),
      pnlPct: change,
      feesUsd: amount,
      exitReason: z.enum([
        'strategy',
        'stop',
        'take-profit',
        'trail',
        'time',
        'stale-data',
        'usage-limit',
        'manual',
        'kill-switch',
        'daily-loss',
        'shutdown',
        'agent',
      ]),
      confidence: chance.nullable(),
      pickedBy: pickedBy.optional(),
      entryMcapUsd: price.optional(),
      isPractice: z.boolean().optional(),
      fitPct: percent.optional(),
      pool: z.number().int().positive().optional(),
      projection: projection.optional(),
    })
    .refine(({ openedAt, closedAt }) => closedAt >= openedAt, {
      error: 'It closed before it opened.',
    })
    .refine(
      ({ pnlUsd, proceedsUsd, costUsd }) =>
        Math.abs(pnlUsd - (proceedsUsd - costUsd)) < ROUNDING_USD,
      { error: 'The profit is not what came back minus what it cost.' },
    ),
  equity: z.strictObject({ at: time, pool: z.number().int().positive(), equityUsd: amount }),
  call: z.strictObject({
    id: text.optional(),
    at: time,
    provider,
    tokens: amount,
    latencyMs: amount,
    ok: z.boolean(),
    model: text.nullable(),
    job: text.nullable(),
    tokensIn: amount.nullable(),
    tokensOut: amount.nullable(),
    costUsd: amount.nullable(),
  }),
  pick: z
    .strictObject({
      mint: text.min(1),
      group: z.enum(['ready', 'top', 'rest']),
      at: time,
      priceUsd: price,
      outcome: z.enum(['pending', 'known', 'missed']),
      changePct: change.nullable(),
      facts: facts.optional(),
    })
    .refine(({ outcome, changePct }) => (outcome === 'known') === (changePct !== null), {
      error: 'A result needs a change, and only a result has one.',
    }),
  tryout: z.strictObject({
    id: text.min(1),
    strategy,
    mint: text.min(1),
    at: time,
    priceUsd: price,
    status: z.enum(['open', 'done', 'missed']),
    position: position.nullable(),
    resultPct: change.nullable(),
    upFirst: z.enum(['pending', 'yes', 'no', 'neither']),
    launchpad: text.nullable().optional(),
    bundledPct: percent.nullable().optional(),
    listings: amount.int().nullable().optional(),
    newestListingDays: amount.nullable().optional(),
    checkedAt: time.optional(),
    peakPct: amount.optional(),
    endPct: change.nullable().optional(),
    pick: z
      .strictObject({
        ...{ provider, model: text.min(1), priority: percent },
        among: z.number().int().positive(),
      })
      .optional(),
    exitPlan: exitPlan.optional(),
  }),
  live: z.looseObject({
    address: text.nullable(),
    buying: z.unknown(),
    holdings: z.array(z.unknown()),
    trades: z.array(z.unknown()),
  }) as never,
  listing: z.strictObject({
    mint: text.min(1),
    symbol: text,
    checkedAt: time,
    on: z.array(
      z.strictObject({
        exchange: text.min(1),
        firstSeenAt: time,
        goneAt: time.nullable(),
        isNew: z.boolean(),
      }),
    ),
  }),
  candles: z
    .strictObject({
      mint: text.min(1).nullable(),
      benchmark: z.enum(['BTC', 'SOL']).nullable(),
      minutes: z.number().int().positive(),
      source: z.enum(CANDLE_SOURCES),
      bars: z.array(
        z
          .strictObject({
            at: time,
            open: price,
            high: price,
            low: price,
            close: price,
            volumeUsd: amount.nullable(),
          })
          .refine(
            ({ open, high, low, close }) =>
              high >= Math.max(open, close) && low <= Math.min(open, close),
            { error: 'A candle ends outside its own range.' },
          ),
      ),
      read: z.strictObject({ at: time, note: text }).nullable(),
    })
    .refine(({ mint, benchmark }) => (mint === null) !== (benchmark === null), {
      error: 'Candles belong to a coin or to something it is compared with.',
    }),
  trial: z.strictObject({
    ...{ mint: text.min(1), at: time, provider, model: text.min(1), pUpFirst: chance.nullable() },
    ...{ latencyMs: amount, costUsd: amount.nullable(), error: text.nullable() },
    // Missing in records from before there was an exam.
    isLater: z.boolean().default(false),
  }),
  question: z.strictObject({ mint: text.min(1), at: time, prompt: text.min(1) }),
  mood: z.strictObject({
    at: time,
    fearGreed: percent.int().nullable(),
    btcSharePct: percent.nullable(),
    totalUsd: amount.nullable(),
    beatBtcPct: percent.nullable(),
    watched: z.array(
      z.strictObject({
        ...{ id: text, symbol: text, priceUsd: price },
        ...{ dayPct: change.nullable(), weekPct: change.nullable(), monthPct: change.nullable() },
      }),
    ),
  }),
  check: z.strictObject({
    ...{ id: text.min(1), at: time, part: text.min(1), reason: text.min(1) },
    status: z.enum(['working', 'not-working', 'not-enough-data']),
    tookMs: amount.int(),
  }),
  earnings: z.strictObject({
    mint: text.min(1),
    name: text,
    // A project can also lose money.
    revenueUsd: z.number().nullable(),
    toHoldersUsd: z.number().nullable(),
    checkedAt: time,
  }),
  wallet: z.strictObject({
    ...{ address: text.min(32), label: text.min(1), sources: z.array(text).min(1) },
    status: z.enum(['candidate', 'on', 'off', 'dropped']),
    ...{ note: text, trades30d: amount.int(), split: z.record(text, percent) },
    ...{ addedAt: time, readTo: z.number().nonnegative() },
    gaps: z.array(time).optional(),
  }),
  walletTrade: z.strictObject({
    ...{ signature: text.min(1), wallet: text.min(32), mint: text.min(1), at: time, seenAt: time },
    ...{ side: z.enum(['buy', 'sell']), tokens: price, priceUsd: price, amountUsd: price },
  }),
  look: z.strictObject({
    mint: text.min(1),
    symbol: text,
    at: time,
    reason: z.enum(Object.keys(LOOK_REASONS) as LookReason[]),
    priceUsd: price,
  }),
  bundlerCheck: z
    .strictObject({
      id: text.min(1),
      mint: text.min(1),
      symbol: text,
      at: time,
      wallets: amount.int().nullable(),
      groups: z.array(z.strictObject({ wallets: amount.int(), heldPct: percent })).nullable(),
      heldPct: percent.nullable(),
      launchBoughtPct: percent.nullable(),
      direction: z.enum(['buying', 'selling', 'steady']).nullable(),
      problem: text.nullable(),
    })
    .refine(({ heldPct, problem }) => (heldPct === null) === (problem !== null), {
      error: 'A scan has a result or a problem.',
    }),
  earlyRise: z.strictObject({
    mint: text.min(1),
    symbol: text,
    bornAt: z.number().int().positive().max(LATEST),
    verdict: z.enum(['fine', 'jumped']),
    peakUsd: amount,
    checkedAt: time,
  }),
  origin: z.strictObject({
    mint: text.min(1),
    symbol: text,
    launchpadId: text.nullable(),
    checkedAt: time,
    transferFeePct: percent.nullable(),
  }),
  price: z.strictObject({
    mint: text.min(1),
    symbol: text,
    at: time,
    priceUsd: price,
    mcapUsd: amount,
    liquidityUsd: amount,
    m5Pct: change.nullable(),
    h1Pct: change.nullable(),
    h24Pct: change.nullable(),
    buys: amount,
    sells: amount,
    buyVolumeUsd: amount,
    sellVolumeUsd: amount,
    holders: amount.nullable(),
    topHoldersPct: percent.nullable(),
    launchpadId: text.nullable(),
    inFeed: z.boolean().optional(),
  }),
  uptime: z
    .strictObject({ startedAt: time, lastSeenAt: time, endReason: text.nullable() })
    .refine(({ startedAt, lastSeenAt }) => lastSeenAt >= startedAt, {
      error: 'It was last seen before it started.',
    }),
  switch: z.strictObject({ launchpadId: text, at: time, was: access, access }),
  cost: z.strictObject({
    tradeId: text.min(1),
    at: time,
    side: z.enum(['buy', 'sell']),
    feeUsd: amount,
    impactPct: amount,
    isEstimate: z.boolean(),
  }),
  restart: z.strictObject({ at: time, lastPool: z.number().int().nonnegative() }),
}

export const idOf: { [Name in Kind]: (record: Records[Name]) => string } = {
  settings: () => 'main',
  pool: (record) => String(record.number),
  strategySwitch: (record) => record.id,
  decision: (record) => record.id,
  position: (record) => record.id,
  trade: (record) => record.id,
  equity: (record) => `${record.pool}:${record.at}`,
  // Several can end in the same millisecond with the same figures.
  call: ({ id, provider, at, tokens, latencyMs, model, job, tokensIn }) =>
    id ?? [provider, at, tokens, latencyMs, model, job, tokensIn].join(':'),
  pick: (record) => `${record.group}:${record.mint}:${record.at}`,
  tryout: (record) => record.id,
  live: () => 'ledger',
  origin: (record) => record.mint,
  earlyRise: (record) => record.mint,
  bundlerCheck: (record) => record.id,
  listing: (record) => record.mint,
  mood: (record) => String(record.at),
  trial: ({ mint, at, model }) => [mint, at, model].join(':'),
  question: ({ mint, at }) => [mint, at].join(':'),
  earnings: (record) => record.mint,
  check: (record) => record.id,
  wallet: ({ address }) => address,
  walletTrade: ({ signature, wallet, mint, side }) => [signature, wallet, mint, side].join(':'),
  look: (record) => [record.reason, record.mint, record.at].join(':'),
  candles: ({ mint, benchmark, minutes, bars }) =>
    [mint ?? benchmark, minutes, bars[0]?.at ?? 'none'].join(':'),
  price: (record) => `${record.mint}:${record.at}`,
  uptime: (record) => String(record.startedAt),
  switch: (record) => `${record.launchpadId}:${record.at}`,
  cost: (record) => [record.tradeId, record.side, record.at].join(':'),
  restart: (record) => String(record.at),
}

/** One of our own checks refused the record while it was being saved. */
export class RefusedRecord extends Error {}

type Write = Transaction<Tables>
const on = (at: number) => new Date(at)
const maybeOn = (at: number | null | undefined) => (at == null ? null : new Date(at))
const json = (value: unknown) => (value == null ? null : JSON.stringify(value))
/** Until a strategy has more versions, everything it does belongs to its first. */
export const versionOf = (id: StrategyId) => `${id}@1`

async function knowCoin(trx: Write, mint: string, symbol: string | null = null) {
  await trx
    .insertInto('coins')
    .values({ mint, symbol })
    .onConflict((conflict) =>
      symbol === null
        ? conflict.doNothing()
        : conflict.column('mint').doUpdateSet({ symbol }).where('coins.symbol', 'is', null),
    )
    .execute()
}
/** A launchpad gets its row the first time it is met, as the app has it until the user changes it. */
async function knowLaunchpad(trx: Write, id: string) {
  const known = LAUNCHPADS.find((entry) => entry.id === id)
  await trx
    .insertInto('launchpads')
    .values({
      id,
      name: known?.name ?? id,
      jupiter_label: known?.jupiterLabel ?? null,
      released_on: known?.firstRelease ? new Date(known.firstRelease) : null,
      date_note: known?.dateNote ?? null,
      source_url: known?.sourceUrl ?? null,
      is_active: known?.stillActive ?? null,
      access: DEFAULT_SETTINGS.launchpads[id] ?? 'off',
      access_changed_at: null,
    })
    .onConflict((conflict) => conflict.doNothing())
    .execute()
}
/** Jupiter sometimes corrects a label, so the newest one counts. What Solana confirmed stays. */
async function placeCoin(trx: Write, mint: string, launchpadId: string | null | undefined) {
  if (!launchpadId) return
  await knowLaunchpad(trx, launchpadId)
  await trx
    .updateTable('coins')
    .set({ launchpad_id: launchpadId, origin: 'reported' })
    .where('mint', '=', mint)
    .where('origin', '<>', 'confirmed')
    .execute()
}
/** The pool that paid. A record from before there was one belongs to none. */
async function poolOf(trx: Write, number: number | undefined): Promise<number> {
  const pool = await trx
    .selectFrom('pools')
    .select('id')
    .where('kind', '=', 'pool')
    .where('number', '=', number ?? null)
    .executeTakeFirst()
  if (!pool) throw new RefusedRecord('There is no such pool.')
  return pool.id
}
const isKnown = async (trx: Write, decisionId: string | null) =>
  decisionId !== null &&
  (await trx
    .selectFrom('decisions')
    .select('id')
    .where('id', '=', decisionId)
    .executeTakeFirst()) !== undefined

/** Each saves one checked record. Saving the same one again changes nothing. */
export const WRITERS: { [Name in Kind]: (trx: Write, record: Records[Name]) => Promise<void> } = {
  settings: async (trx, record) => {
    const row = { value: json(record), changed_at: new Date() }
    await trx
      .insertInto('settings')
      .values({ id: 'main', ...row })
      .onConflict((conflict) => conflict.column('id').doUpdateSet(row))
      .execute()
  },
  pool: async (trx, record) => {
    const values = {
      start_usd: record.startUsd,
      cash_usd: record.cashUsd,
      day_start_usd: record.dayStartEquityUsd,
      day_started_at: on(record.dayStartedAt),
      value_usd: record.equityUsd,
      peak_usd: record.peakUsd,
      active_version_id: versionOf(record.strategy),
      strategy_since: on(record.strategySince),
      strategy_start_usd: record.strategyStartUsd,
      strategy_start_by_hand_usd: record.byHandAtStartUsd ?? 0,
      status: record.endedAt === null ? 'open' : 'closed',
      ended_at: maybeOn(record.endedAt),
      end_reason: record.endedAt === null ? null : 'empty',
    }
    await trx
      .insertInto('pools')
      .values({
        kind: 'pool',
        strategy_id: null,
        number: record.number,
        started_at: on(record.startedAt),
        note: null,
        ...values,
      })
      .onConflict((conflict) =>
        // A late copy cannot open a pool again.
        conflict.column('number').doUpdateSet(values).where('pools.status', '<>', 'closed'),
      )
      .execute()
  },
  strategySwitch: async (trx, record) => {
    await trx
      .insertInto('strategy_switches')
      .values({
        id: record.id,
        pool_id: await poolOf(trx, record.pool),
        at: on(record.at),
        from_version: record.from && versionOf(record.from),
        to_version: versionOf(record.to),
        trigger: record.trigger,
        reason: record.reason,
        chosen_by: record.chosenBy,
        pool_usd: record.poolUsd,
      })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  },
  decision: async (trx, record) => {
    await knowCoin(trx, record.mint, record.symbol)
    const row = {
      at: on(record.at),
      mint: record.mint,
      strategy_version_id: record.strategies[0] ? versionOf(record.strategies[0]) : null,
      shortlist_id: null,
      price_usd: record.priceUsd,
      score: record.score,
      confidence: record.confidence,
      action: record.action,
      reason: record.reason,
      strategies: record.strategies,
      outcome: record.outcome,
      resolved_at: maybeOn(record.resolvedAt),
      target_pct: record.question?.targetPct ?? null,
      stop_pct: record.question?.stopPct ?? null,
      within_minutes: record.question?.minutes ?? null,
    }
    await trx
      .insertInto('decisions')
      .values({ id: record.id, ...row })
      .onConflict((conflict) => conflict.column('id').doUpdateSet(row))
      .execute()
    await trx.deleteFrom('model_answers').where('decision_id', '=', record.id).execute()
    const read = record.answers.flatMap(({ provider: from, briefing }) =>
      briefing ? [{ provider: from, content: briefing, id: briefingId(briefing) }] : [],
    )
    // Agents that read the same share one copy.
    if (read.length)
      await trx
        .insertInto('briefings')
        .values(read.map((own) => ({ ...own, at: on(record.at), role: 'judge', tokens: null })))
        .onConflict((conflict) => conflict.doNothing())
        .execute()
    const unknown = {
      model: null,
      briefing_id: null,
      p_up_first: null,
      p_move_spent: null,
      p_manipulated: null,
      best_strategy: null,
      note: null,
      error: null,
      tokens: null,
    }
    const answers = [
      ...record.answers.map((given) => ({
        ...unknown,
        provider: given.provider,
        seat: given.seat,
        model: given.model,
        briefing_id: given.briefing ? briefingId(given.briefing) : null,
        p_up_first: given.pUpFirst,
        p_move_spent: given.pMoveAlreadySpent,
        p_manipulated: given.pManipulated,
        best_strategy: given.bestStrategy,
        note: given.note,
        latency_ms: Math.round(given.latencyMs),
        tokens: Math.round(given.tokens),
      })),
      ...record.failures.map((failed) => ({
        ...unknown,
        provider: failed.provider,
        seat: failed.seat,
        error: failed.error,
        latency_ms: Math.round(failed.latencyMs),
      })),
    ].map((row, place) => ({ decision_id: record.id, place, ...row }))
    if (answers.length) await trx.insertInto('model_answers').values(answers).execute()
  },
  position: async (trx, record) => {
    await knowCoin(trx, record.mint, record.symbol)
    await placeCoin(trx, record.mint, record.launchpadId)
    const row = {
      cost_usd: record.costUsd,
      fees_usd: record.feesUsd,
      tokens: record.tokens,
      tokens_left: record.tokensRemaining,
      realized_usd: record.realizedUsd,
      best_price: record.peakPrice,
      worst_price: record.lowPrice ?? null,
      last_price: record.lastPrice,
      last_price_at: on(record.lastPriceAt),
      targets_hit: record.takeProfitsHit,
      liquidity_usd: record.liquidityUsd,
      story: json({
        icon: record.icon,
        pairAddress: record.pairAddress,
        silentMs: record.silentMs,
        doubtsLiquidity: record.doubtsLiquidity,
        launchpadId: record.launchpadId,
        projection: record.projection,
        exitPlan: record.exitPlan,
      }),
    }
    await trx
      .insertInto('trades')
      .values({
        id: record.id,
        pool_id: await poolOf(trx, record.pool),
        strategy_version_id: versionOf(record.strategy),
        mint: record.mint,
        decision_id: (await isKnown(trx, record.decisionId)) ? record.decisionId : null,
        status: 'open',
        opened_at: on(record.openedAt),
        closed_at: null,
        entry_price: record.entryPrice,
        entry_mcap_usd: record.entryMcapUsd ?? null,
        round_trip_pct: record.roundTripPct ?? null,
        confidence: record.confidence,
        picked_by: record.pickedBy ?? null,
        is_practice: record.isPractice ?? false,
        fit_pct: record.fitPct ?? null,
        proceeds_usd: null,
        pnl_usd: null,
        pnl_pct: null,
        exit_reason: null,
        void_reason: null,
        ...row,
      })
      // A late copy of an open trade must not reopen it.
      .onConflict((conflict) =>
        conflict.column('id').doUpdateSet(row).where('trades.status', '=', 'open'),
      )
      .execute()
    const { projection: projected } = record
    if (projected)
      await trx
        .insertInto('projections')
        .values({
          id: record.id,
          at: on(record.openedAt),
          kind: 'trade',
          decision_id: (await isKnown(trx, record.decisionId)) ? record.decisionId : null,
          pool_id: await poolOf(trx, record.pool),
          strategy_version_id: versionOf(record.strategy),
          days: null,
          target_first: projected.targetFirstPct === null ? null : projected.targetFirstPct / 100,
          low: projected.lowPct,
          middle: projected.middlePct,
          high: projected.highPct,
          based_on: projected.basedOn,
          actual: null,
          resolved_at: null,
        })
        .onConflict((conflict) => conflict.column('id').doNothing())
        .execute()
  },
  trade: async (trx, record) => {
    await knowCoin(trx, record.mint, record.symbol)
    const row = {
      status: 'closed',
      closed_at: on(record.closedAt),
      fees_usd: record.feesUsd,
      proceeds_usd: record.proceedsUsd,
      pnl_usd: record.pnlUsd,
      pnl_pct: record.pnlPct,
      exit_reason: record.exitReason,
    }
    const unknown = {
      decision_id: null,
      entry_price: null,
      tokens: null,
      realized_usd: null,
      best_price: null,
      worst_price: null,
      last_price: null,
      last_price_at: null,
      targets_hit: null,
      liquidity_usd: null,
      round_trip_pct: null,
      void_reason: null,
      story: null,
    }
    await trx
      .insertInto('trades')
      .values({
        id: record.id,
        pool_id: await poolOf(trx, record.pool),
        strategy_version_id: versionOf(record.strategy),
        mint: record.mint,
        opened_at: on(record.openedAt),
        cost_usd: record.costUsd,
        entry_mcap_usd: record.entryMcapUsd ?? null,
        confidence: record.confidence,
        picked_by: record.pickedBy ?? null,
        is_practice: record.isPractice ?? false,
        fit_pct: record.fitPct ?? null,
        tokens_left: null,
        ...unknown,
        ...row,
      })
      .onConflict((conflict) =>
        conflict
          .column('id')
          .doUpdateSet({ ...row, tokens_left: 0, realized_usd: record.proceedsUsd })
          .where('trades.status', '=', 'open'),
      )
      .execute()
    // What really came of it, next to what was expected.
    await trx
      .updateTable('projections')
      .set({ actual: record.pnlPct, resolved_at: on(record.closedAt) })
      .where('id', '=', record.id)
      .where('kind', '=', 'trade')
      .execute()
  },
  equity: async (trx, record) => {
    await trx
      .insertInto('pool_values')
      .values({
        pool_id: await poolOf(trx, record.pool),
        at: on(record.at),
        value_usd: record.equityUsd,
      })
      .onConflict((conflict) => conflict.columns(['pool_id', 'at']).doNothing())
      .execute()
  },
  call: async (trx, record) => {
    await trx
      .insertInto('usage_calls')
      .values({
        id: idOf.call(record),
        at: on(record.at),
        provider: record.provider,
        tokens: Math.round(record.tokens),
        latency_ms: Math.round(record.latencyMs),
        is_ok: record.ok,
        model: record.model,
        job: record.job,
        tokens_in: record.tokensIn,
        tokens_out: record.tokensOut,
        cost_usd: record.costUsd,
      })
      .onConflict((conflict) => conflict.column('id').doNothing())
      .execute()
  },
  pick: async (trx, record) => {
    await knowCoin(trx, record.mint)
    const row = { outcome: record.outcome, change_pct: record.changePct }
    await trx
      .insertInto('feed_picks')
      .values({
        id: idOf.pick(record),
        mint: record.mint,
        place: record.group,
        at: on(record.at),
        price_usd: record.priceUsd,
        facts: json(record.facts),
        ...row,
      })
      .onConflict((conflict) => conflict.column('id').doUpdateSet(row))
      .execute()
  },
  tryout: async (trx, record) => {
    await knowCoin(trx, record.mint)
    const row = {
      status: record.status,
      result_pct: record.resultPct,
      up_first: record.upFirst,
      peak_pct: record.peakPct ?? null,
      end_pct: record.endPct ?? null,
      checked_at: maybeOn(record.checkedAt),
      launchpad_label: record.launchpad ?? null,
      bundled_pct: record.bundledPct ?? null,
      listings: record.listings ?? null,
      newest_listing_days: record.newestListingDays ?? null,
      position: json(record.position),
      // Older records never measured some things. That is not the same as measuring "none".
      unknown_fields: (
        ['launchpad', 'bundledPct', 'listings', 'newestListingDays', 'peakPct', 'endPct'] as const
      ).filter((field) => record[field] === undefined),
    }
    await trx
      .insertInto('background_trades')
      .values({
        id: record.id,
        strategy_version_id: versionOf(record.strategy),
        mint: record.mint,
        at: on(record.at),
        price_usd: record.priceUsd,
        pick: record.pick ? json(record.pick) : null,
        exit_plan: record.exitPlan ? json(record.exitPlan) : null,
        ...row,
      })
      .onConflict((conflict) => conflict.column('id').doUpdateSet(row))
      .execute()
  },
  live: async (trx, record) => {
    const row = { value: json(record), changed_at: new Date() }
    await trx
      .insertInto('live_ledgers')
      .values({ id: 'ledger', ...row })
      .onConflict((conflict) => conflict.column('id').doUpdateSet(row))
      .execute()
  },
  listing: async (trx, { mint, symbol, checkedAt, on: found }) => {
    await knowCoin(trx, mint, symbol)
    await trx
      .updateTable('coins')
      .set({ listings_checked_at: on(checkedAt) })
      .where('mint', '=', mint)
      .execute()
    await trx.deleteFrom('exchange_listings').where('mint', '=', mint).execute()
    if (!found.length) return
    await trx
      .insertInto('exchange_listings')
      .values(
        found.map(({ exchange, firstSeenAt, goneAt, isNew }) => ({
          mint,
          exchange,
          first_seen_at: on(firstSeenAt),
          is_new: isNew,
          gone_at: maybeOn(goneAt),
        })),
      )
      .execute()
  },
  candles: async (trx, record) => {
    if (record.mint) await knowCoin(trx, record.mint)
    await writeCandles(trx, record)
  },
  trial: async (trx, record) => {
    await knowCoin(trx, record.mint)
    await trx
      .insertInto('model_trials')
      .values({
        ...{ mint: record.mint, at: on(record.at), provider: record.provider },
        ...{ model: record.model, p_up_first: record.pUpFirst, error: record.error },
        ...{ latency_ms: Math.round(record.latencyMs), cost_usd: record.costUsd },
        is_later: record.isLater,
      })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  },
  question: async (trx, { mint, at, prompt }) => {
    await knowCoin(trx, mint)
    await trx
      .insertInto('model_questions')
      .values({ mint, at: on(at), prompt })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  },
  mood: async (trx, record) => {
    await trx
      .insertInto('market_moods')
      .values({
        at: on(record.at),
        fear_greed: record.fearGreed,
        btc_share_pct: record.btcSharePct,
        total_usd: record.totalUsd,
        beat_btc_pct: record.beatBtcPct,
        watched: json(record.watched),
      })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  },
  check: async (trx, { id, at, part, status, reason, tookMs }) => {
    await trx
      .insertInto('system_checks')
      .values({ id, at: on(at), part, status, reason, took_ms: tookMs })
      .onConflict((conflict) => conflict.column('id').doNothing())
      .execute()
  },
  earnings: async (trx, { mint, name, revenueUsd, toHoldersUsd, checkedAt }) => {
    await knowCoin(trx, mint)
    await trx
      .insertInto('coin_earnings')
      .values({
        mint,
        checked_at: on(checkedAt),
        name,
        revenue_30d_usd: revenueUsd,
        to_holders_30d_usd: toHoldersUsd,
      })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  },
  wallet: async (trx, wallet) => {
    const row = {
      ...{ label: wallet.label, sources: wallet.sources, status: wallet.status, note: wallet.note },
      ...{ trades_30d: wallet.trades30d, launchpad_split: json(wallet.split) },
      checked_at: on(wallet.readTo),
      gaps: JSON.stringify(wallet.gaps ?? []),
    }
    await trx
      .insertInto('tracked_wallets')
      .values({ address: wallet.address, added_at: on(wallet.addedAt), ...row })
      .onConflict((conflict) => conflict.column('address').doUpdateSet(row))
      .execute()
  },
  walletTrade: async (trx, trade) => {
    await knowCoin(trx, trade.mint)
    await trx
      .insertInto('wallet_trades')
      .values({
        ...{ signature: trade.signature, wallet: trade.wallet, mint: trade.mint, side: trade.side },
        ...{ at: on(trade.at), seen_at: on(trade.seenAt), tokens: trade.tokens },
        ...{ price_usd: trade.priceUsd, amount_usd: trade.amountUsd },
      })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  },
  look: async (trx, { mint, symbol, at, reason, priceUsd }) => {
    await knowCoin(trx, mint, symbol)
    await trx
      .insertInto('coin_looks')
      .values({ mint, at: on(at), reason, price_usd: priceUsd, hour_pct: null })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  },
  bundlerCheck: async (trx, record) => {
    await knowCoin(trx, record.mint, record.symbol)
    await trx
      .insertInto('bundler_checks')
      .values({
        id: record.id,
        mint: record.mint,
        at: on(record.at),
        source: 'rugcheck+solana',
        wallets: record.wallets,
        groups: record.groups?.length ?? null,
        group_shares: json(record.groups),
        held_pct: record.heldPct,
        launch_bought_pct: record.launchBoughtPct,
        direction: record.direction,
        problem: record.problem,
      })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  },
  earlyRise: async (trx, record) => {
    await knowCoin(trx, record.mint, record.symbol)
    await trx
      .updateTable('coins')
      .set({
        created_at: on(record.bornAt),
        early_rise: record.verdict,
        early_peak_usd: record.peakUsd,
        early_checked_at: on(record.checkedAt),
      })
      .where('mint', '=', record.mint)
      // Once a scam, always a scam.
      .where('early_rise', 'is distinct from', 'jumped')
      .execute()
  },
  origin: async (trx, record) => {
    await knowCoin(trx, record.mint, record.symbol)
    if (record.launchpadId) await knowLaunchpad(trx, record.launchpadId)
    await trx
      .updateTable('coins')
      .set({
        origin_checked_at: on(record.checkedAt),
        transfer_fee_pct: record.transferFeePct,
        ...(record.launchpadId ? { launchpad_id: record.launchpadId, origin: 'confirmed' } : {}),
      })
      .where('mint', '=', record.mint)
      .execute()
  },
  price: async (trx, record) => {
    await knowCoin(trx, record.mint, record.symbol)
    await placeCoin(trx, record.mint, record.launchpadId)
    await trx
      .insertInto('prices')
      .values({
        mint: record.mint,
        at: on(record.at),
        source: PRICE_SOURCE,
        price_usd: record.priceUsd,
        mcap_usd: record.mcapUsd,
        liquidity_usd: record.liquidityUsd,
        change_5m_pct: record.m5Pct,
        change_1h_pct: record.h1Pct,
        change_24h_pct: record.h24Pct,
        buys_5m: Math.round(record.buys),
        sells_5m: Math.round(record.sells),
        buy_volume_5m_usd: record.buyVolumeUsd,
        sell_volume_5m_usd: record.sellVolumeUsd,
        holders: record.holders === null ? null : Math.round(record.holders),
        top_holders_pct: record.topHoldersPct,
        in_feed: record.inFeed ?? null,
      })
      .onConflict((conflict) => conflict.doNothing())
      .execute()
  },
  uptime: async (trx, record) => {
    const row = { last_seen_at: on(record.lastSeenAt), end_reason: record.endReason }
    await trx
      .insertInto('uptime')
      .values({ started_at: on(record.startedAt), ...row })
      .onConflict((conflict) => conflict.column('started_at').doUpdateSet(row))
      .execute()
  },
  // The database keeps the switches too, because it refuses buys by itself.
  switch: async (trx, { launchpadId, at, was, access }) => {
    await knowLaunchpad(trx, launchpadId)
    const change = { was, access }
    await trx
      .insertInto('launchpad_switches')
      .values({ launchpad_id: launchpadId, at: on(at), ...change })
      .onConflict((conflict) => conflict.columns(['launchpad_id', 'at']).doUpdateSet(change))
      .execute()
    await trx
      .updateTable('launchpads')
      .set({ access, access_changed_at: on(at) })
      .where('id', '=', launchpadId)
      .where((where) =>
        where.or([
          where('access_changed_at', 'is', null),
          where('access_changed_at', '<=', on(at)),
        ]),
      )
      .execute()
  },
  cost: async (trx, record) => {
    await trx
      .insertInto('trade_costs')
      .values({
        trade_id: record.tradeId,
        at: on(record.at),
        side: record.side,
        fee_usd: record.feeUsd,
        impact_pct: record.impactPct,
        is_estimate: record.isEstimate,
      })
      .onConflict((conflict) => conflict.columns(['trade_id', 'at', 'side']).doNothing())
      .execute()
  },
  restart: async (trx, { at, lastPool }) => {
    // Sent twice after a crash, it must not touch the pool that came after it.
    const pools = trx
      .updateTable('pools')
      .where('kind', '=', 'pool')
      .where('number', '<=', lastPool)
      .set({ end_reason: 'cleared' })
    await pools
      .set({ status: 'closed', ended_at: on(at) })
      .where('status', '<>', 'closed')
      .execute()
    await pools.execute()
  },
}

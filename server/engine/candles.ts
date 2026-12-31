/**
 * Candle history, series checks, bar aggregation, and gap replay after downtime.
 *
 * GeckoTerminal coin history and Coinbase BTC/SOL history are for research and
 * comparison. The app never trades BTC or SOL. Gaps are reported, never filled.
 */

import { asRecord, num, str } from './http.ts'

export type BarSize = '1m' | '5m' | '15m' | '1h' | '1d'

export type CandleBar = {
  t: number
  o: number
  h: number
  l: number
  c: number
  v: number | null
}

export type RejectedBar = {
  raw: unknown
  reason: string
}

export type SeriesGap = {
  after: number
  before: number
  missingBars: number
}

export type SeriesJump = {
  at: number
  fromPrice: number
  toPrice: number
  ratio: number
}

export type SeriesCheck = {
  bars: CandleBar[]
  rejected: RejectedBar[]
  gaps: SeriesGap[]
  jumps: SeriesJump[]
  problems: string[]
  sorted: boolean
  duplicateCount: number
}

export type IncompleteBucket = {
  t: number
  have: number
  need: number
  reason: string
  partial: CandleBar | null
}

export type AggregateResult = {
  bars: CandleBar[]
  incomplete: IncompleteBucket[]
}

export type TrailRule = {
  armPct: number
  trailPct: number
}

export type TargetLevel = {
  price: number
  fraction: number
}

export type PositionLevels = {
  stopPrice: number
  targets: TargetLevel[]
  trail: TrailRule | null
  timeLimitMs: number | null
  openedAt: number
  entryPrice: number
  peakPrice: number
}

export type GapHit = {
  kind: 'stop' | 'target' | 'trail' | 'time'
  at: number
  price: number
  fraction: number
  targetIndex: number | null
}

export type GapReplay = {
  hits: GapHit[]
  gaps: SeriesGap[]
  remainingFraction: number
  peakPrice: number
  closed: boolean
}

export type HistoryProblem = {
  where: string
  detail: string
}

export type PoolRef = {
  pool: string
  mint: string
  dex: string | null
  liquidityUsd: number | null
  createdAt: string | null
  baseMint: string | null
  quoteMint: string | null
}

export type SizeHistory = {
  size: BarSize
  bars: CandleBar[]
  from: number | null
  to: number | null
  wantedFrom: number
  reachedWantedFrom: boolean
  stoppedBecause: string
  pagesRead: number
  poolsUsed: string[]
  check: SeriesCheck
}

export type CoinHistory = {
  mint: string
  deepestPool: PoolRef | null
  pools: PoolRef[]
  sizes: Record<BarSize, SizeHistory>
  problems: HistoryProblem[]
}

export type BenchmarkAsset = 'BTC' | 'SOL'

export type BenchmarkHistory = {
  asset: BenchmarkAsset
  product: string
  sizes: Record<BarSize, SizeHistory>
  problems: HistoryProblem[]
}

export type HistoryOpts = {
  signal?: AbortSignal
  now?: number
  minIntervalMs?: number
  maxPages?: number
  lookbackMs?: number
  /** All but the five-minute bars when left out. */
  sizes?: BarSize[]
}

export const BAR_MS: Record<BarSize, number> = {
  '1m': 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '1d': 24 * 60 * 60_000,
}

export const LOOKBACK_MS = 183 * 24 * 60 * 60_000
export const GECKO_MIN_INTERVAL_MS = 12_000
export const COINBASE_MIN_INTERVAL_MS = 500
export const JUMP_RATIO = 2
export const WICK_RATIO = 10

const GECKO = 'https://api.geckoterminal.com/api/v2'
const COINBASE = 'https://api.exchange.coinbase.com'
const GECKO_PAGE = 1000
const COINBASE_PAGE = 300
const DEFAULT_MAX_PAGES = 400
const RETRIES_429 = 3
const SIZES: BarSize[] = ['1m', '15m', '1h', '1d']

const geckoPace = { nextAt: 0 }
const coinbasePace = { nextAt: 0 }

export function resetCandlesForTests(): void {
  geckoPace.nextAt = 0
  coinbasePace.nextAt = 0
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'))
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}

function retryAfterMs(response: Response): number {
  const raw = response.headers.get('retry-after')
  if (raw) {
    const seconds = Number(raw)
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(60_000, Math.max(1_000, seconds * 1000))
    }
    const when = Date.parse(raw)
    if (Number.isFinite(when)) return Math.min(60_000, Math.max(1_000, when - Date.now()))
  }
  return 5_000
}

function paceFor(url: string): { nextAt: number } {
  return new URL(url).host.includes('coinbase') ? coinbasePace : geckoPace
}

function defaultInterval(url: string): number {
  return new URL(url).host.includes('coinbase') ? COINBASE_MIN_INTERVAL_MS : GECKO_MIN_INTERVAL_MS
}

type ReadResult = { data: unknown; problem: string | null }

async function readJson(url: string, opts: HistoryOpts, attempt = 0): Promise<ReadResult> {
  if (opts.signal?.aborted) return { data: null, problem: 'aborted' }
  const pace = paceFor(url)
  const wait = pace.nextAt - Date.now()
  try {
    if (wait > 0) await sleep(wait, opts.signal)
  } catch {
    return { data: null, problem: 'aborted' }
  }

  const timeout = AbortSignal.timeout(12_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  const interval = opts.minIntervalMs ?? defaultInterval(url)

  try {
    const response = await fetch(url, { signal, headers: { Accept: 'application/json' } })
    pace.nextAt = Date.now() + interval
    if (response.status === 429) {
      const pause = retryAfterMs(response)
      pace.nextAt = Date.now() + pause
      if (attempt >= RETRIES_429) {
        return { data: null, problem: `HTTP 429 from ${new URL(url).host} after retries` }
      }
      try {
        await sleep(pause, opts.signal)
      } catch {
        return { data: null, problem: 'aborted' }
      }
      return await readJson(url, opts, attempt + 1)
    }
    if (!response.ok) {
      return { data: null, problem: `HTTP ${response.status} from ${url}` }
    }
    return { data: (await response.json()) as unknown, problem: null }
  } catch (error) {
    pace.nextAt = Date.now() + interval
    if (opts.signal?.aborted) return { data: null, problem: 'aborted' }
    const detail = error instanceof Error ? error.message : String(error)
    return { data: null, problem: detail }
  }
}

function stampMs(stamp: number): number {
  return stamp < 1e12 ? stamp * 1000 : stamp
}

function asBar(raw: unknown): CandleBar | null {
  const rec = asRecord(raw)
  if (rec) {
    const stamp = num(rec.t) ?? num(rec.time)
    const open = num(rec.o) ?? num(rec.open)
    const high = num(rec.h) ?? num(rec.high)
    const low = num(rec.l) ?? num(rec.low)
    const close = num(rec.c) ?? num(rec.close)
    const volume =
      rec.v === undefined && rec.volume === undefined ? null : (num(rec.v) ?? num(rec.volume))
    if (stamp === null || open === null || high === null || low === null || close === null) {
      return null
    }
    return { t: stampMs(stamp), o: open, h: high, l: low, c: close, v: volume }
  }
  if (!Array.isArray(raw) || raw.length < 5) return null
  const stamp = num(raw[0])
  const open = num(raw[1])
  const high = num(raw[2])
  const low = num(raw[3])
  const close = num(raw[4])
  const volume = raw.length > 5 ? num(raw[5]) : null
  if (stamp === null || open === null || high === null || low === null || close === null)
    return null
  return { t: stampMs(stamp), o: open, h: high, l: low, c: close, v: volume }
}

function barProblem(bar: CandleBar, now: number): string | null {
  if (!(bar.o > 0) || !(bar.h > 0) || !(bar.l > 0) || !(bar.c > 0)) return 'price is not positive'
  if (bar.h < bar.l) return 'high is below low'
  if (bar.h < bar.o || bar.h < bar.c) return 'high does not contain open and close'
  if (bar.l > bar.o || bar.l > bar.c) return 'low does not contain open and close'
  if (bar.t > now) return 'bar is in the future'
  if (bar.v !== null && bar.v < 0) return 'volume is negative'
  return null
}

function ratioOf(left: number, right: number): number {
  return Math.max(left / right, right / left)
}

export function checkSeries(rawBars: unknown[], size: BarSize, now = Date.now()): SeriesCheck {
  const sizeMs = BAR_MS[size]
  const rejected: RejectedBar[] = []
  const parsed: CandleBar[] = []
  const problems: string[] = []

  for (const raw of rawBars) {
    const bar = asBar(raw)
    if (!bar) {
      rejected.push({ raw, reason: 'bar is missing fields or has a non-numeric value' })
      continue
    }
    const reason = barProblem(bar, now)
    if (reason) {
      rejected.push({ raw, reason })
      continue
    }
    parsed.push(bar)
  }

  const sortedAlready = parsed.every((bar, index) => index === 0 || parsed[index - 1]!.t <= bar.t)
  if (!sortedAlready) problems.push('bars were not sorted by time')

  const ordered = parsed.toSorted((left, right) => left.t - right.t)
  const bars: CandleBar[] = []
  const seen = new Set<number>()
  const duplicate = { count: 0 }
  for (const bar of ordered) {
    if (seen.has(bar.t)) {
      duplicate.count += 1
      rejected.push({ raw: bar, reason: 'duplicate timestamp' })
      continue
    }
    seen.add(bar.t)
    bars.push(bar)
  }
  if (duplicate.count > 0) problems.push(`${duplicate.count} duplicate bars left out`)

  const gaps: SeriesGap[] = []
  const jumps: SeriesJump[] = []
  bars.forEach((bar, index) => {
    if (index === 0) return
    const prev = bars[index - 1]!
    const expected = prev.t + sizeMs
    if (bar.t > expected) {
      const missingBars = Math.round((bar.t - expected) / sizeMs)
      gaps.push({ after: prev.t, before: bar.t, missingBars })
    } else if (bar.t !== expected && bar.t !== prev.t) {
      problems.push(`bar at ${bar.t} is not aligned to the ${size} grid`)
    }
    const closeRatio = ratioOf(bar.c, prev.c)
    if (closeRatio >= JUMP_RATIO) {
      jumps.push({ at: bar.t, fromPrice: prev.c, toPrice: bar.c, ratio: closeRatio })
    }
    const wickRatio = ratioOf(bar.h, bar.l)
    if (wickRatio >= WICK_RATIO) {
      jumps.push({ at: bar.t, fromPrice: bar.l, toPrice: bar.h, ratio: wickRatio })
    }
  })
  if (gaps.length > 0) problems.push(`${gaps.length} gaps reported and left unfilled`)
  if (jumps.length > 0) problems.push(`${jumps.length} impossible jumps flagged`)
  if (rejected.length > 0) problems.push(`${rejected.length} bad bars left out`)

  return {
    bars,
    rejected,
    gaps,
    jumps,
    problems,
    sorted: sortedAlready,
    duplicateCount: duplicate.count,
  }
}

function bucketStart(stamp: number, sizeMs: number): number {
  return Math.floor(stamp / sizeMs) * sizeMs
}

function mergeBucket(parts: CandleBar[], start: number): CandleBar {
  const first = parts[0]!
  const last = parts[parts.length - 1]!
  const high = parts.reduce((peak, bar) => Math.max(peak, bar.h), first.h)
  const low = parts.reduce((trough, bar) => Math.min(trough, bar.l), first.l)
  const volume = parts.every((bar) => bar.v === null)
    ? null
    : parts.reduce((sum, bar) => sum + (bar.v ?? 0), 0)
  return { t: start, o: first.o, h: high, l: low, c: last.c, v: volume }
}

export function aggregateBars(bars: CandleBar[], from: BarSize, to: BarSize): AggregateResult {
  const fromMs = BAR_MS[from]
  const toMs = BAR_MS[to]
  if (toMs < fromMs || toMs % fromMs !== 0) {
    return {
      bars: [],
      incomplete: [
        {
          t: 0,
          have: 0,
          need: 0,
          reason: `cannot build ${to} bars from ${from} bars`,
          partial: null,
        },
      ],
    }
  }
  if (from === to) return { bars: bars.map((bar) => ({ ...bar })), incomplete: [] }

  const need = toMs / fromMs
  const groups = new Map<number, CandleBar[]>()
  for (const bar of bars.toSorted((left, right) => left.t - right.t)) {
    const start = bucketStart(bar.t, toMs)
    const list = groups.get(start) ?? []
    list.push(bar)
    groups.set(start, list)
  }

  const complete: CandleBar[] = []
  const incomplete: IncompleteBucket[] = []
  const starts = [...groups.keys()].toSorted((left, right) => left - right)
  for (const start of starts) {
    const parts = groups.get(start) ?? []
    const unique = new Map<number, CandleBar>()
    for (const part of parts) unique.set(part.t, part)
    const ordered = [...unique.values()].toSorted((left, right) => left.t - right.t)
    const expected = Array.from({ length: need }, (_, slot) => start + slot * fromMs)
    const haveAll = expected.every((stamp, slot) => ordered[slot]?.t === stamp)
    const partial = ordered.length > 0 ? mergeBucket(ordered, start) : null
    if (haveAll && ordered.length === need) {
      complete.push(mergeBucket(ordered, start))
    } else {
      incomplete.push({
        t: start,
        have: ordered.length,
        need,
        reason: `incomplete ${to} bar: ${ordered.length} of ${need} ${from} bars`,
        partial,
      })
    }
  }
  return { bars: complete, incomplete }
}

function sellFill(bar: CandleBar, level: number): number {
  if (bar.o <= level) return bar.o
  return level
}

function targetFill(bar: CandleBar, level: number): number {
  if (bar.o >= level) return bar.o
  return level
}

function trailPrice(peak: number, trailPct: number): number {
  return peak * (1 - trailPct / 100)
}

function armed(entry: number, peak: number, armPct: number): boolean {
  if (!(entry > 0)) return false
  return ((peak - entry) / entry) * 100 >= armPct
}

function inferStepMs(bars: CandleBar[]): number {
  const deltas = bars.flatMap((bar, index) => {
    const prev = bars[index - 1]
    if (!prev) return []
    const delta = bar.t - prev.t
    return delta > 0 ? [delta] : []
  })
  if (deltas.length === 0) return BAR_MS['1m']
  const minDelta = Math.min(...deltas)
  const sizes = [BAR_MS['1d'], BAR_MS['1h'], BAR_MS['15m'], BAR_MS['5m'], BAR_MS['1m']]
  return (
    sizes.find((size) => size <= minDelta && deltas.every((delta) => delta % size === 0)) ??
    BAR_MS['1m']
  )
}

export function replayGap(levels: PositionLevels, bars: CandleBar[]): GapReplay {
  const ordered = bars.toSorted((left, right) => left.t - right.t)
  const stepMs = inferStepMs(ordered)
  const hits: GapHit[] = []
  const gaps: SeriesGap[] = []
  const state = {
    remaining: 1,
    peak: levels.peakPrice,
    closed: false,
    nextTarget: 0,
  }

  const seen = { prevTime: null as number | null }
  for (const bar of ordered) {
    if (state.closed || !(state.remaining > 0)) break
    if (bar.t + stepMs <= levels.openedAt) continue
    if (seen.prevTime !== null && bar.t > seen.prevTime + stepMs) {
      gaps.push({
        after: seen.prevTime,
        before: bar.t,
        missingBars: Math.round((bar.t - seen.prevTime) / stepMs) - 1,
      })
    }

    const stopHit = bar.o <= levels.stopPrice || bar.l <= levels.stopPrice
    if (stopHit) {
      hits.push({
        kind: 'stop',
        at: bar.t,
        price: sellFill(bar, levels.stopPrice),
        fraction: state.remaining,
        targetIndex: null,
      })
      state.remaining = 0
      state.closed = true
      break
    }

    const peakIfHighFirst = Math.max(state.peak, bar.h, bar.o)
    if (levels.trail && armed(levels.entryPrice, peakIfHighFirst, levels.trail.armPct)) {
      const trail = trailPrice(peakIfHighFirst, levels.trail.trailPct)
      if (bar.o <= trail || bar.l <= trail) {
        hits.push({
          kind: 'trail',
          at: bar.t,
          price: sellFill(bar, trail),
          fraction: state.remaining,
          targetIndex: null,
        })
        state.peak = peakIfHighFirst
        state.remaining = 0
        state.closed = true
        break
      }
    }

    const takeTargets = (): void => {
      const target = levels.targets[state.nextTarget]
      if (!target) return
      if (!(bar.h >= target.price || bar.o >= target.price)) return
      const fraction = Math.min(state.remaining, Math.max(0, target.fraction))
      hits.push({
        kind: 'target',
        at: bar.t,
        price: targetFill(bar, target.price),
        fraction,
        targetIndex: state.nextTarget,
      })
      state.remaining = Math.max(0, state.remaining - fraction)
      state.nextTarget += 1
      if (!(state.remaining > 1e-12) || target.fraction >= 0.999) {
        state.remaining = 0
        state.closed = true
        return
      }
      takeTargets()
    }
    takeTargets()
    if (!(state.remaining > 0)) break

    state.peak = peakIfHighFirst

    if (levels.timeLimitMs !== null && bar.t + stepMs - levels.openedAt >= levels.timeLimitMs) {
      hits.push({
        kind: 'time',
        at: bar.t,
        price: bar.c,
        fraction: state.remaining,
        targetIndex: null,
      })
      state.remaining = 0
      state.closed = true
      break
    }

    seen.prevTime = bar.t
  }
  return {
    hits,
    gaps,
    remainingFraction: state.remaining,
    peakPrice: state.peak,
    closed: state.closed,
  }
}

export function parseGeckoOhlcv(raw: unknown): unknown[] {
  const root = asRecord(raw)
  const data = asRecord(root?.data)
  const attrs = asRecord(data?.attributes)
  const list = attrs?.ohlcv_list
  return Array.isArray(list) ? list : []
}

export function parseCoinbaseCandles(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((row) => {
    if (!Array.isArray(row) || row.length < 5) return [row]
    const stamp = num(row[0])
    const low = num(row[1])
    const high = num(row[2])
    const open = num(row[3])
    const close = num(row[4])
    const volume = row.length > 5 ? num(row[5]) : null
    if (stamp === null || low === null || high === null || open === null || close === null) {
      return [row]
    }
    return [{ t: stampMs(stamp), o: open, h: high, l: low, c: close, v: volume }]
  })
}

function mintFromId(id: string | null): string | null {
  if (!id) return null
  return id.startsWith('solana_') ? id.slice('solana_'.length) : id
}

export function parseTokenPools(raw: unknown, mint: string): PoolRef[] {
  const root = asRecord(raw)
  const data = root?.data
  if (!Array.isArray(data)) return []
  return data.flatMap((row) => {
    const rec = asRecord(row)
    const attrs = asRecord(rec?.attributes)
    const rel = asRecord(rec?.relationships)
    const pool = str(attrs?.address)
    if (!pool) return []
    const baseMint = mintFromId(str(asRecord(asRecord(rel?.base_token)?.data)?.id))
    const quoteMint = mintFromId(str(asRecord(asRecord(rel?.quote_token)?.data)?.id))
    const dex = str(asRecord(asRecord(rel?.dex)?.data)?.id)
    const liq = num(attrs?.reserve_in_usd) ?? Number(attrs?.reserve_in_usd)
    return [
      {
        pool,
        mint,
        dex,
        liquidityUsd: Number.isFinite(liq) ? liq : null,
        createdAt: str(attrs?.pool_created_at),
        baseMint,
        quoteMint,
      },
    ]
  })
}

export function deepestPool(pools: PoolRef[]): PoolRef | null {
  if (pools.length === 0) return null
  return (
    pools.toSorted((left, right) => (right.liquidityUsd ?? -1) - (left.liquidityUsd ?? -1))[0] ??
    null
  )
}

function geckoQuery(size: BarSize): { timeframe: string; aggregate: number } {
  if (size === '1m') return { timeframe: 'minute', aggregate: 1 }
  if (size === '5m') return { timeframe: 'minute', aggregate: 5 }
  if (size === '15m') return { timeframe: 'minute', aggregate: 15 }
  if (size === '1h') return { timeframe: 'hour', aggregate: 1 }
  return { timeframe: 'day', aggregate: 1 }
}

function coinbaseGranularity(size: BarSize): number {
  if (size === '1m') return 60
  if (size === '5m') return 300
  if (size === '15m') return 900
  if (size === '1h') return 3600
  return 86_400
}

function emptySize(size: BarSize, wantedFrom: number, stoppedBecause: string): SizeHistory {
  return {
    size,
    bars: [],
    from: null,
    to: null,
    wantedFrom,
    reachedWantedFrom: false,
    stoppedBecause,
    pagesRead: 0,
    poolsUsed: [],
    check: checkSeries([], size),
  }
}

const emptySizes = (wantedFrom: number, reason: string): Record<BarSize, SizeHistory> => ({
  '1m': emptySize('1m', wantedFrom, reason),
  '5m': emptySize('5m', wantedFrom, reason),
  '15m': emptySize('15m', wantedFrom, reason),
  '1h': emptySize('1h', wantedFrom, reason),
  '1d': emptySize('1d', wantedFrom, reason),
})

function finishSize(
  size: BarSize,
  raw: unknown[],
  wantedFrom: number,
  stoppedBecause: string,
  pagesRead: number,
  poolsUsed: string[],
  now: number,
): SizeHistory {
  const check = checkSeries(raw, size, now)
  const bars = check.bars.filter((bar) => bar.t >= wantedFrom)
  const first = bars[0]
  const last = bars[bars.length - 1]
  const reachedWantedFrom = first !== undefined && first.t <= wantedFrom + BAR_MS[size]
  return {
    size,
    bars,
    from: first?.t ?? null,
    to: last?.t ?? null,
    wantedFrom,
    reachedWantedFrom,
    stoppedBecause,
    pagesRead,
    poolsUsed,
    check,
  }
}

function tokenParam(pool: PoolRef): string {
  if (pool.baseMint === pool.mint) return 'base'
  if (pool.quoteMint === pool.mint) return pool.mint
  return 'base'
}

type PageWalk = {
  raw: unknown[]
  pagesRead: number
  stoppedBecause: string
  problems: HistoryProblem[]
}

async function walkGeckoPool(
  pool: PoolRef,
  size: BarSize,
  wantedFrom: number,
  opts: HistoryOpts,
  before: number | null,
  acc: PageWalk,
): Promise<PageWalk> {
  const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES
  if (opts.signal?.aborted) {
    return { ...acc, stoppedBecause: 'aborted' }
  }
  if (acc.pagesRead >= maxPages) {
    return { ...acc, stoppedBecause: `stopped at the ${maxPages}-page cap` }
  }
  const query = geckoQuery(size)
  const params = new URLSearchParams({
    aggregate: String(query.aggregate),
    limit: String(GECKO_PAGE),
    currency: 'usd',
    token: tokenParam(pool),
  })
  if (before !== null) params.set('before_timestamp', String(Math.floor(before / 1000) - 1))
  const url = `${GECKO}/networks/solana/pools/${pool.pool}/ohlcv/${query.timeframe}?${params}`
  const read = await readJson(url, opts)
  if (read.problem) {
    return {
      ...acc,
      stoppedBecause: `page failed: ${read.problem}`,
      problems: [...acc.problems, { where: `${pool.pool} ${size}`, detail: read.problem }],
    }
  }
  const page = parseGeckoOhlcv(read.data)
  const pagesRead = acc.pagesRead + 1
  if (page.length === 0) {
    return {
      raw: acc.raw,
      pagesRead,
      stoppedBecause: 'source returned an empty page',
      problems: acc.problems,
    }
  }
  const stamps = page.flatMap((row) => {
    const bar = asBar(row)
    return bar ? [bar.t] : []
  })
  const oldest = stamps.length > 0 ? Math.min(...stamps) : null
  const raw = [...acc.raw, ...page]
  if (oldest === null) {
    return {
      raw,
      pagesRead,
      stoppedBecause: 'page had no readable timestamps',
      problems: acc.problems,
    }
  }
  if (oldest <= wantedFrom) {
    return {
      raw,
      pagesRead,
      stoppedBecause: 'reached the start of the window',
      problems: acc.problems,
    }
  }
  if (page.length < GECKO_PAGE) {
    return {
      raw,
      pagesRead,
      stoppedBecause: 'source ran out of older bars',
      problems: acc.problems,
    }
  }
  return walkGeckoPool(pool, size, wantedFrom, opts, oldest, {
    raw,
    pagesRead,
    stoppedBecause: acc.stoppedBecause,
    problems: acc.problems,
  })
}

function olderPools(pools: PoolRef[], deepest: PoolRef): PoolRef[] {
  const deepestCreated = deepest.createdAt
    ? Date.parse(deepest.createdAt)
    : Number.POSITIVE_INFINITY
  return pools
    .filter((pool) => pool.pool !== deepest.pool)
    .filter((pool) => {
      if (!pool.createdAt) return true
      const created = Date.parse(pool.createdAt)
      return Number.isFinite(created) ? created <= deepestCreated : true
    })
    .toSorted((left, right) => {
      const leftAt = left.createdAt ? Date.parse(left.createdAt) : 0
      const rightAt = right.createdAt ? Date.parse(right.createdAt) : 0
      return leftAt - rightAt
    })
    .slice(0, 2)
}

function stitchRaw(primary: unknown[], older: unknown[]): unknown[] {
  const primaryTimes = new Set(
    primary.flatMap((row) => {
      const bar = asBar(row)
      return bar ? [bar.t] : []
    }),
  )
  const extra = older.filter((row) => {
    const bar = asBar(row)
    return bar !== null && !primaryTimes.has(bar.t)
  })
  return [...extra, ...primary]
}

async function coinSizeHistory(
  pools: PoolRef[],
  deepest: PoolRef,
  size: BarSize,
  wantedFrom: number,
  opts: HistoryOpts,
  now: number,
): Promise<{ history: SizeHistory; problems: HistoryProblem[] }> {
  const first = await walkGeckoPool(deepest, size, wantedFrom, opts, null, {
    raw: [],
    pagesRead: 0,
    stoppedBecause: 'not started',
    problems: [],
  })
  const firstCheck = checkSeries(first.raw, size, now)
  const oldest = firstCheck.bars[0]?.t ?? null
  const needsOlder =
    oldest === null || oldest > wantedFrom + BAR_MS[size] ? olderPools(pools, deepest) : []

  const follow = async (
    index: number,
    raw: unknown[],
    pagesRead: number,
    stoppedBecause: string,
    problems: HistoryProblem[],
    poolsUsed: string[],
  ): Promise<{ history: SizeHistory; problems: HistoryProblem[] }> => {
    const pool = needsOlder[index]
    if (!pool) {
      const stitched = raw
      const history = finishSize(
        size,
        stitched,
        wantedFrom,
        stoppedBecause,
        pagesRead,
        poolsUsed,
        now,
      )
      const why =
        history.reachedWantedFrom || needsOlder.length === 0
          ? stoppedBecause
          : `${stoppedBecause}; older pools did not reach the 6-month window`
      return { history: { ...history, stoppedBecause: why }, problems }
    }
    const walked = await walkGeckoPool(pool, size, wantedFrom, opts, null, {
      raw: [],
      pagesRead: 0,
      stoppedBecause: 'not started',
      problems: [],
    })
    return follow(
      index + 1,
      stitchRaw(raw, walked.raw),
      pagesRead + walked.pagesRead,
      walked.raw.length > 0
        ? `${stoppedBecause}; followed older pool ${pool.pool} (${walked.stoppedBecause})`
        : stoppedBecause,
      [...problems, ...walked.problems],
      walked.raw.length > 0 ? [...poolsUsed, pool.pool] : poolsUsed,
    )
  }

  return follow(0, first.raw, first.pagesRead, first.stoppedBecause, first.problems, [deepest.pool])
}

export async function coinHistory(mint: string, opts: HistoryOpts = {}): Promise<CoinHistory> {
  const now = opts.now ?? Date.now()
  const lookback = opts.lookbackMs ?? LOOKBACK_MS
  const wantedFrom = now - lookback
  const problems: HistoryProblem[] = []
  const blank = (reason: string): CoinHistory => ({
    mint,
    deepestPool: null,
    pools: [],
    sizes: emptySizes(wantedFrom, reason),
    problems,
  })

  const listed = await readJson(`${GECKO}/networks/solana/tokens/${mint}/pools`, opts)
  if (listed.problem) {
    problems.push({ where: 'token pools', detail: listed.problem })
    return blank(`could not list pools: ${listed.problem}`)
  }
  const pools = parseTokenPools(listed.data, mint)
  const deepest = deepestPool(pools)
  if (!deepest) {
    problems.push({ where: 'token pools', detail: 'no pools returned for this mint' })
    return { ...blank('no pools returned for this mint'), pools }
  }

  const sizes = emptySizes(wantedFrom, 'not asked for')
  const load = async (index: number): Promise<void> => {
    const size = (opts.sizes ?? SIZES)[index]
    if (!size) return
    const loaded = await coinSizeHistory(pools, deepest, size, wantedFrom, opts, now)
    sizes[size] = loaded.history
    problems.push(...loaded.problems)
    await load(index + 1)
  }
  await load(0)
  return { mint, deepestPool: deepest, pools, sizes, problems }
}

async function walkCoinbase(
  product: string,
  size: BarSize,
  wantedFrom: number,
  opts: HistoryOpts,
  endMs: number,
  acc: PageWalk,
): Promise<PageWalk> {
  const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES
  if (opts.signal?.aborted) return { ...acc, stoppedBecause: 'aborted' }
  if (acc.pagesRead >= maxPages) {
    return { ...acc, stoppedBecause: `stopped at the ${maxPages}-page cap` }
  }
  if (endMs <= wantedFrom) {
    return { ...acc, stoppedBecause: 'reached the start of the window' }
  }
  const granularity = coinbaseGranularity(size)
  const startMs = Math.max(wantedFrom, endMs - COINBASE_PAGE * granularity * 1000)
  const params = new URLSearchParams({
    granularity: String(granularity),
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
  })
  const url = `${COINBASE}/products/${product}/candles?${params}`
  const read = await readJson(url, opts)
  if (read.problem) {
    return {
      ...acc,
      stoppedBecause: `page failed: ${read.problem}`,
      problems: [...acc.problems, { where: `${product} ${size}`, detail: read.problem }],
    }
  }
  const page = parseCoinbaseCandles(read.data)
  const pagesRead = acc.pagesRead + 1
  if (page.length === 0) {
    return {
      raw: acc.raw,
      pagesRead,
      stoppedBecause: 'source returned an empty page',
      problems: acc.problems,
    }
  }
  const stamps = page.flatMap((row) => {
    const bar = asBar(row)
    return bar ? [bar.t] : []
  })
  const oldest = stamps.length > 0 ? Math.min(...stamps) : null
  const raw = [...acc.raw, ...page]
  if (oldest === null) {
    return {
      raw,
      pagesRead,
      stoppedBecause: 'page had no readable timestamps',
      problems: acc.problems,
    }
  }
  if (oldest <= wantedFrom) {
    return {
      raw,
      pagesRead,
      stoppedBecause: 'reached the start of the window',
      problems: acc.problems,
    }
  }
  if (page.length < COINBASE_PAGE && startMs <= wantedFrom) {
    return {
      raw,
      pagesRead,
      stoppedBecause: 'source ran out of older bars',
      problems: acc.problems,
    }
  }
  return walkCoinbase(product, size, wantedFrom, opts, oldest, {
    raw,
    pagesRead,
    stoppedBecause: acc.stoppedBecause,
    problems: acc.problems,
  })
}

export async function benchmarkHistory(
  asset: BenchmarkAsset,
  opts: HistoryOpts = {},
): Promise<BenchmarkHistory> {
  const now = opts.now ?? Date.now()
  const lookback = opts.lookbackMs ?? LOOKBACK_MS
  const wantedFrom = now - lookback
  const product = asset === 'BTC' ? 'BTC-USD' : 'SOL-USD'
  const problems: HistoryProblem[] = []
  const sizes = emptySizes(wantedFrom, 'not asked for')
  const load = async (index: number): Promise<void> => {
    const size = (opts.sizes ?? SIZES)[index]
    if (!size) return
    const walked = await walkCoinbase(product, size, wantedFrom, opts, now, {
      raw: [],
      pagesRead: 0,
      stoppedBecause: 'not started',
      problems: [],
    })
    problems.push(...walked.problems)
    sizes[size] = finishSize(
      size,
      walked.raw,
      wantedFrom,
      walked.stoppedBecause,
      walked.pagesRead,
      [product],
      now,
    )
    await load(index + 1)
  }
  await load(0)
  return { asset, product, sizes, problems }
}

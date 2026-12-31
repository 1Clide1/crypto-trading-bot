import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  aggregateBars,
  benchmarkHistory,
  checkSeries,
  candlePage,
  deepestPool,
  parseCoinbaseCandles,
  parseGeckoOhlcv,
  parseTokenPools,
  poolOf,
  replayGap,
  resetCandlesForTests,
  type CandleBar,
  type PositionLevels,
} from '../../server/engine/candles.ts'

const fixtures = path.resolve('tests/engine/fixtures')
const NOW = 1_700_000_300_000

function load(name: string): unknown {
  return JSON.parse(readFileSync(path.join(fixtures, name), 'utf8')) as unknown
}

function bar(
  index: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number | null = 1000,
): CandleBar {
  return {
    t: 1_700_000_000_000 + index * 60_000,
    o: open,
    h: high,
    l: low,
    c: close,
    v: volume,
  }
}

function levels(over: Partial<PositionLevels> = {}): PositionLevels {
  return {
    stopPrice: 0.94,
    targets: [
      { price: 1.08, fraction: 0.5 },
      { price: 1.15, fraction: 1 },
    ],
    trail: null,
    timeLimitMs: 20 * 60_000,
    openedAt: 1_700_000_000_000,
    entryPrice: 1,
    peakPrice: 1,
    ...over,
  }
}

afterEach(() => {
  resetCandlesForTests()
  vi.unstubAllGlobals()
})

describe('checkSeries', () => {
  it('reads the saved GeckoTerminal minute sample as a sorted series', () => {
    const raw = parseGeckoOhlcv(load('gecko-ohlcv-minute.json'))
    const checked = checkSeries(raw, '1m', 1_800_000_000_000)
    expect(checked.bars.length).toBeGreaterThan(10)
    expect(checked.bars[0]!.t).toBeLessThan(checked.bars[checked.bars.length - 1]!.t)
    expect(checked.gaps.length).toBeGreaterThan(0)
    expect(checked.bars.every((item) => item.o > 0 && item.h >= item.l)).toBe(true)
  })

  it('leaves out missing, wrong, future and duplicate bars and reports why', () => {
    const checked = checkSeries(
      [
        bar(0, 1, 1.01, 0.99, 1),
        { t: 1_700_000_060_000, o: 1 },
        bar(2, -1, 1, 0.5, 1),
        bar(3, 1, 0.9, 1.1, 1),
        { t: NOW + 60_000, o: 1, h: 1, l: 1, c: 1, v: 1 },
        bar(0, 1.01, 1.02, 1, 1.01),
        bar(4, 1, 1.02, 0.99, 1.01),
      ],
      '1m',
      NOW,
    )
    expect(checked.rejected.map((row) => row.reason)).toEqual(
      expect.arrayContaining([
        'bar is missing fields or has a non-numeric value',
        'price is not positive',
        'high is below low',
        'bar is in the future',
        'duplicate timestamp',
      ]),
    )
    expect(checked.bars.map((item) => item.t)).toEqual([1_700_000_000_000, 1_700_000_240_000])
    expect(checked.duplicateCount).toBe(1)
  })

  it('reports unsorted and late bars, then returns them in time order', () => {
    const checked = checkSeries(
      [bar(2, 1, 1.01, 0.99, 1), bar(0, 1, 1.01, 0.99, 1), bar(1, 1, 1.01, 0.99, 1)],
      '1m',
      NOW,
    )
    expect(checked.sorted).toBe(false)
    expect(checked.problems).toContain('bars were not sorted by time')
    expect(checked.bars.map((item) => item.t)).toEqual([
      1_700_000_000_000, 1_700_000_060_000, 1_700_000_120_000,
    ])
  })

  it('reports gaps and never fills them in', () => {
    const checked = checkSeries([bar(0, 1, 1.01, 0.99, 1), bar(3, 1, 1.01, 0.99, 1)], '1m', NOW)
    expect(checked.gaps).toEqual([
      { after: 1_700_000_000_000, before: 1_700_000_180_000, missingBars: 2 },
    ])
    expect(checked.bars).toHaveLength(2)
  })

  it('flags an impossible jump without dropping the bar', () => {
    const checked = checkSeries([bar(0, 1, 1.01, 0.99, 1), bar(1, 3, 3.1, 2.9, 3)], '1m', NOW)
    expect(checked.jumps.length).toBeGreaterThan(0)
    expect(checked.bars).toHaveLength(2)
  })
})

describe('aggregateBars', () => {
  it('builds a complete 15-minute bar from fifteen minute bars', () => {
    const start = 1_700_000_100_000
    const minutes = Array.from({ length: 15 }, (_, index) => ({
      t: start + index * 60_000,
      o: 1 + index * 0.01,
      h: 1.02 + index * 0.01,
      l: 0.99,
      c: 1.01 + index * 0.01,
      v: 10,
    }))
    const built = aggregateBars(minutes, '1m', '15m')
    expect(built.incomplete).toEqual([])
    expect(built.bars).toHaveLength(1)
    expect(built.bars[0]!.o).toBe(minutes[0]!.o)
    expect(built.bars[0]!.c).toBe(minutes[14]!.c)
    expect(built.bars[0]!.h).toBe(minutes[14]!.h)
    expect(built.bars[0]!.v).toBe(150)
  })

  it('does not treat an incomplete bucket as a finished bar', () => {
    const start = 1_700_000_100_000
    const minutes = Array.from({ length: 10 }, (_, index) => ({
      t: start + index * 60_000,
      o: 1,
      h: 1.01,
      l: 0.99,
      c: 1,
      v: 1000,
    }))
    const built = aggregateBars(minutes, '1m', '15m')
    expect(built.bars).toEqual([])
    expect(built.incomplete).toHaveLength(1)
    expect(built.incomplete[0]!.have).toBe(10)
    expect(built.incomplete[0]!.need).toBe(15)
    expect(built.incomplete[0]!.reason).toMatch(/incomplete/)
    expect(built.incomplete[0]!.partial).not.toBeNull()
  })
})

describe('replayGap', () => {
  it('takes the stop first when a stop and a target share a bar', () => {
    const replay = replayGap(levels(), [bar(1, 1, 1.2, 0.9, 1.1)])
    expect(replay.hits).toHaveLength(1)
    expect(replay.hits[0]!.kind).toBe('stop')
    expect(replay.hits[0]!.price).toBe(0.94)
    expect(replay.closed).toBe(true)
  })

  it('fills a gap down through the stop at the open, not the stop', () => {
    const replay = replayGap(levels(), [bar(1, 0.85, 0.86, 0.8, 0.82)])
    expect(replay.hits[0]!.kind).toBe('stop')
    expect(replay.hits[0]!.price).toBe(0.85)
    expect(replay.hits[0]!.price).toBeLessThan(0.94)
  })

  it('uses the open when a bar opens beyond a target', () => {
    const replay = replayGap(levels({ stopPrice: 0.5, targets: [{ price: 1.08, fraction: 1 }] }), [
      bar(1, 1.12, 1.14, 1.11, 1.13),
    ])
    expect(replay.hits[0]!.kind).toBe('target')
    expect(replay.hits[0]!.price).toBe(1.12)
  })

  it('reports missing bars and does not assume the gap was calm', () => {
    const replay = replayGap(levels({ stopPrice: 0.5, targets: [], timeLimitMs: null }), [
      bar(1, 1, 1.01, 0.99, 1),
      bar(4, 1, 1.01, 0.99, 1),
    ])
    expect(replay.gaps).toEqual([
      { after: 1_700_000_060_000, before: 1_700_000_240_000, missingBars: 2 },
    ])
    expect(replay.closed).toBe(false)
  })

  it('walks a long series without stopping early', () => {
    const bars = Array.from({ length: 5_000 }, (_, index) => bar(index + 1, 1, 1.01, 0.99, 1))
    const replay = replayGap(levels({ stopPrice: 0.5, targets: [], timeLimitMs: null }), bars)
    expect(replay.closed).toBe(false)
    expect(replay.gaps).toEqual([])
  })

  it('never gives a better price than the bars allow', () => {
    const cases = Array.from({ length: 80 }, (_, seed) => {
      const stopPrice = 0.9 + (seed % 5) * 0.01
      const target = 1.05 + (seed % 7) * 0.01
      const open = 0.8 + ((seed * 17) % 50) / 100
      const close = 0.8 + ((seed * 13) % 50) / 100
      const high = Math.max(open, close) + ((seed * 3) % 10) / 100
      const low = Math.min(open, close) - ((seed * 5) % 10) / 100
      return {
        levels: levels({
          stopPrice,
          targets: [{ price: target, fraction: 1 }],
          timeLimitMs: null,
        }),
        bars: [bar(1, open, high, Math.max(0.01, low), close)],
      }
    })

    for (const item of cases) {
      const replay = replayGap(item.levels, item.bars)
      const hitBar = item.bars[0]!
      for (const hit of replay.hits) {
        expect(hit.price).toBeGreaterThanOrEqual(hitBar.l)
        expect(hit.price).toBeLessThanOrEqual(hitBar.h)
        if (hit.kind === 'stop') {
          expect(hit.price).toBeLessThanOrEqual(item.levels.stopPrice)
        }
        if (hit.kind === 'target') {
          expect(hit.price).toBeGreaterThanOrEqual(item.levels.targets[0]!.price)
        }
      }
    }
  })
})

describe('history fetch', () => {
  it('parses Coinbase candles from the saved sample', () => {
    const parsed = parseCoinbaseCandles(load('coinbase-btc-candles.json'))
    const checked = checkSeries(parsed, '1m', NOW)
    expect(checked.bars).toHaveLength(3)
    expect(checked.gaps.length).toBeGreaterThan(0)
    expect(checked.bars[0]!.o).toBe(100)
  })

  it('picks the deepest pool from the saved token list', () => {
    const pools = parseTokenPools(load('gecko-token-pools.json'), 'MintTest111')
    expect(deepestPool(pools)?.pool).toBe('DeepPool111')
    expect(pools.map((pool) => pool.dex)).toEqual(['pumpswap', 'pump-fun'])
  })

  it('asks for candles before a moment, in the pool of the coin, and only when it is quiet', async () => {
    const asked: [string, unknown][] = []
    const read = async (url: string, options: unknown) => {
      asked.push([url, options])
      return load(url.includes('/tokens/') ? 'gecko-token-pools.json' : 'gecko-ohlcv-deep.json')
    }
    const pool = await poolOf('MintTest111', read)
    expect(pool!.pool).toBe('DeepPool111')
    expect((await candlePage(pool!, '5m', 1_700_000_600_000, read)).length).toBeGreaterThan(0)
    const [url, options] = asked[1]!
    expect(url).toContain('/pools/DeepPool111/ohlcv/minute?aggregate=5&limit=1000')
    expect(url).toContain('before_timestamp=1700000600')
    expect(options).toMatchObject({ priority: 'low' })
  })
  it('tells a coin without a pool from an answer that is no answer', async () => {
    const missing = () => Promise.reject(new Error('HTTP 404 from somewhere'))
    expect(await poolOf('MintTest111', missing)).toBeNull()
    const busy = () => Promise.reject(new Error('HTTP 429 from somewhere'))
    await expect(poolOf('MintTest111', busy)).rejects.toThrow(/429/)
    await expect(poolOf('MintTest111', async () => ({ error: 'busy' }))).rejects.toThrow()
    const [pool] = parseTokenPools(load('gecko-token-pools.json'), 'MintTest111')
    await expect(candlePage(pool!, '1h', NOW, async () => ({ error: 'x' }))).rejects.toThrow()
  })

  it('retries a 429 using retry-after and keeps going', async () => {
    const seen = { candles: 0 }
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/products/BTC-USD/candles')) {
        seen.candles += 1
        if (seen.candles === 1) {
          return new Response('slow down', { status: 429, headers: { 'retry-after': '1' } })
        }
        return new Response(JSON.stringify(load('coinbase-btc-candles.json')), { status: 200 })
      }
      return new Response('[]', { status: 200 })
    })

    const history = await benchmarkHistory('BTC', {
      now: NOW,
      minIntervalMs: 0,
      lookbackMs: 10 * 60_000,
      maxPages: 1,
    })
    expect(seen.candles).toBeGreaterThan(1)
    expect(history.sizes['1m'].bars.length).toBeGreaterThan(0)
    expect(history.problems).toEqual([])
  })

  it('returns what it read when one page fails, and does not throw', async () => {
    vi.stubGlobal('fetch', async (input: string | URL) => {
      return new Response(`nope: ${String(input)}`, { status: 500 })
    })

    const history = await benchmarkHistory('SOL', {
      now: NOW,
      minIntervalMs: 0,
      lookbackMs: 10 * 60_000,
      maxPages: 1,
    })
    expect(history.sizes['1m'].bars).toEqual([])
    expect(history.problems.length).toBeGreaterThan(0)
    expect(history.sizes['1m'].stoppedBecause).toMatch(/page failed/)
  })

  it('honours an AbortSignal and still returns a result', async () => {
    const abort = new AbortController()
    abort.abort()
    vi.stubGlobal('fetch', async () => {
      throw new Error('fetch should not run after abort')
    })
    const history = await benchmarkHistory('SOL', {
      signal: abort.signal,
      now: NOW,
      minIntervalMs: 0,
    })
    expect(history.problems.some((problem) => problem.detail === 'aborted')).toBe(true)
    expect(history.sizes['1d'].bars).toEqual([])
  })
})

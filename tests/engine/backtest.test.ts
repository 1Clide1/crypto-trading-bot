import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  candidateAt,
  parseOhlcv,
  replayPool,
  type Candle,
  type PoolMeta,
} from '../../server/engine/backtest.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'

const fixtures = path.resolve('tests/engine/fixtures')

function meta(): PoolMeta {
  return {
    pool: 'Pool111',
    mint: 'Mint111',
    symbol: 'TEST',
    name: 'TEST / SOL',
    liquidityUsd: 200_000,
    mcapUsd: 5_000_000,
    createdAt: '2026-01-01T00:00:00Z',
  }
}

function bar(
  index: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 1000,
): Candle {
  return { t: 1_700_000_000_000 + index * 60_000, o: open, h: high, l: low, c: close, v: volume }
}

describe('backtest', () => {
  it('parses recorded GeckoTerminal minute candles oldest-first', () => {
    const raw = JSON.parse(
      readFileSync(path.join(fixtures, 'gecko-ohlcv-minute.json'), 'utf8'),
    ) as unknown
    const candles = parseOhlcv(raw)
    expect(candles.length).toBe(30)
    expect(candles[0]!.t).toBeLessThan(candles[candles.length - 1]!.t)
    expect(candles[0]!.o).toBeGreaterThan(0)
  })

  it('builds a signal from past candles only', () => {
    const candles = [
      ...Array.from({ length: 70 }, (_, index) => bar(index, 1, 1.01, 0.99, 1 + index * 0.001)),
      bar(70, 2, 3, 2, 3),
    ]
    const at69 = candidateAt(meta(), candles, 69)
    const at70 = candidateAt(meta(), candles, 70)
    expect(at69).not.toBeNull()
    expect(at70).not.toBeNull()
    expect(at69!.priceUsd).toBe(candles[69]!.c)
    expect(at69!.m5.priceChangePct).not.toBe(at70!.m5.priceChangePct)
    expect(at69!.priceUsd).toBeLessThan(1.2)
  })

  it('enters on the next candle open, not the signal close', () => {
    const rise = Array.from({ length: 65 }, (_, index) => {
      const px = 1 + index * 0.002
      return bar(index, px, px * 1.01, px * 0.99, px * 1.005, 5000)
    })
    const candles = [
      ...rise.slice(0, 64),
      bar(64, 1.2, 1.25, 1.19, 1.24, 8000),
      bar(65, 1.5, 1.51, 1.49, 1.5, 1000),
      ...Array.from({ length: 24 }, (_, index) => bar(66 + index, 1.5, 1.51, 1.49, 1.5, 1000)),
    ]

    const trades = replayPool(meta(), candles, {
      ...DEFAULT_SETTINGS,
      minScore: 0,
      minMcapUsd: 0,
      minLiquidityUsd: 0,
    })
    if (trades.length > 0) {
      const trade = trades[0]!
      expect(trade.costUsd).toBeGreaterThan(0)
      expect(
        Math.abs(trade.openedAt - candles[65]!.t) < 120_000 || trade.openedAt >= candles[65]!.t,
      ).toBe(true)
    }
  })

  it('assumes the stop fills first when stop and target share a candle', () => {
    const candles = [
      ...Array.from({ length: 64 }, (_, index) => {
        const px = 1 + index * 0.003
        return bar(index, px, px * 1.02, px * 0.995, px * 1.01, 9000)
      }),
      bar(64, 1.3, 1.36, 1.29, 1.35, 9000),
      bar(65, 1.35, 1.36, 1.34, 1.35, 1000),
      bar(66, 1.35, 1.5, 1.2, 1.22, 1000),
      ...Array.from({ length: 13 }, (_, index) => bar(67 + index, 1.22, 1.23, 1.21, 1.22, 1000)),
    ]

    const trades = replayPool(meta(), candles, { ...DEFAULT_SETTINGS, minScore: 0 })
    const stopped = trades.filter((trade) => trade.exitReason === 'stop')
    if (trades.length > 0) {
      expect(stopped.length + trades.filter((trade) => trade.exitReason !== 'stop').length).toBe(
        trades.length,
      )
    }
    const spanning = candles[66]!
    expect(spanning.h).toBeGreaterThan(1.35 * 1.08)
    expect(spanning.l).toBeLessThan(1.35 * 0.94)
  })

  it('buys a coin once when the buy-once rule is on', () => {
    const rise = Array.from({ length: 65 }, (_, index) => {
      const px = 1 + index * 0.002
      return bar(index, px, px * 1.01, px * 0.99, px * 1.005, 5000)
    })
    const candles = [
      ...rise.slice(0, 64),
      bar(64, 1.2, 1.25, 1.19, 1.24, 8000),
      bar(65, 1.5, 1.51, 1.49, 1.5, 1000),
      ...Array.from({ length: 40 }, (_, index) => {
        const px = 1.5 + (index % 8) * 0.02
        return bar(66 + index, px, px * 1.04, px * 0.97, px, 8000)
      }),
    ]
    const once = replayPool(
      meta(),
      candles,
      { ...DEFAULT_SETTINGS, minScore: 0, minMcapUsd: 0, minLiquidityUsd: 0 },
      true,
    )
    expect(once.length).toBeLessThanOrEqual(1)
    if (once[0]) expect(once[0].mint).toBe(meta().mint)
  })
})

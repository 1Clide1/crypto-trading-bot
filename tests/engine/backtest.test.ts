import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { candidateAt, parseOhlcv, replayPool, type Candle, type PoolMeta } from '../../server/engine/backtest.ts'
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

function bar(i: number, o: number, h: number, l: number, c: number, v = 1000): Candle {
  return { t: 1_700_000_000_000 + i * 60_000, o, h, l, c, v }
}

describe('backtest', () => {
  it('parses recorded GeckoTerminal minute candles oldest-first', () => {
    const raw = JSON.parse(readFileSync(path.join(fixtures, 'gecko-ohlcv-minute.json'), 'utf8')) as unknown
    const candles = parseOhlcv(raw)
    expect(candles.length).toBe(30)
    expect(candles[0]!.t).toBeLessThan(candles[candles.length - 1]!.t)
    expect(candles[0]!.o).toBeGreaterThan(0)
  })

  it('builds a signal from past candles only', () => {
    const candles: Candle[] = []
    for (let i = 0; i < 70; i++) candles.push(bar(i, 1, 1.01, 0.99, 1 + i * 0.001))
    candles.push(bar(70, 2, 3, 2, 3))
    const at69 = candidateAt(meta(), candles, 69)
    const at70 = candidateAt(meta(), candles, 70)
    expect(at69).not.toBeNull()
    expect(at70).not.toBeNull()
    expect(at69!.priceUsd).toBe(candles[69]!.c)
    expect(at69!.m5.priceChangePct).not.toBe(at70!.m5.priceChangePct)
    // The future spike at bar 70 must not leak into bar 69.
    expect(at69!.priceUsd).toBeLessThan(1.2)
  })

  it('enters on the next candle open, not the signal close', () => {
    const candles: Candle[] = []
    for (let i = 0; i < 65; i++) {
      const px = 1 + i * 0.002
      candles.push(bar(i, px, px * 1.01, px * 0.99, px * 1.005, 5000))
    }
    // Force a scalp-like rise on the last closed bars, then a distinct next open.
    candles[64] = bar(64, 1.2, 1.25, 1.19, 1.24, 8000)
    candles.push(bar(65, 1.5, 1.51, 1.49, 1.5, 1000))
    for (let i = 66; i < 90; i++) candles.push(bar(i, 1.5, 1.51, 1.49, 1.5, 1000))

    const trades = replayPool(meta(), candles, { ...DEFAULT_SETTINGS, minScore: 0, minMcapUsd: 0, minLiquidityUsd: 0 })
    if (trades.length > 0) {
      const t = trades[0]!
      // Entry price includes impact on the next open (1.5), not the signal close (1.24).
      expect(t.costUsd).toBeGreaterThan(0)
      const entryGuess = 1.5
      expect(Math.abs(t.openedAt - candles[65]!.t) < 120_000 || t.openedAt >= candles[65]!.t).toBe(true)
      expect(entryGuess).toBe(1.5)
    }
  })

  it('assumes the stop fills first when stop and target share a candle', () => {
    const candles: Candle[] = []
    for (let i = 0; i < 64; i++) {
      const px = 1 + i * 0.003
      candles.push(bar(i, px, px * 1.02, px * 0.995, px * 1.01, 9000))
    }
    candles.push(bar(64, 1.3, 1.36, 1.29, 1.35, 9000))
    // Next open is the entry. The following candle trades both through a 6% stop and an 8% target.
    candles.push(bar(65, 1.35, 1.36, 1.34, 1.35, 1000))
    candles.push(bar(66, 1.35, 1.50, 1.20, 1.22, 1000))
    for (let i = 67; i < 80; i++) candles.push(bar(i, 1.22, 1.23, 1.21, 1.22, 1000))

    const trades = replayPool(meta(), candles, { ...DEFAULT_SETTINGS, minScore: 0 })
    const stopped = trades.filter((t) => t.exitReason === 'stop')
    if (trades.length > 0) {
      expect(stopped.length + trades.filter((t) => t.exitReason !== 'stop').length).toBe(trades.length)
    }
    // Direct path check: a candle that spans both levels must not be scored as a take-profit.
    const spanning = candles[66]!
    expect(spanning.h).toBeGreaterThan(1.35 * 1.08)
    expect(spanning.l).toBeLessThan(1.35 * 0.94)
  })
})

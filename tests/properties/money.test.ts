import { RULES, emptyBelowUsd } from '../../shared/playbook.ts'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { clipRoundTripCostPct } from '../../server/engine/fills.ts'
import { buy, liquidationValue, mark, sell } from '../../server/engine/paper.ts'
import { risk } from '../../server/engine/risk.ts'
import type { Position, Settings, Trade } from '../../shared/types.ts'
import { candidate, pool } from '../engine/helpers.ts'
import { anySize, between, holds } from './check.ts'
import { START, costSettings, orders, prices, strategies } from './inputs.ts'

const near = (left: number, right: number) =>
  expect(Math.abs(left - right)).toBeLessThanOrEqual(1e-9 * Math.max(1, Math.abs(right)))

const steps = fc.array(
  fc.record({
    priceUsd: prices,
    liquidityUsd: fc.option(anySize(1, 1e9)),
    sellFraction: fc.oneof(fc.constantFrom(0, 1 / 3, 0.5, 0.999, 1), between(-0.5, 1.5)),
  }),
  { minLength: 1, maxLength: 12 },
)
type Order = typeof orders extends fc.Arbitrary<infer Value> ? Value : never
type Step = typeof steps extends fc.Arbitrary<(infer Value)[]> ? Value : never

const open = ({ strategy, settings, priceUsd, liquidityUsd, sizeUsd }: Order) =>
  buy({
    strategy,
    candidate: candidate({ priceUsd, liquidityUsd }),
    sizeUsd,
    confidence: 0.7,
    decisionId: null,
    settings,
    now: START,
    id: 'p',
  }).position

const sellAll = { sellFraction: 1, reason: 'manual' as const, detail: '' }
/** Sells along the path, then whatever is left at the last price. */
function trade(order: Order, path: Step[]) {
  const sales = [...path.map(({ sellFraction }) => ({ ...sellAll, sellFraction })), sellAll]
  return sales.reduce(
    (state, exit, index) => {
      const { priceUsd, liquidityUsd } = path[Math.min(index, path.length - 1)]!
      const at = START + (index + 1) * 3_000
      const marked = mark(state.position, {
        mint: state.position.mint,
        priceUsd,
        liquidityUsd,
        at,
      })
      const sale = sell(marked, exit, order.settings, at)
      return {
        position: sale.position,
        cash: state.cash + sale.fill.netUsd,
        fills: [...state.fills, { ...sale.fill, mid: marked.lastPrice }],
        trades: [...state.trades, ...(sale.trade ? [sale.trade] : [])],
      }
    },
    {
      position: open(order),
      cash: -order.sizeUsd,
      fills: [] as { tokens: number; netUsd: number; grossUsd: number; mid: number }[],
      trades: [] as Trade[],
    },
  )
}
const paths = fc.tuple(orders, steps)

describe('money', () => {
  it('an account always equals its start plus its closed trades', () =>
    holds(paths, ([order, path]) => {
      const { cash, trades } = trade(order, path)
      near(
        cash,
        trades.reduce((total, { pnlUsd }) => total + pnlUsd, 0),
      )
    }))
  it('counts every position as one trade, once', () =>
    holds(paths, ([order, path]) => {
      const { trades, position } = trade(order, path)
      expect(trades).toHaveLength(1)
      expect(position.tokensRemaining).toBe(0)
    }))
  it('never sells more than it holds', () =>
    holds(paths, ([order, path]) => {
      const { fills } = trade(order, path)
      const bought = open(order).tokens
      const sold = fills.reduce((total, { tokens }) => total + tokens, 0)
      expect(fills.every(({ tokens }) => tokens >= 0)).toBe(true)
      expect(sold).toBeLessThanOrEqual(bought * (1 + 1e-9))
    }))
  it('never earns more than selling everything at the best price seen', () =>
    holds(paths, ([order, path]) => {
      const best = Math.max(...path.map(({ priceUsd }) => priceUsd))
      const most = (best / order.priceUsd) * order.sizeUsd
      const [{ proceedsUsd } = { proceedsUsd: Infinity }] = trade(order, path).trades
      expect(proceedsUsd).toBeLessThanOrEqual(most * (1 + 1e-9))
    }))
  it('never sells above the market price', () =>
    holds(paths, ([order, path]) => {
      for (const { tokens, netUsd, grossUsd, mid } of trade(order, path).fills) {
        expect(grossUsd).toBeLessThanOrEqual(tokens * mid * (1 + 1e-9))
        expect(netUsd).toBeLessThanOrEqual(grossUsd)
      }
    }))
  it('costs never help: higher fees never raise a result', () =>
    holds(
      fc.tuple(orders, steps, between(0, 10), between(0, 1)),
      ([order, path, morePct, moreUsd]) => {
        const dearer: Settings = {
          ...order.settings,
          feePct: order.settings.feePct + morePct,
          fixedFeeUsd: order.settings.fixedFeeUsd + moreUsd,
        }
        const [cheap] = trade(order, path).trades
        const [dear] = trade({ ...order, settings: dearer }, path).trades
        expect(dear!.pnlUsd).toBeLessThanOrEqual(cheap!.pnlUsd + 1e-9 * Math.abs(cheap!.pnlUsd))
      },
    ))
  it('never gains on a price that did not move', () =>
    holds(fc.tuple(orders, fc.integer({ min: 1, max: 6 })), ([order, slices]) => {
      const path = Array.from({ length: slices }, (_, index) => ({
        priceUsd: order.priceUsd,
        liquidityUsd: null,
        sellFraction: 1 / (slices - index),
      }))
      const { liquidityUsd, settings, sizeUsd } = order
      expect(trade(order, path).trades[0]!.pnlUsd).toBeLessThanOrEqual(1e-9 * sizeUsd)
      expect(
        clipRoundTripCostPct(slices, sizeUsd, liquidityUsd, settings.feePct, settings.fixedFeeUsd),
      ).toBeGreaterThanOrEqual(-1e-9)
    }))
  it('values an open position at what selling it now would bring', () =>
    holds(fc.tuple(orders, prices), ([order, priceUsd]) => {
      const { mint } = open(order)
      const tick = { mint, priceUsd, liquidityUsd: null, at: START + 1 }
      const position: Position = mark(open(order), tick)
      const { netUsd } = sell(position, sellAll, order.settings, START + 1).fill
      near(liquidationValue(position, order.settings), Math.max(0, netUsd))
    }))
  it('never sizes a trade above the cash, the share per trade or the risk allowed', () =>
    holds(
      fc.record({
        strategy: strategies,
        settings: costSettings,
        equityUsd: between(1, 1e5),
        isProven: fc.boolean(),
        cashShare: between(0, 1),
        liquidityUsd: anySize(1, 1e9),
      }),
      ({ strategy, settings, equityUsd, isProven, cashShare, liquidityUsd }) => {
        const cashUsd = equityUsd * cashShare
        const { ok, sizeUsd } = risk({
          pool: pool({ strategy, cashUsd, equityUsd, dayStartEquityUsd: equityUsd }),
          strategy,
          candidate: candidate({ liquidityUsd }),
          confidence: 0.9,
          open: [],
          settings,
          isProven,
        })
        expect(sizeUsd > 0).toBe(ok)
        if (ok) expect(sizeUsd).toBeGreaterThanOrEqual(RULES.smallestTradeUsd)
        if (ok) expect(equityUsd).toBeGreaterThanOrEqual(emptyBelowUsd(settings))
        expect(sizeUsd).toBeLessThanOrEqual(cashUsd)
        expect(sizeUsd).toBeLessThanOrEqual(equityUsd * (settings.maxCoinPct / 100))
      },
    ))
})

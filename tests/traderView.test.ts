import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TraderChoice } from '../web/src/Settings.tsx'
import { TraderResults } from '../web/src/Analytics.tsx'
import { boughtByBot } from '../web/src/boughtByBot.ts'
import { TraderBadge } from '../web/src/Agents.tsx'
import type { Traders } from '../shared/types.ts'
import { Desk } from '../server/desk.ts'
import { engine } from '../server/engine/index.ts'
import { DeskWorld } from './properties/deskWorld.ts'
import { expect, it, vi } from 'vitest'
import { Terminal } from '../server/terminal.ts'
import { capReading } from '../web/src/Terminal.tsx'
import { candidate, position } from './engine/helpers.ts'
import { between, holds } from './properties/check.ts'

it('only keeps new ticks for the open coin across range changes and slow details', async () => {
  const terminal = new Terminal({
    rows: () => [],
    coin: async (mint) => candidate({ mint }),
    known: (mint) => ({ details: candidate({ mint }), bars: [] }),
    bars: async () => [],
    mayAct: () => true,
    onChange: () => {},
  })
  const opening = terminal.showCoin('first')
  const now = Date.now()
  const tick = (at: number, priceUsd: number, mint = 'first') => ({
    mint,
    priceUsd,
    at,
    liquidityUsd: null,
  })
  terminal.onPrices([tick(now, 2)], now)
  await opening
  await terminal.showRange('hours')
  terminal.onPrices([tick(now - 1, 5)], now)
  terminal.onPrices([tick(now + 3000, 6, 'second')], now + 3000)
  expect(terminal.state.coin?.ticks).toEqual([{ at: now, priceUsd: 2 }])
  terminal.onPrices([tick(now + 1200001, 4)], now + 1200001)
  expect(terminal.state.coin?.ticks).toEqual([{ at: now + 1200001, priceUsd: 4 }])
  expect(terminal.state.coin?.openingPrice).toBe(2)
  await terminal.showCoin('second')
  expect(terminal.state.coin?.ticks).toEqual([])
  terminal.showFeed()
  terminal.onPrices([tick(now, 5)], now)
  expect(terminal.state.coin).toBeNull()
})
it('ages the quote at 15 seconds and requires a real minute of readings', () => {
  const details = candidate({ mcapUsd: 500000, priceUsd: 1 })
  const ticks = [
    { at: 1000, priceUsd: 1 },
    { at: 61000, priceUsd: 2 },
  ]
  const read = (now: number) => capReading({ details, ticks, openingPrice: 0.5 }, now)
  expect(read(75999)).toMatchObject({
    cap: 1000000,
    mark: 5000000,
    minute: 100,
    since: 300,
    fresh: true,
  })
  expect(read(76000)).toMatchObject({ fresh: false, minute: null })
  expect(capReading({ details, ticks: ticks.slice(1) }, 61000).minute).toBeNull()
  for (const missing of [{ priceUsd: 0 }, { mcapUsd: 0 }, { priceUsd: NaN }])
    expect(capReading({ details: { ...details, ...missing }, ticks }, 61000).cap).toBeNull()
})
it('uses supply from a single snapshot and the next higher round mark', async () => {
  await holds(between(1000, 1e11), (value) => {
    const reading = capReading(
      { details: candidate({ priceUsd: 2, mcapUsd: value }), ticks: [{ priceUsd: 4, at: 100 }] },
      100,
    )
    expect(reading.cap).toBe(value * 2)
    expect(reading.mark).toBeGreaterThan(value * 2)
  })
})

it('only a trading quote or heartbeat counts time against a missing held price', async () => {
  const world = new DeskWorld()
  world.desk.shutdown()
  const terminal = new Terminal({
    rows: () => [],
    coin: async (mint) => candidate({ mint }),
    bars: async () => [],
    mayAct: () => true,
    onChange: () => {},
  })
  await terminal.showCoin('selected')
  const quote = (mint: string) => ({ mint, priceUsd: 2, liquidityUsd: null, at: world.now })
  const fetchPrices = vi.fn(async (mints: string[]) =>
    mints.filter((mint) => mint === 'selected').map(quote),
  )
  const desk = new Desk({
    store: world.store,
    usage: world.usage,
    now: () => world.now,
    terminal,
    engine: { ...engine, fetchPrices },
    coins: { byMint: async () => [] },
    judges: {
      judge: vi.fn(),
      tune: vi.fn(),
      steer: vi.fn(),
      chooseStrategy: vi.fn(),
      prepare: vi.fn(),
      activity: [],
    },
  })
  try {
    await desk.priceTick()
    expect(fetchPrices.mock.calls).toEqual([[['selected']]])
    expect(terminal.state.coin?.ticks).toHaveLength(1)
    desk.positions = [position({ mint: 'held', lastPriceAt: world.now, openedAt: world.now })]
    world.now += 3000
    await desk.priceTick()
    expect(desk.positions[0]?.silentMs).toBe(0)
    world.now += 3000
    fetchPrices.mockImplementationOnce(async (mints) =>
      mints.filter((mint) => mint !== 'held').map(quote),
    )
    await desk.priceTick()
    expect(desk.positions[0]?.silentMs).toBe(3000)
    expect(fetchPrices).toHaveBeenCalledTimes(3)
  } finally {
    desk.shutdown()
  }
})

const record: Traders = {
  rules: { trades: 12, avgPct: 0, wonPct: 50 },
  bot: { trades: 12, avgPct: 0, wonPct: 50 },
  ai: { trades: 0, avgPct: null, wonPct: null },
  asked: 12,
  verdict: 'needs more data',
  why: 'Still waiting for completed trades.',
}
it('keeps unknown results distinct from measured zero and reports the server verdict', () => {
  for (const verdict of ['needs more data', 'bot', 'ai'] as const) {
    const html = renderToStaticMarkup(
      createElement(TraderResults, { traders: { ...record, verdict } }),
    )
    expect(html).toContain(record.why)
    expect(html).toContain('0.00%')
    expect(html).toContain('50.0%')
    expect(html.match(/unknown/g)).toHaveLength(2)
    expect(html).toContain(
      verdict === 'needs more data'
        ? 'Needs more data'
        : verdict === 'bot'
          ? 'Bot recommended'
          : 'AI recommended',
    )
  }
})
it('shows the selected trader independently of who leads and respects manual control', () => {
  for (const trader of ['bot', 'ai'] as const) {
    const html = renderToStaticMarkup(createElement(TraderChoice, { trader, traders: record }))
    expect(html).toContain('Who buys and sells')
    expect(html).toContain(record.why)
    expect(html.match(/<input[^>]*checked[^>]*>/g)).toHaveLength(1)
    expect(html.match(/<input[^>]*checked[^>]*>/)?.[0]).toContain('value="' + trader + '"')
    for (const mine of [false, true]) {
      const badge = renderToStaticMarkup(createElement(TraderBadge, { trader, mine }))
      expect(badge).toContain(
        mine
          ? 'You have control'
          : trader === 'bot'
            ? 'The bot trades what the AI chose'
            : 'AI decides',
      )
      expect(badge.includes('<svg')).toBe(!mine && trader === 'bot')
    }
  }
})

it('distinguishes a rule buy from a skip and a measured zero', () => {
  const decision = { answers: [], failures: [], confidence: null, action: 'buy' as const }
  expect(boughtByBot(decision)).toBe(true)
  expect(boughtByBot({ ...decision, action: 'skip' })).toBe(false)
  expect(boughtByBot({ ...decision, confidence: 0 })).toBe(false)
})

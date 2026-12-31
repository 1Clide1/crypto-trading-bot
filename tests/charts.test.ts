import { describe, expect, it, vi } from 'vitest'
import { Charts } from '../server/charts.ts'
import { inPlainWords } from '../server/engine/http.ts'
import { Terminal } from '../server/terminal.ts'
import type { Bar, Candidate } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const bar = (close: number): Bar => ({ time: NOON, open: 1, high: 2, low: 1, close })

describe('charts loaded ahead of time', () => {
  const setup = () => {
    const clock = { now: NOON }
    const read = vi.fn(async (mint: string): Promise<Bar[]> => (mint === 'none' ? [] : [bar(1)]))
    const next = ['A', 'B', 'C'].map((mint) => ({ mint, pool: null }))
    return { clock, read, charts: new Charts({ read, next: () => next, now: () => clock.now }) }
  }
  it('loads the coins at the top one by one, and each again only when it is old', async () => {
    const { clock, read, charts } = setup()
    await charts.work()
    await charts.work()
    expect(read).toHaveBeenCalledTimes(1)
    for (const seconds of [12, 24, 36, 48]) {
      clock.now = NOON + seconds * 1000
      await charts.work()
    }
    expect(read.mock.calls.map(([mint]) => mint)).toEqual(['A', 'B', 'C'])
    expect(charts.ready('A')).toHaveLength(1)
    clock.now = NOON + 6 * 60_000
    expect(charts.ready('A')).toBeNull()
  })
  it('keeps what it has when the source has nothing', async () => {
    const { read, charts } = setup()
    await charts.load('A', null)
    read.mockResolvedValue([])
    expect(await charts.load('A', null)).toHaveLength(1)
    expect(await charts.load('none', null)).toEqual([])
  })
})

describe('opening a coin', () => {
  const setup = () => {
    const facts = Promise.withResolvers<Candidate | null>()
    const bars = Promise.withResolvers<Bar[]>()
    const terminal = new Terminal({
      rows: () => [],
      coin: () => facts.promise,
      bars: () => bars.promise,
      known: (mint) => ({ details: candidate({ mint, bundledPct: null }), bars: [] }),
      mayAct: () => true,
      onChange: vi.fn(),
    })
    return { facts, bars, terminal }
  }
  const settled = () => new Promise((resolve) => setImmediate(resolve))
  it('shows the page at once, then the chart, and the slow safety facts last', async () => {
    const { facts, bars, terminal } = setup()
    const opening = terminal.showCoin('A')
    expect(terminal.state).toMatchObject({
      page: 'coin',
      coin: { details: { mint: 'A' }, bars: [] },
    })
    bars.resolve([bar(1)])
    await settled()
    expect(terminal.state.coin).toMatchObject({
      bars: [{ close: 1 }],
      details: { bundledPct: null },
    })
    facts.resolve(candidate({ mint: 'A', bundledPct: 40 }))
    expect(await opening).toMatch(/linked wallets 40\.0%/)
    expect(terminal.state.coin).toMatchObject({ bars: [{ close: 1 }], details: { bundledPct: 40 } })
  })
  it('does not come back to a coin that was left while it loaded', async () => {
    const { facts, bars, terminal } = setup()
    const opening = terminal.showCoin('A')
    terminal.showFeed()
    bars.resolve([bar(1)])
    facts.resolve(candidate({ mint: 'A' }))
    await opening
    expect(terminal.state).toMatchObject({ page: 'feed', coin: null })
  })
  it('asks less and less often for candles that do not exist', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOON })
    const bars = vi.fn(async (): Promise<Bar[]> => [])
    const terminal = new Terminal({
      ...{ rows: () => [], coin: async () => candidate(), bars, mayAct: () => true },
      onChange: vi.fn(),
    })
    await terminal.showCoin('A')
    // Ten minutes, looked at every second.
    for (const second of Array(600).keys()) {
      vi.setSystemTime(NOON + second * 1000)
      await terminal.refreshCoin()
    }
    vi.useRealTimers()
    expect(bars.mock.calls.length).toBeLessThan(10)
  })
  it('stays open with what the feed knows while the source is busy', async () => {
    const { facts, bars, terminal } = setup()
    const opening = terminal.showCoin('A')
    bars.resolve([bar(1)])
    facts.reject(new Error('HTTP 429 from somewhere'))
    expect(await opening).not.toBeNull()
    expect(terminal.state).toMatchObject({ page: 'coin', coin: { details: { mint: 'A' } } })
  })
  it('says what went wrong in plain words', () => {
    expect(inPlainWords('HTTP 429 from lite-api.jup.ag')).toMatch(/busy/)
    expect(inPlainWords('HTTP 503 from https://x.y/z?a=1')).not.toMatch(/HTTP|x\.y/)
    expect(inPlainWords('Press Take over first.')).toBe('Press Take over first.')
  })
  it('goes back to the feed when the coin may not be shown after all', async () => {
    const { facts, bars, terminal } = setup()
    const opening = terminal.showCoin('A')
    bars.resolve([])
    facts.resolve(null)
    expect(await opening).toBeNull()
    expect(terminal.state.page).toBe('feed')
  })
})

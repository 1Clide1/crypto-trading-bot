import * as fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { WalletChannels, readChannel } from '../server/walletChannels.ts'
import { ENOUGH_TRADES } from '../shared/profit.ts'
import { interestIn, parseWallets } from '../shared/wallets.ts'
import type { TrackedWallet, WalletTrade } from '../shared/wallets.ts'
import { walletProfit } from '../shared/walletProfit.ts'
import { holds } from './properties/check.ts'

const NOW = Date.UTC(2026, 11, 31, 12)
const HOUR = 60 * 60_000
const ME = 'A'.repeat(40)
const OTHER = 'B'.repeat(40)

const trade = (
  mint: string,
  side: WalletTrade['side'],
  tokens: number,
  amountUsd: number,
  hoursAgo: number,
): WalletTrade => ({
  ...{ signature: `${mint}${side}${hoursAgo}`, wallet: ME, mint, side, tokens, amountUsd },
  ...{ priceUsd: amountUsd / tokens, at: NOW - hoursAgo * HOUR, seenAt: NOW },
})
/** Bought for $100 and sold for that much more or less. */
const round = (mint: string, gainUsd: number) => [
  trade(mint, 'buy', 10, 100, 5),
  trade(mint, 'sell', 10, 100 + gainUsd, 4),
]
const rounds = (gains: number[]) => gains.flatMap((gain, index) => round(`c${index}`, gain))
const times = (count: number, value: number) => Array<number>(count).fill(value)

describe('whether a trader really makes money', () => {
  it.each([
    ['confirmed', 'half of them won and there is a profit', [...times(10, 30), ...times(10, -20)]],
    ['unknown', 'one coin is missing', times(ENOUGH_TRADES - 1, 50)],
    ['losing', 'nine in ten won, but the rest lost more', [...times(18, 5), ...times(2, -90)]],
    ['unknown', 'one lucky coin hides that most of them lose', [400, ...times(19, -10)]],
    ['losing', 'it broke even', [...times(10, 10), ...times(10, -10)]],
  ])('%s when %s', (verdict, _why, gains) => {
    expect(walletProfit(rounds(gains), NOW).verdict).toBe(verdict)
  })
  it('counts coins that were never sold as lost, once they are forgotten', () => {
    const wins = rounds(times(20, 10))
    const kept = (hoursAgo: number) =>
      Array.from({ length: 21 }, (_, index) => trade(`kept${index}`, 'buy', 10, 100, hoursAgo))
    expect(walletProfit([...wins, ...kept(10)], NOW)).toMatchObject({
      ...{ coins: 20, forgotten: 0, verdict: 'confirmed' },
    })
    expect(walletProfit([...wins, ...kept(5 * 24)], NOW)).toMatchObject({
      ...{ coins: 41, forgotten: 21, netUsd: 200 - 2_100, verdict: 'losing' },
    })
  })
  it('leaves out what was bought before the app watched', () => {
    expect(walletProfit([trade('old', 'sell', 10, 9_000, 1)], NOW).coins).toBe(0)
    // Half of what it sold was bought earlier, at a price nobody here knows.
    const mixed = [trade('mixed', 'buy', 10, 100, 5), trade('mixed', 'sell', 20, 300, 4)]
    expect(walletProfit(mixed, NOW)).toMatchObject({ coins: 1, won: 1, netUsd: 50 })
  })
  it('adds up to what came in minus what went out, in any order and any slices', () =>
    holds(
      fc.record({
        paid: fc.integer({ min: 1, max: 10_000 }),
        slices: fc.array(fc.integer({ min: 1, max: 5_000 }), { minLength: 1, maxLength: 6 }),
      }),
      ({ paid, slices }) => {
        const sales = slices.map((usd, index) =>
          trade('coin', 'sell', 60 / slices.length, usd, 9 - index),
        )
        const { netUsd, coins } = walletProfit(
          [...sales.toReversed(), trade('coin', 'buy', 60, paid, 20)],
          NOW,
        )
        expect(coins).toBe(1)
        expect(netUsd).toBeCloseTo(slices.reduce((total, usd) => total + usd, 0) - paid, 4)
      },
    ))
  it('nobody is followed who loses money, and the confirmed ones are named', () => {
    const wallets = new Map(
      [ME, OTHER].map((address): [string, TrackedWallet] => [
        address,
        {
          ...{ address, label: address, sources: ['user'], status: 'on', note: '' },
          ...{ trades30d: 30, split: {}, addedAt: 0, readTo: 0 },
        },
      ]),
    )
    const buys = [ME, OTHER].map((wallet) => ({ ...trade('coin', 'buy', 1, 100, 1), wallet }))
    const look = (mine: 'confirmed' | 'losing') =>
      interestIn(buys, wallets, NOW, (wallet) => (wallet === ME ? mine : 'unknown')).get('coin')
    expect(look('confirmed')).toMatchObject({ bought: 2, holding: 2, confirmed: 1 })
    expect(look('losing')).toMatchObject({ bought: 1, holding: 1, confirmed: 0 })
  })
})

const message = (name: string, wallet: string, id: number) => `
  <div data-post="SomeChannel/${id}"><div class="tgme_widget_message_text js-message_text" dir="auto">
  ${name}, a KOL with 7.2K followers, just <b>sold</b> $1.5K in $CFM!<br/>made $1.2M in profit<br/>
  CA: <code>${'C'.repeat(40)}pump</code> | <a href="https://x.y/${'D'.repeat(40)}">Link</a><br/>
  Wallet: <code>${wallet}</code> | <a href="https://x.y">Link</a></div></div>`

describe('channels that name wallets', () => {
  it('takes only the wallet, never a coin, and only plain letters of a name', () => {
    const page = message('Sun', ME, 71) + message('<i>Evil</i> &lt;b&gt;"x"', OTHER, 70)
    expect(readChannel(page + message('Sun again', ME, 72))).toEqual({
      wallets: [
        { address: ME, label: 'Sun' },
        { address: OTHER, label: 'Evil bx' },
      ],
      oldest: 70,
    })
    expect(readChannel('<html>nothing here</html>')).toEqual({ wallets: [], oldest: null })
  })
  it('reads older pages slowly at the start, and then only the newest now and then', async () => {
    const clock = { now: NOW }
    const add = vi.fn()
    const fetchPage = vi.fn(async (url: string) => {
      const before = Number(/before=(\d+)/.exec(url)?.[1] ?? 1_000)
      return message('Sun', ME, before - 20)
    })
    const channels = new WalletChannels({
      ...{ add, fetchPage, now: () => clock.now, store: { hasReadHistory: true } },
      settings: () => ({ walletChannels: ['SomeChannel'] }),
    })
    await channels.work()
    await channels.work()
    expect(fetchPage).toHaveBeenCalledTimes(1)
    // An hour, looked at every second.
    for (const second of Array(3_600).keys()) {
      clock.now = NOW + second * 1_000
      await channels.work()
    }
    const urls = fetchPage.mock.calls.map(([url]) => url)
    expect(urls[0]).toBe('https://t.me/s/SomeChannel')
    expect(urls[1]).toBe('https://t.me/s/SomeChannel?before=980')
    expect(urls.filter((url) => url.includes('before'))).toHaveLength(14)
    expect(urls.length).toBeLessThan(23)
    expect(add).toHaveBeenLastCalledWith([{ address: ME, label: 'Sun' }], 'telegram SomeChannel')
  })
  it('waits when the page refuses, instead of asking again at once', async () => {
    const fetchPage = vi.fn(() => Promise.reject(new Error('HTTP 429 from t.me')))
    const clock = { now: NOW }
    const settings = { walletChannels: ['SomeChannel'] }
    const channels = new WalletChannels({
      ...{ add: vi.fn(), fetchPage, now: () => clock.now, store: { hasReadHistory: true } },
      settings: () => settings,
    })
    await channels.work()
    expect(channels.problem).toMatch(/SomeChannel could not be read.*429.*20 minutes/)
    settings.walletChannels = []
    await channels.work()
    expect(channels.problem).toBeNull()
    settings.walletChannels = ['SomeChannel']
    // Half a day, looked at every minute: each wait is longer than the one before.
    for (const minute of Array(12 * 60).keys()) {
      clock.now = NOW + minute * 60_000
      await channels.work()
    }
    expect(fetchPage.mock.calls.length).toBeLessThan(7)
    fetchPage.mockResolvedValueOnce('' as never)
    clock.now += 7 * 60 * 60_000
    await channels.work()
    expect(channels.problem).toBeNull()
  })
})

it('reads lists that write the name before the address', () => {
  const text = JSON.stringify([{ name: 'Sun', address: ME, emoji: 'x', tags: ['KOL'] }], null, 2)
  expect(parseWallets(text).wallets).toEqual([{ address: ME, label: 'Sun' }])
})

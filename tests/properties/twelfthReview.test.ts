import { expect, it, vi } from 'vitest'
import { engine } from '../../server/engine/index.ts'
import { byHandSoFar, whySwitch } from '../../server/engine/pool.ts'
import { Store } from '../../server/store.ts'
import { WalletWatch } from '../../server/walletWatch.ts'
import { LOCAL_GRADED, judgeLocal } from '../../shared/localModels.ts'
import type { Pool, Trade } from '../../shared/types.ts'

const NOW = Date.UTC(2026, 11, 31, 12)
const MIN = 60_000
const DAY = 24 * 60 * MIN

const scalp = engine.strategies.find(({ id }) => id === 'scalp')!
/** The strategy took over a minute ago, and has not traded yet. */
const justStarted = (equityUsd: number, byHandAtStartUsd: number): Pool =>
  ({
    byHandAtStartUsd,
    ...{ number: 1, startUsd: 100, cashUsd: equityUsd, equityUsd, strategy: 'scalp' },
    ...{ strategySince: NOW - MIN, strategyStartUsd: equityUsd, startedAt: NOW - DAY },
  }) as Pool

it('a strategy that just took over keeps its place while an earlier trade by hand is ahead', () => {
  // Bought by hand under the strategy before, and $12 ahead ever since.
  expect(whySwitch(justStarted(112, 12), [], scalp, 1, 12)).toBeNull()
})
it('an earlier loss by hand does not hide what the strategy itself loses', () => {
  // $12 was lost by hand before it took over. Since then the strategy lost $10 of the $88.
  const pool = { ...justStarted(88, -12), equityUsd: 78 }
  const byHand = {
    ...{ id: 'mine', mint: 'M', strategy: 'scalp', pickedBy: 'user', pool: 1, pnlUsd: -12 },
    ...{ openedAt: NOW - 60 * MIN, closedAt: NOW },
  } as Trade
  expect(whySwitch(pool, [byHand], scalp, 1)).toMatchObject({ trigger: 'drop' })
})

it('a local model that guesses is not called useful before it was compared', () => {
  const { verdict } = judgeLocal({
    ...{ model: 'small', asked: 60, failed: 0, usualMs: 900, slowMs: 900, costUsd: 0 },
    ...{ graded: 60, error: 0.4, shared: LOCAL_GRADED - 1, sharedError: 0.4, rivalError: 0.1 },
  })
  expect(verdict).toBe('testing')
})

it('sales while the app was closed are unknown, not losses', async () => {
  const store = new Store(':memory:')
  vi.spyOn(store, 'hasReadHistory', 'get').mockReturnValue(true)
  const wallet = 'A'.repeat(40)
  const closedAt = NOW - 5 * DAY
  store.saveWallet({
    ...{ address: wallet, label: 'one', sources: ['user'], status: 'on', note: '' },
    ...{ trades30d: 25, split: {}, addedAt: closedAt - DAY, readTo: closedAt },
  })
  for (const index of Array(25).keys())
    store.saveWalletTrade({
      ...{ signature: `buy${index}`, wallet, mint: `coin${index}`, side: 'buy', tokens: 1 },
      ...{ priceUsd: 100, amountUsd: 100, at: closedAt - MIN, seenAt: closedAt },
    })
  const clock = { now: NOW }
  const watch = new WalletWatch({
    ...{ store, now: () => clock.now, solUsd: () => 100 },
    ...{ settings: () => ({ launchpads: {} }), launchpadsOf: async () => new Map() },
    // The server knows about two days. What was signed in the three before that is gone.
    read: async (questions) => questions.map(() => []),
  })
  await watch.work()
  clock.now += 20_000
  await watch.work()
  expect(watch.profits.get(wallet)?.verdict).toBe('unknown')
})

it('knows what was won and lost by hand when the next strategy takes over', () => {
  const trades = [
    { id: 'closed', pickedBy: 'user', pool: 1, pnlUsd: -12 },
    { id: 'other pool', pickedBy: 'user', pool: 2, pnlUsd: -40 },
    { id: 'desk', pickedBy: 'rule', pool: 1, pnlUsd: -7 },
  ] as Trade[]
  expect(byHandSoFar({ number: 1 }, trades, 5)).toBe(-7)
})
it('a wallet with more transactions than one answer holds has a gap as well', async () => {
  const store = new Store(':memory:')
  vi.spyOn(store, 'hasReadHistory', 'get').mockReturnValue(true)
  const address = 'A'.repeat(40)
  const readTo = NOW - 10 * 60 * MIN
  store.saveWallet({
    ...{ address, label: 'one', sources: ['user'], status: 'on', note: '' },
    ...{ trades30d: 25, split: {}, addedAt: NOW - DAY, readTo },
  })
  const signed = Array.from({ length: 1_000 }, (_, index) => ({
    ...{ signature: `s${index}`, err: null },
    blockTime: Math.floor((NOW - index * 25_000) / 1000),
  }))
  const watch = new WalletWatch({
    ...{ store, now: () => NOW, solUsd: () => 100, read: async () => [signed] },
    ...{ settings: () => ({ launchpads: {} }), launchpadsOf: async () => new Map() },
  })
  await watch.work()
  expect(store.wallets().get(address)!.gaps).toEqual([readTo])
})

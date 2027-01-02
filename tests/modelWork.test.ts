import { sql } from 'kysely'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { migrate } from '../server/db/connect.ts'
import type { BudgetUse, ModelRound, OwnStrategy, PromptChange } from '../server/db/modelWork.ts'
import { Store } from '../server/store.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const NOW = Date.UTC(2027, 0, 2, 12)
const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
}, 60_000)
afterAll(() => postgres.stop())
const open = async () => {
  const { database } = postgres.connect()
  const store = new Store(':memory:', { database })
  await store.open()
  return { database, store }
}

const round: ModelRound = {
  ...{ id: 'a', packageId: 'p1', provider: 'gemini', model: 'neon', version: 'v1', enter: true },
  ...{ strategy: null, note: 'why', resultPct: -3.5, latencyMs: 900, error: null, at: NOW },
}
const strategy: OwnStrategy = {
  ...{ version: 'own@1', name: 'Mine', spec: { stopPct: 10 }, origin: { provider: 'local' } },
  ...{ status: 'testing', trades: 0, expectedPct: null, wonPct: null, verdict: 'early', at: NOW },
}
const use: BudgetUse = { provider: 'gemini', weekStart: NOW, usedPct: 12, at: NOW }
const change: PromptChange = {
  ...{
    id: 'c',
    job: 'judge',
    variantId: 'short',
    kept: false,
    gainPct: null,
    reason: 'luck',
    at: NOW,
  },
}

it('keeps the work of the models, and brings it back as it was', async () => {
  const { store } = await open()
  await store.saveModelRound(round)
  // One answer for each package, model and version. A second one would count twice.
  await store.saveModelRound({ ...round, id: 'b', enter: false })
  expect(await store.modelRounds()).toEqual([round])
  await store.saveOwnStrategy(strategy)
  await store.saveOwnStrategy({ ...strategy, spec: { stopPct: 99 }, trades: 40, verdict: 'losing' })
  expect(await store.ownStrategies()).toEqual([{ ...strategy, trades: 40, verdict: 'losing' }])
  await store.saveBudgetUse(use)
  await store.saveBudgetUse({ ...use, usedPct: 3, at: NOW - 1_000 })
  expect(await store.budgetUse()).toEqual([use])
  await store.savePromptChange(change)
  expect(await store.promptChanges()).toEqual([change])
  await store.close()
})

it('refuses what cannot be true', async () => {
  const { store } = await open()
  const wrong = [
    store.saveModelRound({ ...round, id: 'x', packageId: 'p2', resultPct: Number.NaN }),
    store.saveModelRound({ ...round, id: 'y', packageId: 'p3', latencyMs: -1 }),
    store.saveModelRound({ ...round, id: 'z', packageId: 'p4', resultPct: -101 }),
    store.saveOwnStrategy({ ...strategy, version: 'own@2', wonPct: 120 }),
    store.saveBudgetUse({ ...use, usedPct: Infinity }),
  ]
  for (const save of wrong) await expect(save).rejects.toThrow()
  expect(await store.modelRounds()).toHaveLength(1)
  await store.close()
})

it('adds a table with a lower number also after a higher one', async () => {
  const { database } = postgres.connect()
  // As on a computer that got 0030 before 0025 was merged.
  await sql`drop table source_limits`.execute(database)
  await sql`delete from kysely_migration where name = '0025_source_limits'`.execute(database)
  expect(await migrate(database)).toEqual(['0025_source_limits'])
  await database.destroy()
})

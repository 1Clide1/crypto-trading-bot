import * as fc from 'fast-check'
import { afterAll, beforeAll, expect, describe, it } from 'vitest'
import { adopt, adoptedChanges, saveAttempt, undo } from '../server/db/improvements.ts'
import { saveResult } from '../server/db/labResults.ts'
import { engine } from '../server/engine/index.ts'
import { STRATEGIES, ownPlan, planOf, withAdopted } from '../server/engine/strategies.ts'
import { Store } from '../server/store.ts'
import { Tryouts } from '../server/tryouts.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Adopted, ExitPlan } from '../shared/types.ts'
import { candidate, pool, position } from './engine/helpers.ts'
import { MemoryDatabase } from './memoryDatabase.ts'
import { between, holds } from './properties/check.ts'

const NOON = Date.UTC(2026, 11, 31, 12)
const [scalp] = STRATEGIES
const CLOSER: ExitPlan = { ...scalp!.exit, stopPct: 4, maxHoldMinutes: 10 }
const adopted = (over: Partial<Adopted> = {}): Adopted => ({
  ...{ strategy: 'scalp', exit: CLOSER, since: NOON, why: 'Proven.', ...over },
})

describe('a way of selling the loop proved to be better', () => {
  it('is used by its strategy only, and never when its stop is wider', () =>
    holds(fc.record({ stopPct: between(0.5, 30) }), ({ stopPct }) => {
      const next = withAdopted([adopted({ exit: { ...CLOSER, stopPct } })])
      const original = scalp!.exit.stopPct
      expect(next[0]!.exit.stopPct).toBe(stopPct <= original ? stopPct : original)
      expect(next[0]!.changed !== undefined).toBe(stopPct <= original)
      expect(next.slice(1)).toEqual(STRATEGIES.slice(1))
    }))
  it('never reaches a trade that is already open', () => {
    const before = position({ strategy: 'scalp', entryPrice: 1, lastPrice: 0.95, openedAt: NOON })
    const after = { ...before, ...ownPlan(withAdopted([adopted()])[0]!) }
    const [old, fresh] = [before, after].map((own) =>
      engine.exit({ ...own, lastPriceAt: NOON }, DEFAULT_SETTINGS, NOON),
    )
    // Down 5%: the old stop is at 6%, the new one at 4%.
    expect(old).toBeNull()
    expect(fresh).toMatchObject({ reason: 'stop' })
    expect(planOf(before)).toEqual(scalp!.exit)
  })
  it('does not make a buy any larger, although its stop is closer', () => {
    const sizeWith = (strategies: typeof STRATEGIES) => {
      const verdict = { ...engine, strategies }.risk({
        ...{ pool: pool(), strategy: 'scalp', candidate: candidate(), confidence: 0.8 },
        ...{ open: [], settings: DEFAULT_SETTINGS, isProven: true },
      })
      return verdict.ok ? verdict.sizeUsd : 0
    }
    expect(sizeWith(withAdopted([adopted()]))).toBe(sizeWith(STRATEGIES))
    expect(sizeWith(STRATEGIES)).toBeGreaterThan(0)
  })
  it('starts its own record, because older results were made another way', () => {
    const clock = { now: NOON - 1_000 }
    const strategies = [...STRATEGIES]
    const store = new Store(':memory:')
    const tryouts = new Tryouts({
      ...{ engine: { ...engine, strategies }, store, settings: () => DEFAULT_SETTINGS },
      ...{ bundledPct: async () => 0, now: () => clock.now },
    })
    const see = (mint: string) =>
      tryouts.note([
        {
          ...{ coin: candidate({ mint }), wantedBy: ['scalp'], status: 'ready', isTest: false },
          ...{ fitPct: 100, priority: 90, why: '' },
        },
      ])
    see('Before')
    strategies[0] = withAdopted([adopted()])[0]!
    clock.now = NOON + 1_000
    see('After')
    expect(tryouts.all.map(({ mint }) => mint)).toEqual(['Before', 'After'])
    expect(tryouts.inUse.map(({ mint }) => mint)).toEqual(['After'])
    expect(tryouts.record[0]).toMatchObject({ strategy: 'scalp', following: 1 })
    expect(tryouts.all[1]!.position!.exitPlan).toEqual(CLOSER)
    expect(tryouts.all[0]!.position!.exitPlan).toBeUndefined()
  })
})

describe('in the database', () => {
  const postgres = new MemoryDatabase()
  beforeAll(() => postgres.start(), 60_000)
  afterAll(() => postgres.stop())
  it('is only adopted after it was kept, and gone once it is undone', async () => {
    const { database } = postgres.connect()
    const lab = { strategyId: 'lab-scalp', name: 'Scalp', style: 'day', versionId: 'root' } as const
    const result = {
      ...{
        trades: 1,
        coins: 1,
        days: 9,
        averagePct: 1,
        wonPct: 1,
        surelyAbovePct: 0,
        chancePct: 0,
      },
      ...{ insteadPct: {}, hasPassed: false, isKnown: true, why: '', months: [] },
    }
    await saveResult(database, lab, 'backtest-1', result, NOON)
    const save = (toVersion: string, exit: ExitPlan, isBetter: boolean, at: number) =>
      saveAttempt(
        database,
        { root: 'root', fromVersion: 'root', toVersion, before: scalp!.exit },
        { label: 'x', exit, isBetter, why: '', averagePct: 1, beforePct: 0, trades: 9 },
        at,
      )
    await saveResult(database, { ...lab, versionId: 'first' }, 'backtest-2', result, NOON)
    await save('first', CLOSER, true, NOON)
    await save('second', scalp!.exit, false, NOON + 1)
    const rows = await database.selectFrom('improvements').select('id').orderBy('at').execute()
    expect(await adoptedChanges(database)).toEqual([])
    for (const { id } of rows) await adopt(database, id, scalp!.exit, 'It won again.', NOON + 5)
    expect(await adoptedChanges(database)).toEqual([
      { root: 'root', exit: CLOSER, since: NOON + 5, why: 'It won again.' },
    ])
    await undo(database, rows[0]!.id, 'Worse.', NOON + 9)
    expect(await adoptedChanges(database)).toEqual([])
  })
  it('stays with an open trade over a restart', async () => {
    const connect = () =>
      new Store(':memory:', {
        ...{ database: postgres.connect().database, strategies: STRATEGIES },
      })
    const store = connect()
    await store.open()
    await postgres.run(`
      insert into launchpads (id, name, access) values ('pad', 'Pad', 'full')
        on conflict (id) do nothing;
      insert into coins (mint, launchpad_id) values ('CoinA', 'pad')`)
    store.savePool(pool())
    store.savePosition(
      position({
        ...{ id: 'open', mint: 'CoinA', launchpadId: 'pad', entryMcapUsd: 5e6 },
        strategy: 'scalp',
        pool: 1,
        exitPlan: CLOSER,
        openedAt: NOON,
        lastPriceAt: NOON,
      }),
    )
    await store.settle()
    expect(
      await postgres.connect().database.selectFrom('data_issues').select('reason').execute(),
    ).toEqual([])
    await store.close()
    const again = connect()
    await again.open()
    expect(again.positions()[0]!.exitPlan).toEqual(CLOSER)
    await again.close()
  })
  it('stays with a coin that is followed, so it counts for that way of selling only', async () => {
    const connect = () =>
      new Store(':memory:', {
        ...{ database: postgres.connect().database, strategies: STRATEGIES },
      })
    const store = connect()
    await store.open()
    const followed = (id: string) => ({
      ...{ id, strategy: 'scalp' as const, mint: 'CoinB', at: NOON, priceUsd: 1, resultPct: 2 },
      ...{ status: 'done' as const, position: null, upFirst: 'yes' as const },
    })
    store.saveTryout({ ...followed('changed'), exitPlan: CLOSER })
    store.saveTryout(followed('as-written'))
    await store.settle()
    await store.close()
    const again = connect()
    await again.open()
    const plans = new Map(again.tryouts().map(({ id, exitPlan }) => [id, exitPlan]))
    expect(plans.get('changed')).toEqual(CLOSER)
    expect(plans.has('as-written')).toBe(true)
    expect(plans.get('as-written')).toBeUndefined()
    await again.close()
  })
})

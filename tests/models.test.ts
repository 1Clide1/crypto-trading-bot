import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Judges } from '../server/agents/judges.ts'
import type { Reply } from '../server/agents/judges.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { findMadeUp, lookAfterDatabase, purgeWrong } from '../server/db/care.ts'
import type { DatabaseConfig } from '../server/db/connect.ts'
import { Store } from '../server/store.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Decision, JudgeAnswer } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const COIN = 'Mint111111111111111111111111111111111111111'
const postgres = new MemoryDatabase()
beforeAll(async () => {
  await postgres.start()
}, 60_000)
beforeEach(() => postgres.empty())
afterAll(() => postgres.stop())

const open = async () => {
  const { database } = postgres.connect()
  const store = new Store(':memory:', { database })
  await store.open()
  return { database, store }
}
const answer = (pUpFirst: number, model: string): JudgeAnswer => ({
  ...{ provider: 'claude', seat: 'Momentum', model, pUpFirst, pMoveAlreadySpent: 0 },
  ...{ pManipulated: 0, bestStrategy: 'none', note: '', latencyMs: 1, tokens: 1 },
})
const decision = (id: string, answers: JudgeAnswer[], outcome: boolean | null): Decision => ({
  ...{ id, at: NOON, mint: COIN, symbol: 'A', priceUsd: 1, score: 50, answers, failures: [] },
  ...{ confidence: 0.5, action: 'skip', reason: '', strategies: [], outcome },
  resolvedAt: outcome === null ? null : NOON,
})

describe('what a model costs and how good it is', () => {
  it('saves for every question which model did which job, and what it cost', async () => {
    const { store } = await open()
    const usage = new UsageTracker(store)
    usage.setConfigured('claude', true)
    usage.setConfigured('grok', true)
    const value = {
      ...{ p_up_first: 0.1, p_move_already_spent: 0.1, p_manipulated: 0.1 },
      ...{ best_strategy: 'none', note: 'no' },
    }
    const claude: Reply = {
      ...{ value, model: 'claude-small', tokens: 30, tokensIn: 20, tokensOut: 10, costUsd: 0.001 },
    }
    const judges = new Judges(usage, {
      claude: () => Promise.resolve(claude),
      grok: () => Promise.reject(new Error('busy')),
    })
    await (
      await judges.judge(candidate(), DEFAULT_SETTINGS)
    ).late
    await judges.steer('What now?', DEFAULT_SETTINGS)
    await store.settle()
    const scores = await store.modelScores()
    expect(store.health.issues).toBe(0)
    expect(
      scores
        .map(({ model, job, calls, failed, costUsd }) => [model, job, calls, failed, costUsd])
        .toSorted((left, right) => String(left[1]).localeCompare(String(right[1]))),
    ).toEqual([
      // What Grok would have cost is unknown, which is not the same as free.
      [DEFAULT_SETTINGS.grokModel, 'check', 1, 1, null],
      ['claude-small', 'judge', 1, 0, 0.001],
      ['claude-small', 'screen', 1, 0, 0.001],
    ])
    await store.close()
  })
  it('grades only what is known, each model on its own answers', async () => {
    const { store } = await open()
    const call = { at: NOON, provider: 'claude', tokens: 1, latencyMs: 1_000, ok: true }
    const unknown = { tokensIn: null, tokensOut: null, costUsd: null }
    store.addCall({ ...call, ...unknown, model: 'good', job: 'judge' })
    store.addCall({ ...call, ...unknown, latencyMs: 3_000, model: 'good', job: 'judge' })
    store.addCall({ ...call, ...unknown, tokens: 2, model: 'poor', job: 'judge' })
    store.addCall({ ...call, ...unknown, tokens: 3, model: 'good', job: 'screen' })
    // From before models were written down.
    store.addCall({ ...call, ...unknown, tokens: 4, model: null, job: null })
    store.saveDecision(decision('one', [answer(0.9, 'good'), answer(0.2, 'poor')], true))
    const question = { targetPct: 12, stopPct: 8, minutes: 90 }
    store.saveDecision({ ...decision('two', [answer(0.1, 'good')], false), question })
    store.saveDecision(decision('three', [answer(0.9, 'good')], null))
    await store.settle()
    const scores = await store.modelScores()
    const scoreOf = (model: string, job: string) =>
      scores.find((score) => score.model === model && score.job === job)
    expect(scores).toHaveLength(3)
    expect(scoreOf('good', 'judge')).toMatchObject({ calls: 2, usualMs: 2_000, graded: 2 })
    expect(scoreOf('good', 'judge')!.error).toBeCloseTo(0.01)
    expect(scoreOf('poor', 'judge')!.error).toBeCloseTo(0.64)
    // Chance is one half for the first question and 40% for the second.
    expect(scoreOf('good', 'judge')!.guessing).toBeCloseTo((0.5 ** 2 + 0.4 ** 2) / 2)
    expect(scoreOf('poor', 'judge')!.guessing).toBeCloseTo(0.25)
    expect(scoreOf('good', 'screen')).toMatchObject({ graded: 0, error: null })
    await store.close()
  })
})

describe('made-up records', () => {
  it('are found, and real ones are not called made up', async () => {
    const { database } = await open()
    await postgres.run(`
      insert into coins (mint) values ('${COIN}');
      insert into prices (mint, at, source, price_usd) values ('${COIN}', now(), 'jupiter', 1);
      insert into candle_series (mint, minutes, source) values ('${COIN}', 5, 'geckoterminal');
      insert into candle_series (benchmark, minutes, source) values ('BTC', 5, 'coinbase')`)
    expect(await findMadeUp(database)).toEqual([])
    await postgres.run(`
      insert into coins (mint) values ('CoinA');
      insert into prices (mint, at, source, price_usd) values ('${COIN}', now(), 'test', 1)`)
    expect(await findMadeUp(database)).toEqual([
      '1 coins without a real address',
      '1 prices from an unknown source',
    ])
    await postgres.run(`
      insert into candle_series (mint, minutes, source) values ('${COIN}', 5, 'test');
      insert into candles (series_id, at, open, high, low, close)
        select id, now(), 1, 1, 1, 1 from candle_series where source = 'test';
      insert into data_issues (id, at, source, reason) values
        ('old', now() - interval '31 days', 'prices', 'wrong'),
        ('new', now() - interval '29 days', 'prices', 'wrong')`)
    expect(await purgeWrong(database)).toEqual([
      '1 prices from an unknown source',
      '1 price histories from an unknown source',
      '1 refused records older than 30 days',
    ])
    // What is real stays.
    expect(await postgres.count('prices')).toBe(1)
    expect(await postgres.count('candle_series')).toBe(2)
    expect(await postgres.count(`data_issues where id = 'new'`)).toBe(1)
    expect(await purgeWrong(database)).toEqual([])
    await database.destroy()
  })
  it('are removed only when the backup of that day was restored with records in it', async () => {
    const { database } = await open()
    await postgres.run(`
      insert into coins (mint) values ('${COIN}');
      insert into prices (mint, at, source, price_usd) values ('${COIN}', now(), 'test', 1)`)
    const care = (backUp: () => Promise<string>, rows: number) =>
      lookAfterDatabase(database, {} as DatabaseConfig, 'desk', 'folder', {
        ...{ backUp, testRestore: async () => ({ 'public.prices': rows }) },
      })
    const works = async () => 'today.dump'
    const failed = await care(() => Promise.reject(new Error('the disk is full')), 1)
    expect(failed).toMatchObject({ purged: [], problem: 'the disk is full' })
    expect(await care(works, 0)).toMatchObject({ purged: [], backup: 'today.dump' })
    expect(await postgres.count('prices')).toBe(1)
    expect((await care(works, 1)).purged).toEqual(['1 prices from an unknown source'])
    expect(await postgres.count('prices')).toBe(0)
    await database.destroy()
  })
})

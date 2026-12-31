import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Judges } from '../server/agents/judges.ts'
import type { AskFn, TrialAnswer } from '../server/agents/judges.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { CoinLooks } from '../server/coinLooks.ts'
import { ModelTrials } from '../server/modelTrials.ts'
import { Store } from '../server/store.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'
import { MemoryDatabase } from './memoryDatabase.ts'

const NOON = Date.UTC(2026, 11, 30, 12)
const MIN = 60_000

describe('comparing models', () => {
  const setup = (usedPct: number, claude: AskFn) => {
    const usage = new UsageTracker(new Store(':memory:'))
    usage.setConfigured('claude', true)
    usage.reportWindows('claude', [
      { label: 'weekly limit', usedPct, resetsAt: Date.now() + 1_000_000 },
    ])
    return new Judges(usage, { claude, grok: () => Promise.reject(new Error('off')) })
  }
  const value = {
    ...{ p_up_first: 0.7, p_move_already_spent: 0, p_manipulated: 0 },
    ...{ best_strategy: 'none', note: '' },
  }
  it('asks each model exactly the same, and keeps a failure as a failure', async () => {
    const claude = vi.fn<AskFn>(async ({ model }) => {
      if (model === 'sonnet') throw new Error('no answer within 45s')
      return { value, model: 'claude-haiku-9', tokens: 5, costUsd: 0.001 }
    })
    const answers = await setup(10, claude).compare(candidate(), DEFAULT_SETTINGS)
    const asked = claude.mock.calls.map(([{ model, ...question }]) => [model, question] as const)
    expect(asked.map(([model]) => model)).toEqual(['sonnet', 'haiku'])
    expect(asked[0]![1]).toEqual(asked[1]![1])
    expect(answers).toMatchObject([
      { model: 'sonnet', pUpFirst: null, costUsd: null, error: 'no answer within 45s' },
      { model: 'claude-haiku-9', pUpFirst: 0.7, costUsd: 0.001, error: null },
    ])
  })
  it('judges with the stronger model and moves the screen with the small one', async () => {
    const claude = vi.fn<AskFn>(async ({ model }) => ({ value, model, tokens: 1 }))
    const judges = setup(10, claude)
    await judges.judge(candidate(), { ...DEFAULT_SETTINGS, agentsPerProvider: 1 })
    await judges.steer('What now?', DEFAULT_SETTINGS)
    expect(claude.mock.calls.map(([{ model }]) => model)).toEqual(['sonnet', 'haiku'])
  })
  it('stops when usage gets short, because trading comes first', async () => {
    const claude = vi.fn<AskFn>(async ({ model }) => ({ value, model, tokens: 1 }))
    const nearly = DEFAULT_SETTINGS.usageWarnPct + 1
    expect(await setup(nearly, claude).compare(candidate(), DEFAULT_SETTINGS)).toEqual([])
    expect(claude).not.toHaveBeenCalled()
  })
})

describe('grading models', () => {
  const postgres = new MemoryDatabase()
  beforeAll(async () => {
    await postgres.start()
  }, 60_000)
  afterAll(() => postgres.stop())

  it('counts only questions that all of them answered, on coins that moved', async () => {
    const { database } = postgres.connect()
    const store = new Store(':memory:', { database })
    await store.open()
    const clock = { now: NOON }
    const looks = new CoinLooks({
      ...{ store, settings: () => DEFAULT_SETTINGS, now: () => clock.now },
    })
    const say = (model: string, pUpFirst: number | null): TrialAnswer => ({
      ...{ provider: 'claude', model, pUpFirst, latencyMs: 1_000, costUsd: 0.01 },
      error: pUpFirst === null ? 'late' : null,
    })
    const rounds = [
      { mint: 'Rises', answers: [say('small', 0.9), say('large', 0.6)] },
      { mint: 'Falls', answers: [say('small', 0.1), say('large', 0.4)] },
      // The small one had no answer, so the large one must not gain from this.
      { mint: 'RisesToo', answers: [say('small', null), say('large', 1)] },
      { mint: 'Flat', answers: [say('small', 1), say('large', 0)] },
    ]
    const queue = [...rounds]
    const trials = new ModelTrials({
      ...{ store, looks, now: () => clock.now, isOn: () => true },
      coins: () => queue.map(({ mint }) => ({ coin: candidate({ mint }), status: 'waiting' })),
      ask: async () => queue.shift()!.answers,
    })
    await looks.work()
    await trials.work()
    const round = async (left: number): Promise<void> => {
      if (!left) return
      await trials.work()
      clock.now += 11 * MIN
      await trials.work()
      await round(left - 1)
    }
    await round(rounds.length)
    await store.settle()
    expect(await postgres.count('model_trials')).toBe(8)
    expect([...looks.following].toSorted()).toEqual(['Falls', 'Flat', 'Rises', 'RisesToo'])
    await postgres.run(`update coin_looks set outcome = case
      when mint like 'Rises%' then 'up' when mint = 'Falls' then 'down' else 'neither' end`)
    const scores = await store.trialScores()
    expect(
      scores.map(({ model, asked, failed, graded }) => [model, asked, failed, graded]),
    ).toEqual([
      ['large', 4, 0, 3],
      ['small', 4, 1, 2],
    ])
    const [large, small] = scores
    expect(small!.error).toBeCloseTo(0.01)
    // On the two questions both answered, not on the third, where the large one was sure and right.
    expect(small!.rivalError).toBeCloseTo(0.16)
    expect(large!.rivalError).toBeNull()
    // Coins used to compare models are not something the desk itself thought.
    expect(await store.settleLooks(clock.now)).toEqual([])
    expect(store.health.issues).toBe(0)
    await store.close()
  })
})

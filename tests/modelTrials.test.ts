import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Judges } from '../server/agents/judges.ts'
import type { AskFn, TrialAnswer } from '../server/agents/judges.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { BusyComputer } from '../server/local/cost.ts'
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
    expect(asked.map(([model]) => model)).toEqual(['sonnet', 'haiku', 'opus'])
    expect(asked[0]![1]).toEqual(asked[1]![1])
    expect(answers).toMatchObject([
      { model: 'sonnet', pUpFirst: null, costUsd: null, error: 'no answer within 45s' },
      { model: 'claude-haiku-9', pUpFirst: 0.7, costUsd: 0.001, error: null },
      {},
    ])
  })
  it('judges with the stronger model and moves the screen with the small one', async () => {
    const claude = vi.fn<AskFn>(async ({ model }) => ({ value, model, tokens: 1 }))
    const judges = setup(10, claude)
    await judges.judge(candidate(), { ...DEFAULT_SETTINGS, agentsPerProvider: 1 })
    await judges.steer('What now?', DEFAULT_SETTINGS)
    expect(claude.mock.calls.map(([{ model }]) => model)).toEqual(['sonnet', 'haiku'])
  })
  it('asks the costly model only every fourth time', async () => {
    const claude = vi.fn<AskFn>(async ({ model }) => ({ value, model, tokens: 1 }))
    const judges = setup(10, claude)
    for (const turn of [1, 2, 3, 4, 5]) {
      await judges.compare(candidate(), DEFAULT_SETTINGS)
      const costly = claude.mock.calls.filter(([{ model }]) => model === 'opus')
      expect(costly).toHaveLength(Math.ceil(turn / 4))
    }
  })
  it('stops when usage gets short, because trading comes first', async () => {
    const claude = vi.fn<AskFn>(async ({ model }) => ({ value, model, tokens: 1 }))
    const nearly = 76
    expect(await setup(nearly, claude).compare(candidate(), DEFAULT_SETTINGS)).toEqual([])
    expect(claude).not.toHaveBeenCalled()
  })
})

describe('models on this computer', () => {
  it('a computer that is busy is no failure of the model', async () => {
    const usage = new UsageTracker(new Store(':memory:'))
    const judges = new Judges(usage, { local: () => Promise.reject(new BusyComputer('RAM')) })
    expect(await judges.answerLater('small', 'x')).toBeNull()
  })
  it('the time a model needs to load does not count as slowness', async () => {
    const usage = new UsageTracker(new Store(':memory:'))
    const local: AskFn = async ({ model }) => {
      await new Promise((resolve) => setTimeout(resolve, 60))
      return {
        value: { p_up_first: 0.6, p_move_already_spent: 0, p_manipulated: 0 },
        ...{ model, tokens: 1, loadMs: 1_000 },
      }
    }
    const answer = await new Judges(usage, { local }).answerLater('small', 'x')
    expect(answer!.latencyMs).toBe(0)
  })
})

describe('grading models', () => {
  const postgres = new MemoryDatabase()
  beforeAll(async () => {
    await postgres.start()
  }, 60_000)
  afterAll(() => postgres.stop())

  it('compares one model with itself, with and without the results of the desk', async () => {
    const { database } = postgres.connect()
    const store = new Store(':memory:', { database })
    await store.open()
    const answer = (mint: string, model: string, pUpFirst: number) =>
      store.saveTrial({
        ...{ mint, at: NOON, provider: 'claude', model, pUpFirst },
        ...{ latencyMs: 1, costUsd: null, error: null, isLater: false },
      })
    for (const mint of ['Up', 'Down', 'OnlyPlain']) {
      store.saveLook({ mint, symbol: mint, at: NOON, reason: 'trial', priceUsd: 1 })
      answer(mint, 'claude-sonnet-9', 0.5)
      if (mint !== 'OnlyPlain')
        answer(mint, 'claude-sonnet-9 with briefing', mint === 'Up' ? 0.9 : 0.1)
    }
    store.saveTrial({
      ...{ mint: 'Up', at: NOON, provider: 'claude', model: 'sonnet', pUpFirst: null },
      ...{ latencyMs: 1, costUsd: null, error: 'late', isLater: false },
    })
    await store.settle()
    await postgres.run(
      `update coin_looks set outcome = case mint when 'Down' then 'down' else 'up' end`,
    )
    const score = (await store.briefingScore())!
    expect(score.graded).toBe(2)
    expect(score.withError).toBeCloseTo(0.01)
    expect(score.withoutError).toBeCloseTo(0.25)
    // The same questions for a dearer one, which was right about both.
    const dearer = (mint: string, pUpFirst: number) =>
      store.saveTrial({
        ...{ mint, at: NOON, provider: 'claude', model: 'claude-opus-9', pUpFirst },
        ...{ latencyMs: 1, costUsd: 0.02, error: null, isLater: false },
      })
    dearer('Up', 0.9)
    dearer('Down', 0.1)
    store.saveTrial({
      ...{ mint: 'Up', at: NOON, provider: 'local', model: 'Qwen3.5-4B', pUpFirst: 0.6 },
      ...{ latencyMs: 1, costUsd: null, error: null, isLater: false },
    })
    await store.settle()
    // Sonnet has no known price here, so it is compared with nobody. A local one is free.
    const { pairs, prices } = await store.modelPairs()
    expect(prices).toHaveLength(2)
    expect(pairs).toMatchObject([{ cheaper: 'Qwen3.5-4B', dearer: 'claude-opus-9', shared: 1 }])
    expect(pairs[0]!.cheaperError).toBeCloseTo(0.16)
    expect(pairs[0]!.dearerError).toBeCloseTo(0.01)
    // It is no model of its own, and a failure still gets the name of the plain model.
    const plain = (await store.trialScores()).map(({ model, asked }) => [model, asked])
    expect(plain).toContainEqual(['claude-sonnet-9', 4])
    expect(plain).toHaveLength(3)
    await store.close()
    await postgres.run('truncate coin_looks, model_trials cascade')
  })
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
    const sat: string[] = []
    const free = { is: true }
    const onPairs = vi.fn()
    const trials = new ModelTrials({
      ...{ store, looks, onPairs, now: () => clock.now, isOn: () => true },
      coins: () => queue.map(({ mint }) => ({ coin: candidate({ mint }), status: 'waiting' })),
      ask: async (coin, onAsked) => {
        onAsked(`about ${coin.mint}`)
        return queue.shift()!.answers
      },
      exam: {
        models: () => ['new'],
        ask: async (model, prompt) => {
          sat.push(prompt)
          return { ...say(model, 0.5), provider: 'local' }
        },
        isFree: () => free.is,
        done: () => Promise.resolve(),
      },
    })
    await looks.work()
    await trials.work()
    expect(onPairs).toHaveBeenCalledWith([])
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
    // A new local model answers what is known by now, once each, and only while nothing needs it.
    free.is = false
    clock.now += 5 * MIN
    await trials.work()
    await trials.work()
    expect(sat).toEqual([])
    free.is = true
    clock.now += 5 * MIN
    await trials.work()
    await trials.work()
    expect(sat).toEqual(['about RisesToo', 'about Falls', 'about Rises'])
    await store.settle()
    expect(await store.openQuestions('new', 10)).toEqual([])
    const later = (await store.trialScores()).find(({ model }) => model === 'new')
    expect(later).toMatchObject({ graded: 3, error: 0.25 })
    // Coins used to compare models are not something the desk itself thought.
    expect(await store.settleLooks(clock.now)).toEqual([])
    expect(store.health.issues).toBe(0)
    await store.close()
  })
})

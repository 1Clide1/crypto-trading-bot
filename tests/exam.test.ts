import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { examResults, saveExam } from '../server/db/exams.ts'
import { IDEAS_SCHEMA } from '../server/agents/ideas.ts'
import type { Ask, Reply } from '../server/agents/judges.ts'
import { pilotRequest, pilotSchema, readCommand } from '../server/agents/pilot.ts'
import type { PilotView } from '../server/agents/pilot.ts'
import { sitExam } from '../server/exam.ts'
import { BusyComputer } from '../server/local/cost.ts'
import { LocalExam } from '../server/localExam.ts'
import { capacityOf } from '../shared/capacity.ts'
import { JOBS, hasPassed, markOf, mayDo } from '../shared/exams.ts'
import type { ExamJob, ExamResult } from '../shared/exams.ts'
import { autoChoice, bestLocal } from '../shared/localModels.ts'
import type { LocalModel } from '../shared/localModels.ts'
import { UnusableAnswer, canShare, launchArgs } from '../server/local/engine.ts'
import type { LocalFile } from '../server/local/library.ts'
import { MemoryDatabase } from './memoryDatabase.ts'
import { explainForm, withShortTexts } from '../server/local/question.ts'

const GIB = 1024 ** 3
const CARD = { totalBytes: 8 * GIB, freeBytes: 7.4 * GIB }
const QWEN: LocalFile = {
  ...{ id: 'Qwen4-35B-A3B-UD-IQ4_XS', path: 'q.gguf', files: ['q.gguf'], bytes: 30 * GIB },
  ...{ isGuessingAhead: false, isMixture: true },
}

describe('a model that is larger than the graphics card', () => {
  it('may run when it is made of experts and the rest fits in the RAM', () => {
    expect(canShare(QWEN, CARD, 32 * GIB)).toBe(true)
    // Any other large model would crawl, and one that fits does not need this.
    expect(canShare({ ...QWEN, isMixture: false }, CARD, 32 * GIB)).toBe(false)
    expect(canShare({ ...QWEN, bytes: 5 * GIB }, CARD, 32 * GIB)).toBe(false)
    expect(canShare(QWEN, CARD, 16 * GIB)).toBe(false)
    expect(canShare(QWEN, null, 32 * GIB)).toBe(false)
  })
  it('is only locked in the RAM while 3 GB stay free for the user', () => {
    const modeWith = (freeGb: number) => {
      const start = { file: QWEN, card: CARD, port: 1, seats: 1, freeRamBytes: freeGb * GIB }
      const args = launchArgs(start, () => true)
      return args[args.indexOf('--load-mode') + 1]
    }
    expect(modeWith(21.2)).toBe('dio')
    expect(modeWith(21)).toBe('auto')
    expect(modeWith(6)).toBe('auto')
  })
})

it('no local model thinks aloud, because that would use up its answer', () => {
  const small = { ...QWEN, id: 'gemma-4-E4B-it-Q4_K_M', bytes: 5 * GIB, isMixture: false }
  for (const file of [QWEN, small]) {
    const start = { file, card: CARD, port: 1, seats: 1, freeRamBytes: 20 * GIB }
    const args = launchArgs(start, () => true)
    expect(args[args.indexOf('--reasoning-budget') + 1]).toBe('0')
  }
})

describe('the form of an answer, as a small model gets it', () => {
  it('explains what is inside a list as well', () => {
    const text = explainForm(IDEAS_SCHEMA)
    expect(text).toContain('- ideas')
    expect(text).toContain('  - new_value')
    expect(text).toContain('  - why')
  })
  it('gives every text an end, also inside a list, and leaves a fixed form alone', () => {
    const { properties } = withShortTexts(IDEAS_SCHEMA) as {
      properties: { ideas: { items: { properties: Record<string, object> } } }
    }
    expect(properties.ideas.items.properties['why']).toHaveProperty('maxLength')
    const pilot = withShortTexts(pilotSchema()) as { properties: Record<string, object> }
    expect(pilot.properties['target']).not.toHaveProperty('maxLength')
    expect(pilot.properties['reason']).toHaveProperty('maxLength')
  })
})

const coins = [{ mint: 'M0', text: 'Coin1 $4M, ready' }]
const seen = (over: Partial<PilotView['view']>, positions: PilotView['positions'] = []) => ({
  ...{ view: { page: 'feed' as const, coins, ...over }, positions, recent: [] },
})
describe('the commands an agent on the screen may choose from', () => {
  const actionsOf = (view: PilotView) =>
    (pilotSchema(view) as { properties: { action: { enum: string[] } } }).properties.action.enum
  it('are only those that can work on the page', () => {
    expect(actionsOf(seen({}))).toEqual(['open_coin', 'wait'])
    expect(actionsOf(seen({ page: 'coin' }))).toEqual([
      ...['open_feed', 'open_coin', 'consider_buying', 'wait'],
    ])
    expect(actionsOf(seen({ coins: [] }, [{} as PilotView['positions'][number]]))).toEqual([
      ...['sell', 'wait'],
    ])
  })
  it('are never refused for the page they are on', () => {
    for (const page of ['feed', 'coin'] as const)
      for (const action of actionsOf(seen({ page })))
        expect(typeof readCommand({ action, target: '1' }, seen({ page }))).toBe('object')
  })
  it('come with the coin that is open', () => {
    const notes = { plan: null, record: [] }
    expect(pilotRequest(seen({ page: 'coin', open: 'Coin1 $4M, ready' }), notes)).toContain(
      '"open_coin_is":"Coin1 $4M, ready"',
    )
    expect(pilotRequest(seen({}), notes)).not.toContain('open_coin_is')
  })
})

const reply = (value: unknown): Reply => ({ value, model: 'made-up', tokens: 1 })
describe('the exam', () => {
  const sit = (job: ExamJob, answer: (request: Ask) => unknown) =>
    sitExam((request) => Promise.resolve(reply(answer(request))), 'made-up', job, {
      ...{ questions: 6, together: 3, provider: 'local' },
    })
  it.each(JOBS)(
    '%s: an answer that says nothing is never right, and counted as unusable',
    async (job) => {
      const result = await sit(job, () => ({}))
      expect(result).toMatchObject({ asked: 6, right: 0 })
      // An empty answer about the feed is read as "no preference", which is allowed but wrong here.
      expect(result.unusable).toBe(job === 'feed' ? 0 : 6)
      expect(result.example).not.toBeNull()
    },
  )
  it('notices a model that says the same about every coin', async () => {
    const same = {
      ...{ p_up_first: 0.6, p_move_already_spent: 0.1, p_manipulated: 0.1 },
      ...{ best_strategy: 'scalp', note: '' },
    }
    expect(await sit('judge', () => same)).toMatchObject({ right: 0, unusable: 0 })
    expect(await sit('check', () => same)).toMatchObject({ right: 0, unusable: 0 })
  })
  it('gives full marks to one that reads the figures', async () => {
    const best = await sit('strategy', ({ prompt }) => {
      const { measured } = JSON.parse(prompt) as {
        measured: { strategy: string; average_result_pct: number }[]
      }
      const [top] = measured.toSorted(
        (left, right) => right.average_result_pct - left.average_result_pct,
      )
      return { strategy: top!.strategy, reason: 'It made the most.' }
    })
    expect(best).toMatchObject({ right: 6, unusable: 0, example: null })
    const screen = await sit('screen', ({ prompt }) => {
      const { page, coins: rows } = JSON.parse(prompt) as { page: string; coins: string[] }
      const ready = rows.findIndex((text) => text.includes(', ready,'))
      if (page === 'coin') return { action: 'consider_buying', target: '', reason: '' }
      return ready < 0
        ? { action: 'wait', target: '', reason: '' }
        : { action: 'open_coin', target: String(ready + 1), reason: '' }
    })
    expect(screen).toMatchObject({ right: 6, unusable: 0 })
  })
  it('keeps going when a model gives no answer', async () => {
    const result = await sitExam(() => Promise.reject(new Error('late')), 'made-up', 'pick', {
      ...{ questions: 5, together: 2, provider: 'local' },
    })
    expect(result).toMatchObject({ right: 0, unusable: 5, usualMs: null, example: 'late' })
  })
})

describe('what a local model may do', () => {
  const result = (over: Partial<ExamResult> = {}): ExamResult => ({
    ...{ model: 'small', job: 'screen', together: 1, asked: 20, right: 18, unusable: 0 },
    ...{ usualMs: 900, slowMs: 1_200, at: 1_000, example: null, ...over },
  })
  it('rests on enough answers, most of them right, and nearly all of use', () => {
    expect(hasPassed(result({ right: 14 }))).toBe(true)
    expect(hasPassed(result({ right: 13 }))).toBe(false)
    expect(hasPassed(result({ right: 16, unusable: 3 }))).toBe(false)
  })
  it('is unknown without an exam, and the newest one counts', () => {
    const failed = result({ right: 5 })
    expect(mayDo([], 'small', 'screen')).toBeNull()
    expect(mayDo([result({ asked: 19 })], 'small', 'screen')).toBeNull()
    expect(mayDo([failed], 'other', 'screen')).toBeNull()
    expect(mayDo([failed], 'small', 'judge')).toBeNull()
    expect(mayDo([failed], 'small', 'screen')).toBe(false)
    // The harness got better, and so did the model.
    expect(mayDo([failed, result({ at: 2_000 })], 'small', 'screen')).toBe(true)
    expect(mayDo([result({ at: 500 }), failed], 'small', 'screen')).toBe(false)
  })
})

describe('the exam the app gives by itself', () => {
  const setup = (over: { isFree?: boolean; ask?: () => Promise<Reply> } = {}) => {
    const saved: ExamResult[] = []
    const clock = { now: 40 * 24 * 60 * 60_000 }
    const state = { isFree: over.isFree ?? true, model: 'small' as string | null }
    const exam = new LocalExam({
      chosen: () => (state.model === null ? null : { id: state.model, seats: 2 }),
      results: () => saved,
      ask: over.ask ?? (() => Promise.resolve(reply({}))),
      save: (result) => Promise.resolve(void saved.push({ ...result, at: clock.now })),
      ...{ isFree: () => state.isFree, now: () => clock.now },
    })
    const round = async () => {
      await exam.work()
      clock.now += 61_000
    }
    return { exam, saved, clock, state, round }
  }
  it('takes one job after the other, and then stops for a month', async () => {
    const { saved, clock, round } = setup()
    for (const job of JOBS) {
      await round()
      expect(saved.at(-1)).toMatchObject({ job, asked: 20, together: 2 })
    }
    await round()
    expect(saved).toHaveLength(JOBS.length)
    clock.now += 31 * 24 * 60 * 60_000
    await round()
    expect(saved.at(-1)?.job).toBe('judge')
  })
  it('waits while an agent needs the model, and while none is on', async () => {
    const { saved, state, round } = setup({ isFree: false })
    await round()
    Object.assign(state, { isFree: true, model: null })
    await round()
    expect(saved).toEqual([])
    state.model = 'small'
    await round()
    expect(saved).toHaveLength(1)
  })
  it('blames no model for a computer that is busy', async () => {
    const { saved, round } = setup({ ask: () => Promise.reject(new BusyComputer('No room.')) })
    await round()
    expect(saved).toEqual([])
  })
  it('gives a job that was failed another chance after a day', async () => {
    const { saved, clock, round } = setup()
    while (saved.length < JOBS.length) await round()
    clock.now += 23 * 60 * 60_000
    await round()
    expect(saved).toHaveLength(JOBS.length)
    clock.now += 2 * 60 * 60_000
    await round()
    expect(saved).toHaveLength(JOBS.length + 1)
  })
  it('keeps an exam with unreadable answers, but not one without answers', async () => {
    const bad = () => Promise.reject(new UnusableAnswer('It did not finish.'))
    const unreadable = setup({ ask: bad })
    await unreadable.round()
    expect(unreadable.saved).toMatchObject([{ unusable: 20, right: 0 }])
    const failingFirst = (count: number) => {
      const asked = { count: 0 }
      return () =>
        asked.count++ < count ? Promise.reject(new Error('HTTP 503')) : Promise.resolve(reply({}))
    }
    const few = setup({ ask: failingFirst(2) })
    await few.round()
    expect(few.saved).toHaveLength(1)
    const many = setup({ ask: failingFirst(3) })
    await many.round()
    expect(many.saved).toEqual([])
    // Not tried again at once, and it is tried again once the trouble may be over.
    await many.round()
    expect(many.saved).toEqual([])
    many.clock.now += 31 * 60_000
    await many.round()
    expect(many.saved).toHaveLength(1)
  })
})

describe('which local model is recommended', () => {
  const model = (id: string, right: number, usualMs: number, over: Partial<LocalModel> = {}) => ({
    ...{ id, bytes: GIB, canRun: true, seats: 1, verdict: 'testing', why: '', drive: 'C:' },
    ...{ isOwn: false, ...over },
    exam: markOf(
      JOBS.map((job) => ({
        ...{ model: id, job, together: 1, asked: 20, right, unusable: 0, at: 1, example: null },
        ...{ usualMs, slowMs: usualMs },
      })),
      id,
    )!,
  })
  const models = [model('quick', 10, 500, { seats: 3 }), model('good', 19, 3_000)] as LocalModel[]
  it('is the one that passed every job, before the quicker one that did not', () => {
    expect(bestLocal(models, [])).toMatchObject({ id: 'good' })
    expect(autoChoice(models, [], 'quick')).toBe('good')
    // Nothing changes for one that can do everything.
    expect(autoChoice(models, [], 'good')).toBe('good')
  })
  it('is the quicker one of two that are about as good', () => {
    const both = [model('slow', 19, 3_000), model('fast', 19, 900)] as LocalModel[]
    expect(bestLocal(both, [])).toMatchObject({ id: 'fast' })
  })
  it('never counts half an exam', () => {
    expect(markOf([], 'good')).toBeNull()
    const { exam, ...unknown } = models[1]!
    const half = { ...unknown, exam: { ...exam!, taken: 3 } }
    expect(bestLocal([models[0]!, half], [])).toMatchObject({ id: 'quick' })
  })
})

it('a list is as long as the model that works was right about', () => {
  expect(capacityOf('local', 'Qwen4-35B-A3B-UD-IQ4_XS')).toMatchObject({ most: 20, coins: 20 })
  for (const model of ['Qwen3.5-4B-Q4_K_M', 'nobody-knows-it', null])
    expect(capacityOf('local', model)).toMatchObject({ most: 5, coins: 15 })
  expect(capacityOf('claude', 'Qwen4-35B-A3B-UD-IQ4_XS').coins).toBe(80)
})

describe('exams in the database', () => {
  const postgres = new MemoryDatabase()
  beforeAll(() => postgres.start(), 60_000)
  afterAll(() => postgres.stop())
  it('are all kept, and the newest of each kind is shown', async () => {
    const { database } = postgres.connect()
    const own: ExamResult = {
      ...{ model: 'small', job: 'judge', together: 3, asked: 20, right: 9, unusable: 1 },
      ...{ usualMs: 1_234.5, slowMs: null, at: 1_000, example: 'It fell.' },
    }
    await saveExam(database, 'local', own)
    await saveExam(database, 'local', { ...own, right: 17, at: 2_000 })
    await saveExam(database, 'claude', { ...own, model: 'claude-x', together: 1 })
    expect(await postgres.count('agent_exams')).toBe(3)
    expect(await examResults(database)).toEqual([
      { ...own, model: 'claude-x', together: 1, usualMs: 1_235 },
      { ...own, right: 17, at: 2_000, usualMs: 1_235 },
    ])
  })
})

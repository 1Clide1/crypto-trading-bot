import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { Judges, combine } from '../server/agents/judges.ts'
import type { Ask, AskFn } from '../server/agents/judges.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { BusyComputer, cpuPct, hasRamFor, keptRamBytes } from '../server/local/cost.ts'
import { LocalEngine, fitsCard, launchArgs, seatsFor } from '../server/local/engine.ts'
import { Downloads, lookUpFile, searchHub } from '../server/local/hub.ts'
import type { HubFile } from '../server/local/hub.ts'
import { findLocalModels } from '../server/local/library.ts'
import type { LocalFile } from '../server/local/library.ts'
import { Locals } from '../server/local/locals.ts'
import { ContextNotes, MOST_COMPRESSED } from '../server/local/notes.ts'
import { compress, explainForm, withShortTexts } from '../server/local/question.ts'
import { Store } from '../server/store.ts'
import {
  LOCAL_ASKED,
  LOCAL_GRADED,
  autoChoice,
  bestLocal,
  judgeLocal,
  modelName,
} from '../shared/localModels.ts'
import { familyOf, modelTitle } from '../shared/modelNames.ts'
import type { ExamJob } from '../shared/exams.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Settings, TrialScore } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'

const GIB = 1024 ** 3
const folder = mkdtempSync(join(tmpdir(), 'desk-local-'))
afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))
const CARD = { totalBytes: 8 * GIB, freeBytes: 7.5 * GIB }
const card = () => Promise.resolve(CARD)
const file = (id: string, bytes = 2.6 * GIB): LocalFile => ({
  ...{
    id,
    path: `${id}.gguf`,
    files: [`${id}.gguf`],
    bytes,
    isGuessingAhead: false,
    isMixture: false,
  },
})
const score = (over: Partial<TrialScore>): TrialScore => {
  const { graded = LOCAL_GRADED, error = 0.2 } = over
  return {
    ...{ model: 'small', asked: LOCAL_ASKED, failed: 0, usualMs: 900, slowMs: 1_500, costUsd: 0 },
    ...{ graded, error, shared: graded, sharedError: error, rivalError: 0.21 },
    ...over,
  }
}

describe('finding models', () => {
  it('takes whole models for text, and leaves out parts, helpers and pictures', async () => {
    const own = join(folder, 'library')
    mkdirSync(join(own, 'media'), { recursive: true })
    const says = (splits: string) =>
      Buffer.concat([
        Buffer.from('GGUF tokenizer.ggml.model'),
        Buffer.from([8, 0, 0, 0, splits.length, 0, 0, 0, 0, 0, 0, 0]),
        Buffer.from(splits),
      ])
    const chat = says('gpt2')
    const guess = Buffer.concat([
      ...[chat, Buffer.from('qwen35.nextn_predict_layers')],
      Buffer.from([4, 0, 0, 0, 1, 0, 0, 0]),
    ])
    writeFileSync(join(own, 'Quick-Q4_K_M.gguf'), guess)
    writeFileSync(join(own, 'Plain-Q4_K_M.gguf'), chat)
    writeFileSync(join(own, 'Whole-00001-of-00002.gguf'), chat)
    // Another program calls every file the same, and this one only reads.
    mkdirSync(join(own, 'Jan-4b'))
    writeFileSync(join(own, 'Jan-4b', 'model.gguf'), chat)
    writeFileSync(join(own, 'Reader.gguf'), says('t5'))
    writeFileSync(join(own, 'Whole-00002-of-00002.gguf'), 'x'.repeat(100))
    writeFileSync(join(own, 'Half-00001-of-00002.gguf'), 'x')
    writeFileSync(join(own, 'mmproj-F16.gguf'), 'x')
    writeFileSync(join(own, 'media', 'picture.gguf'), 'GGUF flux')
    writeFileSync(join(own, 'media', 'Writer.gguf'), chat)
    writeFileSync(join(own, 'Unfinished.gguf.part'), 'x')
    const found = await findLocalModels([own, join(folder, 'missing')])
    expect(found.map(({ id, bytes, isGuessingAhead }) => [id, bytes, isGuessingAhead])).toEqual([
      ['Jan-4b', chat.length, false],
      ['Plain-Q4_K_M', chat.length, false],
      ['Writer', chat.length, false],
      ['Quick-Q4_K_M', guess.length, true],
      ['Whole', chat.length + 100, false],
    ])
  })
  it('gives small models several agents, and one that only just fits a single one', () => {
    expect([2.6, 5.3, 5.4].map((gb) => seatsFor(gb * GIB, CARD))).toEqual([3, 1, 1])
    expect([5.4, 6.4, 6.6, 14.7].map((gb) => fitsCard(gb * GIB, CARD))).toEqual([
      ...[true, true, false, false],
    ])
    expect(fitsCard(1, null)).toBe(false)
  })
  it('uses only the options an engine knows', () => {
    const start = {
      freeRamBytes: 20 * GIB,
      file: { ...file('a'), isGuessingAhead: true },
      card: CARD,
      port: 1,
      seats: 3,
    }
    const all = launchArgs(start, () => true)
    expect(all).toEqual(expect.arrayContaining(['--kv-unified', 'draft-mtp', '--fit-target']))
    const old = launchArgs(start, (option) => option === '--batch-size')
    expect(old).toContain('--batch-size')
    expect(old).not.toContain('--spec-type')
    // Only this computer can reach it.
    expect(old[old.indexOf('--host') + 1]).toBe('127.0.0.1')
  })
})

/** Behaves like llama-server: ready at once, refuses a wrong key, and says which model it is. */
const FAKE = `
const http = require('node:http')
const args = process.argv.slice(2)
const model = args[args.indexOf('--model') + 1]
http.createServer((request, response) => {
  if (request.url === '/health') return response.end('{}')
  if (request.headers.authorization !== 'Bearer ' + process.env.LLAMA_API_KEY)
    return response.writeHead(401).end()
  let body = ''
  request.on('data', (part) => (body += part)).on('end', () => {
    const { messages, response_format } = JSON.parse(body)
    const said = messages[1].content
    const answer = said === 'cut off' ? '{"model":' :
      JSON.stringify(messages[0].content.startsWith('You keep the notes')
        ? { notes: 'runner made 4% on 30 coins' }
        : { model, said, isStrict: Boolean(response_format.json_schema.schema) })
    setTimeout(() => response.end(JSON.stringify({
      choices: [{ message: { content: answer } }],
      usage: { prompt_tokens: 7, completion_tokens: 3 },
    })), said === 'slow' ? 400 : 0)
  })
}).listen(Number(args[args.indexOf('--port') + 1]), '127.0.0.1')
`
const running = new Set<LocalEngine>()
afterEach(async () => {
  for (const engine of running) await engine.stop()
  running.clear()
})
const request = (prompt: string, timeoutMs = 5_000): Ask => ({
  ...{ system: 's', prompt, model: 'm', timeoutMs, schema: { type: 'object' } },
})
interface Computer {
  free?: number
  hasRam?: boolean
  freeRam?: number
  notes?: ContextNotes
}
const engineWith = ({
  free = 7.5 * GIB,
  hasRam = true,
  freeRam = 16 * GIB,
  notes,
}: Computer = {}) => {
  const script = join(folder, 'fake.cjs')
  writeFileSync(script, FAKE)
  const started: string[] = []
  const engine = new LocalEngine({
    card: () => Promise.resolve({ ...CARD, freeBytes: free }),
    help: () => Promise.resolve(''),
    ...{ hasRam: () => hasRam, freeRam: () => freeRam },
    notes: notes ?? new ContextNotes(join(folder, 'notes')),
    process: () => Promise.resolve({ ramBytes: 1.5 * GIB, cpuSeconds: 3 }),
    launch: (_engine, args, env) => {
      started.push(args[args.indexOf('--model') + 1]!)
      return spawn(process.execPath, [script, ...args], {
        env,
        stdio: ['ignore', 'ignore', 'pipe'],
      })
    },
  })
  running.add(engine)
  return { engine, started }
}

describe('running a model', () => {
  it('starts it once, answers in the form that was asked for, and costs nothing', async () => {
    const { engine, started } = engineWith()
    const ask = (prompt: string) => engine.ask('x', file('small'), 3, request(prompt))
    const [first, second] = await Promise.all([ask('one'), ask('two')])
    expect(first).toEqual({
      loadMs: expect.any(Number) as number,
      ...{ value: { model: 'small.gguf', said: 'one', isStrict: true }, model: 'small' },
      ...{ tokens: 10, tokensIn: 7, tokensOut: 3, costUsd: 0 },
    })
    expect(second.value).toMatchObject({ said: 'two' })
    expect(started).toEqual(['small.gguf'])
    expect(engine.loaded).toBe('small')
  })
  it('changes to another model only when the first has finished answering', async () => {
    const { engine, started } = engineWith()
    const slow = engine.ask('x', file('small'), 1, request('slow'))
    const other = engine.ask('x', file('other'), 1, request('hello'))
    expect((await slow).value).toMatchObject({ model: 'small.gguf', said: 'slow' })
    expect((await other).value).toMatchObject({ model: 'other.gguf' })
    expect(started).toEqual(['small.gguf', 'other.gguf'])
  })
  it('waits when another program holds the graphics card, and starts nothing', async () => {
    const { engine, started } = engineWith({ free: 0.6 * GIB })
    await expect(engine.ask('x', file('small'), 1, request('hi'))).rejects.toThrow(BusyComputer)
    expect(started).toEqual([])
    expect(engine.loaded).toBeNull()
  })
  it('says so when an answer is late or cut off, and still answers the next one', async () => {
    const { engine } = engineWith()
    const ask = (prompt: string, ms?: number) =>
      engine.ask('x', file('small'), 1, request(prompt, ms))
    await ask('warm')
    await expect(ask('slow', 100)).rejects.toThrow('no answer within 0.1s')
    await expect(ask('cut off')).rejects.toThrow('did not finish')
    expect((await ask('again')).value).toMatchObject({ said: 'again' })
  })
})

describe('what a model costs this computer', () => {
  it('leaves as much RAM as keeps the computer stable', () => {
    expect([8, 16, 32, 64].map((gb) => Math.round(keptRamBytes(gb * GIB) / GIB))).toEqual([
      ...[2, 3, 5, 10],
    ])
    expect(hasRamFor(7.1 * GIB, 32 * GIB)).toBe(true)
    expect(hasRamFor(6.9 * GIB, 32 * GIB)).toBe(false)
  })
  it('starts nothing when too little RAM is free, and makes room when it gets short', async () => {
    const { engine, started } = engineWith({ hasRam: false })
    await expect(engine.ask('x', file('small'), 1, request('hi'))).rejects.toThrow(BusyComputer)
    expect(started).toEqual([])
    const short = engineWith({ freeRam: 1 * GIB }).engine
    await short.ask('x', file('small'), 1, request('hi'))
    await short.measure()
    expect(short.loaded).toBeNull()
  })
  it('shows what it takes, and nothing once it is stopped', async () => {
    const { engine } = engineWith()
    expect(engine.cost).toBeNull()
    await engine.ask('x', file('small'), 1, request('hi'))
    await engine.measure()
    expect(engine.cost).toMatchObject({
      ...{ contextTokens: 16_384, lastTokens: 7, questions: 1, compressed: 0, resets: 0 },
      ...{ ramBytes: 1.5 * GIB, cpuPct: null, cardBytes: 0 },
    })
    await engine.stop()
    expect(engine.cost).toBeNull()
  })
  it('works out the share of the processor, never outside 0 to 100', () => {
    const used = (cpuSeconds: number) => ({ ramBytes: 1, cpuSeconds })
    expect(cpuPct(used(1), used(1), 10)).toBe(0)
    expect(cpuPct(used(5), used(1), 10)).toBe(0)
    expect(cpuPct(used(0), used(99_999), 10)).toBe(100)
  })
})

describe('questions for a small model', () => {
  const form = {
    type: 'object',
    properties: {
      chance: { type: 'number', description: 'From 0 to 1.' },
      plan: { type: 'string', enum: ['a', 'b'] },
      note: { type: 'string' },
    },
  }
  it('explains each field, and puts an end to free text only', () => {
    expect(explainForm(form)).toContain('- chance: From 0 to 1.\n- plan One of: a, b.\n- note')
    expect(withShortTexts(form)).toMatchObject({
      properties: { ...form.properties, note: { type: 'string', maxLength: 220 } },
    })
  })
  it('always makes a question fit, with its beginning, its end and the notes', () => {
    const long = `start${'x'.repeat(5_000)}end`
    for (const tokens of [200, 500, 1_000]) {
      const short = compress('rules', long, tokens, 'runner is best')!
      expect(short.prompt.length + 'rules'.length).toBeLessThanOrEqual(tokens * 2.5)
      expect(short.prompt).toMatch(/^start.*runner is best.*end$/s)
      expect(long).toContain(short.left)
    }
    expect(compress('rules', 'short', 500)).toBeNull()
  })
  it('writes down what matters when it happens too often, and then begins again', async () => {
    const notes = new ContextNotes(join(folder, 'too-long'))
    const { engine, started } = engineWith({ notes })
    const long = 'data '.repeat(12_000)
    const ask = () => engine.ask('x', file('small'), 1, request(long))
    for (const turn of Array.from({ length: MOST_COMPRESSED }, (_, index) => index + 1)) {
      expect(notes.read('s')).toBeNull()
      await ask()
      if (turn < MOST_COMPRESSED) expect(engine.cost!.compressed).toBe(turn)
    }
    const next = await ask()
    expect((next.value as { said: string }).said).toContain('runner made 4% on 30 coins')
    expect(started).toHaveLength(2)
    expect(engine.cost).toMatchObject({ resets: 1, compressed: 1 })
    // Notes about one kind of question never reach another, and old ones are not used.
    expect(notes.read('another kind')).toBeNull()
    const later = Date.now() + 25 * 60 * 60_000
    expect(new ContextNotes(join(folder, 'too-long'), () => later).read('s')).toBeNull()
  })
})

describe('what the agent is called', () => {
  it.each([
    ['Qwen3.5-4B-Q4_K_M', 'Qwen3.5 4B'],
    ['Qwen3-4B-Instruct-2507-Q4_K_M', 'Qwen3 4B 2507'],
    ['qwen2_5-coder-7b-instruct-q5_k_m', 'Qwen2.5 coder 7B'],
    ['gemma-3-12b-it-IQ4_XS', 'Gemma 3 12B'],
    ['Qwen4-35B-A3B-UD-IQ4_XS', 'Qwen4 35B A3B'],
    ['Jan-code-4b-Q8_0', 'Jan code 4B'],
    [null, 'Local AI'],
  ])('%s is %s', (id, name) => {
    expect(modelName(id)).toBe(name)
  })
  it.each([
    ['claude-sonnet-5-6', 'Claude Sonnet 5.6', 'claude'],
    ['claude-haiku-5-5-20261001', 'Claude Haiku 5.5', 'claude'],
    ['grok-4.6', 'Grok 4.6', 'grok'],
    ['Qwen3.5-4B-Q4_K_M', 'Qwen3.5 4B', 'qwen'],
    ['Something-7B-Q4_K_M', 'Something 7B', 'other'],
  ])('%s reads as %s', (model, title, family) => {
    expect(modelTitle(model)).toBe(title)
    expect(familyOf(model)).toBe(family)
  })
  it('changes with the model that is chosen', () => {
    const usage = new UsageTracker(new Store(':memory:'))
    usage.setConfigured('local', true)
    const providers = { claude: false, grok: false, openai: false, gemini: false, local: true }
    const said = (localModel: string) =>
      usage.routing({ ...DEFAULT_SETTINGS, providers, localModel }).detail
    expect(said('Qwen3.5-4B-Q4_K_M')).toContain('Using Qwen3.5 4B alone')
    expect(said('gemma-3-12b-it-IQ4_XS')).toContain('Using Gemma 3 12B alone')
  })
})

describe('which model to recommend', () => {
  const model = (
    id: string,
    seats: number,
    verdict: 'testing' | 'useful' | 'refused' = 'useful',
  ) => ({
    ...{ id, bytes: GIB, canRun: true, seats, verdict, why: '', drive: 'C:', isOwn: true },
  })
  it('the most accurate, the quicker of two equals, and never a refused one', () => {
    const models = [
      model('quick', 3),
      model('slow', 1),
      model('wrong', 3),
      model('bad', 3, 'refused'),
    ]
    const scores = [
      score({ model: 'quick', error: 0.21, slowMs: 900 }),
      score({ model: 'slow', error: 0.2, slowMs: 2_000 }),
      score({ model: 'wrong', error: 0.3, slowMs: 100 }),
      score({ model: 'bad', error: 0.01, slowMs: 1 }),
    ]
    expect(bestLocal(models, scores)!.id).toBe('quick')
    expect(bestLocal(models, [])!.id).toBe('quick')
    expect(bestLocal([model('bad', 3, 'refused')], scores)).toBeNull()
  })
  it('is used by itself, and changes only on enough results or when it has to', () => {
    const models = [model('old', 3), model('new', 3)]
    const known = (graded: number) => [
      score({ model: 'old', error: 0.25 }),
      score({ model: 'new', error: 0.15, graded }),
    ]
    expect(autoChoice(models, [], null)).not.toBeNull()
    expect(autoChoice(models, known(LOCAL_GRADED - 1), 'old')).toBe('old')
    expect(autoChoice(models, known(LOCAL_GRADED), 'old')).toBe('new')
    expect(autoChoice(models, [], 'gone')).not.toBe('gone')
    expect(autoChoice([model('old', 3, 'refused'), model('new', 1)], [], 'old')).toBe('new')
    expect(autoChoice([], [], 'old')).toBeNull()
  })
})

describe('whether a model is good enough', () => {
  it.each([
    ['testing', 'nothing is known', undefined],
    ['testing', 'too few questions, however bad', score({ asked: 19, failed: 19 })],
    ['testing', 'too few graded answers', score({ graded: LOCAL_GRADED - 1, error: 0.9 })],
    ['refused', 'more than one in five answers fail', score({ failed: 5, graded: 0 })],
    ['refused', 'it is too slow for a trade', score({ slowMs: 11_001, graded: 0 })],
    ['refused', 'it guesses, and the cloud does better', score({ error: 0.27, rivalError: 0.22 })],
    ['useful', 'it guesses, but so does the cloud', score({ error: 0.26, rivalError: 0.26 })],
    ['useful', 'it is right more often than guessing', score({ error: 0.2, rivalError: 0.15 })],
  ])('%s when %s', (verdict, _why, known) => {
    expect(judgeLocal(known).verdict).toBe(verdict)
  })
  it('a refused one cannot be chosen, asked or compared any more', async () => {
    const scores = [score({ model: 'bad', error: 0.4 })]
    const engine = join(folder, 'llama-server.exe')
    writeFileSync(engine, '')
    const locals = new Locals({
      ...{ scores: () => scores, onChange: () => {}, card, hasRam: () => true },
      settings: () => ({
        ...{ localEngine: engine, localFolders: [], localModel: 'bad', localModelAuto: false },
        providers: { claude: true, grok: true, openai: false, gemini: false, local: true },
      }),
      files: () => Promise.resolve([file('bad'), file('new'), file('huge', 20 * GIB)]),
    })
    const ready = await locals.isReady()
    expect(ready).toMatchObject({ ok: false })
    expect(ready.error).toContain('not good enough')
    expect(() => locals.check('bad')).toThrow(/may not be used/)
    expect(() => locals.check('huge')).toThrow(/too large/)
    expect(() => locals.check('new')).not.toThrow()
    await expect(locals.ask({ ...request('hi'), model: 'bad' })).rejects.toThrow(/may not be used/)
    scores.length = 0
    expect(await locals.isReady()).toEqual({ ok: true, error: null })
    // The chosen one is asked last, so it stays loaded.
    expect(locals.rivals).toEqual(['new', 'bad'])
  })
})

it('gives the graphics card back at once when it is switched off', async () => {
  const { engine } = engineWith()
  const providers = { claude: true, grok: false, openai: false, gemini: false, local: true }
  const locals = new Locals({
    ...{ engine, scores: () => [], onChange: () => {}, card, hasRam: () => true },
    settings: () => ({
      localEngine: 'x',
      localFolders: [],
      localModel: 'small',
      localModelAuto: false,
      providers,
    }),
    files: () => Promise.resolve([file('small')]),
  })
  await locals.look()
  await locals.ask({ ...request('hi'), model: 'small' })
  await locals.look()
  expect(engine.loaded).toBe('small')
  providers.local = false
  await locals.look()
  expect(engine.loaded).toBeNull()
})

describe('who does what', () => {
  const value = {
    ...{ p_up_first: 0.1, p_move_already_spent: 0, p_manipulated: 0 },
    ...{ best_strategy: 'none', note: '' },
  }
  const setup = (
    on: Partial<Settings['providers']>,
    local: AskFn,
    seats = 1,
    failed: ExamJob[] = [],
  ) => {
    const usage = new UsageTracker(new Store(':memory:'))
    const providers = {
      claude: false,
      grok: false,
      openai: false,
      gemini: false,
      local: false,
      ...on,
    }
    for (const provider of ['claude', 'grok', 'local'] as const) usage.setConfigured(provider, true)
    usage.reportWindows('claude', [
      { label: 'weekly limit', usedPct: 10, resetsAt: Date.now() + 1_000_000 },
    ])
    const claude = vi.fn<AskFn>(async ({ model }) => ({ value, model, tokens: 1 }))
    const judges = new Judges(
      usage,
      { claude, local },
      {
        ...{ seats: () => seats, rivals: () => ['other', 'small'] },
        mayDo: (job) => !failed.includes(job),
      },
    )
    return {
      usage,
      judges,
      claude,
      settings: { ...DEFAULT_SETTINGS, providers, localModel: 'small' },
    }
  }
  const works = () => vi.fn<AskFn>(async ({ model }) => ({ value, model, tokens: 1, costUsd: 0 }))
  it('the local model does the simple work, and the cloud judges', async () => {
    const local = works()
    const { judges, claude, settings } = setup({ claude: true, local: true }, local)
    expect(await judges.steer('next?', settings)).toMatchObject({ provider: 'local' })
    expect(claude).not.toHaveBeenCalled()
    await (
      await judges.judge(candidate(), settings)
    ).late
    expect(claude).toHaveBeenCalledTimes(1)
    // It gives the second opinion that Grok would give.
    expect(local).toHaveBeenCalledTimes(2)
  })
  it('leaves a sale to the cloud while that is there, and decides alone without it', async () => {
    const both = setup({ claude: true, local: true }, works())
    expect(await both.judges.steer('sell?', both.settings, true)).toMatchObject({
      provider: 'claude',
    })
    const alone = setup({ local: true }, works())
    expect(await alone.judges.steer('sell?', alone.settings, true)).toMatchObject({
      provider: 'local',
    })
  })
  it('the cloud takes over when the local model fails', async () => {
    const { judges, settings } = setup({ claude: true, local: true }, () =>
      Promise.reject(new Error('no')),
    )
    expect(await judges.steer('next?', settings)).toMatchObject({ provider: 'claude' })
  })
  it('alone, the local model does everything, and never as more agents than it can be', async () => {
    const local = works()
    const { usage, judges, claude, settings } = setup({ local: true }, local)
    expect(usage.routing(settings)).toMatchObject({ active: ['local'], preferred: 'local' })
    const many = { ...settings, agentsPerProvider: 3 }
    const { answers } = await judges.judge(candidate(), many)
    expect(answers.map(({ provider, seat }) => `${provider} ${seat}`)).toEqual(['local Momentum'])
    await judges.steer('next?', settings)
    expect(claude).not.toHaveBeenCalled()
  })
  it('a local model buys only while the cloud is out of usage, not when it only fails', async () => {
    const { usage, judges, settings } = setup({ claude: true, local: true }, works())
    const deciders = async () => {
      const { answers, failures } = await judges.judge(candidate(), settings)
      const [own] = combine(answers, failures, 0).ok ? answers : []
      return own?.provider ?? null
    }
    expect(await deciders()).toBe('claude')
    const late = { tokens: 0, latencyMs: 1, job: 'judge' as const, error: 'late' }
    for (const latencyMs of [1, 2, 3]) usage.record('claude', { ...late, latencyMs })
    expect(usage.routing(settings).active).toEqual(['local'])
    expect(await deciders()).toBeNull()
    // Asleep, because its limit is used up: now the local one has to do it.
    usage.reportBlocked('claude', Date.now() + 60_000, 'usage limit reached', 'weekly limit')
    expect(await deciders()).toBe('local')
  })
  it('a local model leaves a job it failed in the exam to the cloud, or to nobody', async () => {
    const failed: ExamJob[] = ['screen', 'judge']
    const both = setup({ claude: true, local: true }, works(), 3, failed)
    expect(await both.judges.steer('next?', both.settings)).toMatchObject({ provider: 'claude' })
    const alone = setup({ local: true }, works(), 3, failed)
    expect(await alone.judges.steer('next?', alone.settings)).toBeNull()
    expect(await alone.judges.judge(candidate(), alone.settings)).toEqual({
      ...{ answers: [], failures: [] },
    })
    // The other jobs are still its own.
    expect(alone.judges.picker(alone.settings)).toBe('local')
  })
  it('compares local models with the cloud on the same question, one after another', async () => {
    const { judges, settings } = setup({ claude: true, local: true }, works())
    const answers = await judges.compare(candidate(), settings)
    expect(answers.map(({ provider, model }) => `${provider} ${model}`)).toEqual([
      ...['claude sonnet', 'claude haiku', 'claude opus', 'local other', 'local small'],
    ])
  })
})

const SHA = 'a'.repeat(40)
const content = Buffer.from('a small model '.repeat(50))
const sha256 = createHash('sha256').update(content).digest('hex')
const hubFile = (over: Partial<HubFile> = {}): HubFile => ({
  ...{ repo: 'maker/Model-GGUF', file: 'Model-Q4_K_M.gguf', url: 'https://x/file', sha256 },
  bytes: content.length,
  ...over,
})
describe('finding and downloading more', () => {
  it('shows each model once, made by Unsloth when it did, and known makers before others', async () => {
    const repo = (id: string, downloads: number) => ({
      ...{ id, downloads, sha: 'a'.repeat(40), gated: false, tags: [] },
      gguf: { context_length: 32_768 },
    })
    const listed = [
      ...[repo('someone/Qwen3.5-4B-GGUF', 90_000), repo('someone/Rare-3B-GGUF', 80_000)],
      ...[repo('bartowski/Known-3B-GGUF', 700), repo('unsloth/Qwen3.5-4B-GGUF', 500)],
    ]
    const read = (url: string) =>
      Promise.resolve(
        url.includes('/tree/')
          ? [{ path: 'model-Q4_K_M.gguf', size: 2 * GIB, lfs: { oid: 'b'.repeat(64) } }]
          : listed,
      )
    const found = await searchHub('qwen', 8 * GIB, read)
    expect(found.map((own) => own.repo)).toEqual([
      ...['unsloth/Qwen3.5-4B-GGUF', 'bartowski/Known-3B-GGUF', 'someone/Rare-3B-GGUF'],
    ])
  })
  const entry = (id: string, over: object = {}) => ({
    ...{ id, sha: SHA, downloads: 5_000, gated: false, tags: ['license:mit'] },
    ...{ gguf: { context_length: 32_768 }, ...over },
  })
  const listing = (name: string, gb: number, over: object = {}) => ({
    ...{ path: name, size: gb * GIB, lfs: { oid: sha256 }, ...over },
  })
  const read = (url: string) =>
    Promise.resolve(
      url.includes('/tree/')
        ? [
            listing('Model-Q2_K.gguf', 1),
            listing('Model-Q4_K_M.gguf', 4),
            listing('Model-Q6_K.gguf', 6),
            listing('Model-Q5_K_M.gguf', 7),
            listing('Model-IQ4_XS.gguf', 5, { lfs: undefined }),
            listing('mmproj-Q6_K.gguf', 1),
          ]
        : url.includes('/revision/')
          ? { sha: SHA }
          : [
              entry('maker/Good-GGUF'),
              entry('maker/Locked', { gated: 'manual' }),
              entry('maker/Uncensored-7B'),
              entry('maker/Rare', { downloads: 3 }),
              entry('maker/Short', { gguf: { context_length: 2_048 } }),
              entry('../../evil'),
            ],
    )
  it('offers the best version that fits, and nothing locked, unsafe or without a fingerprint', async () => {
    expect(await searchHub('model', 8 * GIB, read)).toEqual([
      {
        ...{ repo: 'maker/Good-GGUF', file: 'Model-Q6_K.gguf', bytes: 6 * GIB, downloads: 5_000 },
        ...{ page: 'https://huggingface.co/maker/Good-GGUF', license: 'mit' },
      },
    ])
    await expect(lookUpFile('../evil', 'Model-Q4_K_M.gguf', read)).rejects.toThrow()
    await expect(lookUpFile('maker/Good-GGUF', '../x.gguf', read)).rejects.toThrow()
    expect((await lookUpFile('maker/Good-GGUF', 'Model-Q4_K_M.gguf', read)).url).toContain(SHA)
  })
  const target = (name: string) => join(folder, name, 'Model-GGUF', 'Model-Q4_K_M.gguf')
  it('goes on where the connection broke, and keeps only an undamaged file', async () => {
    const asked: (string | null)[] = []
    const broken = vi.fn(async (_url: unknown, options?: RequestInit) => {
      const range = new Headers(options?.headers).get('range')
      asked.push(range)
      const from = Number(/\d+/.exec(range ?? '0')![0])
      const part = content.subarray(from, asked.length === 1 ? 300 : undefined)
      return new Response(part, { status: from ? 206 : 200 })
    })
    const downloads = new Downloads(broken, [0])
    await downloads.start(hubFile(), join(folder, 'good'))
    expect(downloads.status).toMatchObject({ state: 'done', receivedBytes: content.length })
    expect(asked).toEqual([null, 'bytes=300-'])
    expect(readFileSync(target('good'))).toEqual(content)
    // It never writes over a model that is there.
    await downloads.start(hubFile(), join(folder, 'good'))
    expect(downloads.status).toMatchObject({ state: 'failed' })
    expect(readFileSync(target('good'))).toEqual(content)
  })
  it.each([
    ['damaged', hubFile({ sha256: 'b'.repeat(64) }), 200],
    ['larger than announced', hubFile({ bytes: 10 }), 200],
    ['not there', hubFile(), 404],
  ])('removes a file that is %s', async (name, wanted, status) => {
    const downloads = new Downloads(async () => new Response(content, { status }), [0])
    await downloads.start(wanted, join(folder, name))
    expect(downloads.status!.state).toBe('failed')
    expect(existsSync(target(name))).toBe(false)
    expect(existsSync(`${target(name)}.part`)).toBe(false)
  })
})

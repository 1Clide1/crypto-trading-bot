import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { Judges } from '../server/agents/judges.ts'
import type { Ask, AskFn } from '../server/agents/judges.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { BusyCard, LocalEngine, fitsCard, launchArgs, seatsFor } from '../server/local/engine.ts'
import { Downloads, lookUpFile, searchHub } from '../server/local/hub.ts'
import type { HubFile } from '../server/local/hub.ts'
import { findLocalModels } from '../server/local/library.ts'
import type { LocalFile } from '../server/local/library.ts'
import { Locals } from '../server/local/locals.ts'
import { Store } from '../server/store.ts'
import { LOCAL_ASKED, LOCAL_GRADED, judgeLocal } from '../shared/localModels.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Settings, TrialScore } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'

const GIB = 1024 ** 3
const folder = mkdtempSync(join(tmpdir(), 'desk-local-'))
afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }))
const CARD = { totalBytes: 8 * GIB, freeBytes: 7.5 * GIB }
const card = () => Promise.resolve(CARD)
const file = (id: string, bytes = 2.6 * GIB): LocalFile => ({
  ...{ id, path: `${id}.gguf`, bytes, isGuessingAhead: false },
})
const score = (over: Partial<TrialScore>): TrialScore => ({
  ...{ model: 'small', asked: LOCAL_ASKED, failed: 0, usualMs: 900, slowMs: 1_500, costUsd: 0 },
  ...{ graded: LOCAL_GRADED, error: 0.2, rivalError: 0.21 },
  ...over,
})

describe('finding models', () => {
  it('takes whole models for text, and leaves out parts, helpers and pictures', async () => {
    const own = join(folder, 'library')
    mkdirSync(join(own, 'media'), { recursive: true })
    const guess = Buffer.concat([
      Buffer.from('GGUF qwen35.nextn_predict_layers'),
      Buffer.from([4, 0, 0, 0, 1, 0, 0, 0]),
    ])
    writeFileSync(join(own, 'Quick-Q4_K_M.gguf'), guess)
    writeFileSync(join(own, 'Plain-Q4_K_M.gguf'), 'GGUF')
    writeFileSync(join(own, 'Whole-00001-of-00002.gguf'), 'x'.repeat(100))
    writeFileSync(join(own, 'Whole-00002-of-00002.gguf'), 'x'.repeat(100))
    writeFileSync(join(own, 'Half-00001-of-00002.gguf'), 'x')
    writeFileSync(join(own, 'mmproj-F16.gguf'), 'x')
    writeFileSync(join(own, 'media', 'picture.gguf'), 'x')
    writeFileSync(join(own, 'Unfinished.gguf.part'), 'x')
    const found = await findLocalModels([own, join(folder, 'missing')])
    expect(found.map(({ id, bytes, isGuessingAhead }) => [id, bytes, isGuessingAhead])).toEqual([
      ['Plain-Q4_K_M', 4, false],
      ['Quick-Q4_K_M', guess.length, true],
      ['Whole', 200, false],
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
    const start = { file: { ...file('a'), isGuessingAhead: true }, card: CARD, port: 1, seats: 3 }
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
      JSON.stringify({ model, said, isStrict: Boolean(response_format.json_schema.schema) })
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
const engineWith = (free = 7.5 * GIB) => {
  const script = join(folder, 'fake.cjs')
  writeFileSync(script, FAKE)
  const started: string[] = []
  const engine = new LocalEngine({
    card: () => Promise.resolve({ ...CARD, freeBytes: free }),
    help: () => Promise.resolve(''),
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
    const { engine, started } = engineWith(0.6 * GIB)
    await expect(engine.ask('x', file('small'), 1, request('hi'))).rejects.toThrow(BusyCard)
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
      ...{ scores: () => scores, onChange: () => {}, card },
      settings: () => ({
        ...{ localEngine: engine, localFolders: [], localModel: 'bad' },
        providers: { claude: true, grok: true, local: true },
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
  const providers = { claude: true, grok: false, local: true }
  const locals = new Locals({
    ...{ engine, scores: () => [], onChange: () => {}, card },
    settings: () => ({ localEngine: 'x', localFolders: [], localModel: 'small', providers }),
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
  const setup = (on: Partial<Settings['providers']>, local: AskFn, seats = 1) => {
    const usage = new UsageTracker(new Store(':memory:'))
    const providers = { claude: false, grok: false, local: false, ...on }
    for (const provider of ['claude', 'grok', 'local'] as const) usage.setConfigured(provider, true)
    usage.reportWindows('claude', [
      { label: 'weekly limit', usedPct: 10, resetsAt: Date.now() + 1_000_000 },
    ])
    const claude = vi.fn<AskFn>(async ({ model }) => ({ value, model, tokens: 1 }))
    const judges = new Judges(
      usage,
      { claude, local },
      { seats: () => seats, rivals: () => ['other', 'small'] },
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
  it('compares local models with the cloud on the same question, one after another', async () => {
    const { judges, settings } = setup({ claude: true, local: true }, works())
    const answers = await judges.compare(candidate(), settings)
    expect(answers.map(({ provider, model }) => `${provider} ${model}`)).toEqual([
      ...['claude sonnet', 'claude haiku', 'local other', 'local small'],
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

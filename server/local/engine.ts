import { execFile, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { cpus } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Ask, Reply } from '../agents/judges.ts'
import { asRecord, num, str } from '../engine/http.ts'
import type { LocalFile } from './library.ts'

const GIB = 1024 ** 3
/** Next to the model itself: the conversation, and what the engine and Windows take. */
export const ROOM_BYTES = 1.5 * GIB
/** The longest question of the desk has about 4,000 tokens. */
const CONTEXT_TOKENS = 8_192
const MOST_THREADS = 6
const START_MS = 120_000
/** After this long without a question, the graphics card is given back to other programs. */
const IDLE_MS = 15 * 60_000

export interface Card {
  totalBytes: number
  freeBytes: number
}
/** null: there is no graphics card this app can ask. */
export function readCard(): Promise<Card | null> {
  return new Promise((resolve) =>
    execFile(
      'nvidia-smi',
      ['--query-gpu=memory.total,memory.free', '--format=csv,noheader,nounits'],
      { windowsHide: true, timeout: 5_000 },
      (error, out) => {
        const [total, free] = out.split('\n')[0]?.split(',').map(Number) ?? []
        resolve(
          error || !total || free === undefined || !Number.isFinite(free)
            ? null
            : { totalBytes: total * 1024 ** 2, freeBytes: free * 1024 ** 2 },
        )
      },
    ),
  )
}
/** Only models that fit on the card as a whole are quick enough for the desk. */
export const fitsCard = (bytes: number, card: Card | null): boolean =>
  card !== null && bytes + ROOM_BYTES <= card.totalBytes

/** What one more agent at the same time takes, and what stays free for Windows. */
const SEAT_BYTES = 0.4 * GIB
const KEPT_FREE = 0.15
const MOST_SEATS = 3
/**
 * Small models leave room on the card for several conversations. A model that only just fits gets
 * one: with more, a part of it would move to the processor and everything would be slow.
 */
export const seatsFor = (bytes: number, { totalBytes }: Card): number =>
  Math.min(
    MOST_SEATS,
    Math.max(1, Math.floor((totalBytes * (1 - KEPT_FREE) - bytes - 2 * GIB) / SEAT_BYTES)),
  )

/** A model that only just fits the card. Large packages would push a part of it off. */
const isTight = (bytes: number, { totalBytes }: Card) => bytes > totalBytes * 0.6
interface Launch {
  file: LocalFile
  card: Card
  port: number
  seats: number
}
/**
 * How a model that fits on the card runs quickest. The numbers were measured in the user's own Local
 * AI Agent on a card of 8 GB. An older engine does not know every option, and gets only what it knows.
 */
export function launchArgs(
  { file, card, port, seats }: Launch,
  knows: (option: string) => boolean,
) {
  const tight = isTight(file.bytes, card)
  const options: string[][] = [
    ['--batch-size', '2048'],
    ['--ubatch-size', tight ? '512' : '2048'],
    // Puts the whole model on the card. A larger reserve moved a few layers off, and it wrote 27
    // instead of 70 words a second.
    ['--fit', 'on'],
    ['--fit-target', tight ? '512' : '768'],
    // Agents that work at once share the memory for what they read.
    ...(seats > 1 ? [['--kv-unified']] : []),
    // Every question begins with the same instructions, which are then not read again.
    ['--cache-ram', '512'],
    ['--checkpoint-min-step', '1024'],
    // A part inside the model guesses the next words, and the model checks them in one go.
    ...(file.isGuessingAhead
      ? [
          ['--spec-type', 'draft-mtp'],
          ['--spec-draft-n-max', '3'],
          ['--cache-type-k-draft', 'q8_0'],
          ['--cache-type-v-draft', 'q8_0'],
        ]
      : []),
    ['--no-ui'],
  ]
  return [
    ...['--model', file.path, '--host', '127.0.0.1', '--port', String(port)],
    ...['--ctx-size', String(CONTEXT_TOKENS * seats), '--parallel', String(seats)],
    // The conversation takes half the room that way.
    ...['--cache-type-k', 'q8_0', '--cache-type-v', 'q8_0'],
    // More only makes it slower: writing waits for the memory, not for the processor.
    ...['--threads', String(Math.min(MOST_THREADS, Math.ceil(cpus().length / 2))), '--jinja'],
    ...options.filter(([option]) => knows(option ?? '')).flat(),
  ]
}

const helps = new Map<string, Promise<string>>()
/** What an engine says it can do. Asked once for each. */
function helpOf(engine: string): Promise<string> {
  const known = helps.get(engine)
  if (known) return known
  const asked = new Promise<string>((resolve) =>
    execFile(
      engine,
      ['--help'],
      { windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 ** 2 },
      (_error, out, problems) => resolve(out + problems),
    ),
  )
  helps.set(engine, asked)
  return asked
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => resolve(port))
    })
  })

const launch = (engine: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess =>
  spawn(engine, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })

interface Running {
  model: string
  child: ChildProcess
  url: string
  key: string
}
interface EngineDeps {
  card?: () => Promise<Card | null>
  help?: (engine: string) => Promise<string>
  launch?: (engine: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcess
  now?: () => number
}

/**
 * Runs one model on this computer, for this app only. It starts a program of its own and never
 * touches one that another app started: when that one holds the graphics card, the desk waits.
 */
export class LocalEngine {
  loaded: string | null = null
  loading: string | null = null
  #deps: EngineDeps
  #running: Running | null = null
  /** Loading happens one at a time, because two models would not fit. */
  #queue: Promise<unknown> = Promise.resolve()
  /** Questions the loaded model still answers. It is not replaced before they are done. */
  #open = new Set<Promise<unknown>>()
  #usedAt = 0
  constructor(deps: EngineDeps = {}) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  async ask(engine: string, file: LocalFile, seats: number, request: Ask): Promise<Reply> {
    const answering = this.#queue.then(async () => {
      const running = await this.#start(engine, file, seats)
      const answer = this.#answer(running, file, request)
      const done = answer.catch(() => {})
      this.#open.add(done)
      void done.then(() => this.#open.delete(done))
      // Not the answer itself, or the next question would wait for it.
      return { answer }
    })
    this.#queue = answering.catch(() => {})
    return (await answering).answer
  }

  async #answer({ url, key }: Running, file: LocalFile, request: Ask): Promise<Reply> {
    this.#usedAt = this.#now()
    const response = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(request.timeoutMs),
      body: JSON.stringify({
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.prompt },
        ],
        // The engine can then only write what fits the question.
        response_format: { type: 'json_schema', json_schema: { schema: request.schema } },
        // Thinking first would take longer than the coin waits.
        chat_template_kwargs: { enable_thinking: false },
        ...{ temperature: 0, max_tokens: 400 },
      }),
    }).catch((error: unknown) => {
      const isLate = error instanceof Error && error.name === 'TimeoutError'
      throw isLate ? new Error(`no answer within ${request.timeoutMs / 1000}s`) : error
    })
    if (!response.ok) throw new Error(`the local model answered with HTTP ${response.status}`)
    return readReply(await response.json(), file.id)
  }

  async #start(engine: string, file: LocalFile, seats: number): Promise<Running> {
    const { id, bytes } = file
    if (this.#running?.model === id && this.#running.child.exitCode === null) return this.#running
    await Promise.all(this.#open)
    await this.stop()
    const card = await (this.#deps.card ?? readCard)()
    if (!card) throw new Error('No graphics card was found for local models.')
    if (bytes + ROOM_BYTES > card.freeBytes)
      throw new BusyCard(
        `The graphics card has ${(card.freeBytes / GIB).toFixed(1)} GB free and ${id} needs ${((bytes + ROOM_BYTES) / GIB).toFixed(1)} GB. Another program uses it.`,
      )
    this.loading = id
    try {
      const port = await freePort()
      const key = randomBytes(24).toString('hex')
      // In the environment, where a list of programs does not show it.
      const help = await (this.#deps.help ?? helpOf)(engine)
      const knows = (option: string) => new RegExp(`${option}(?![\\w-])`).test(help)
      const args = launchArgs({ file, card, port, seats }, knows)
      const child = (this.#deps.launch ?? launch)(engine, args, {
        ...process.env,
        LLAMA_API_KEY: key,
      })
      const last = { words: '' }
      child.stderr?.setEncoding('utf8').on('data', (part: string) => {
        last.words = (last.words + part).slice(-400)
      })
      const failed = { why: null as string | null }
      child.on('error', (error) => (failed.why = error.message))
      child.on('close', (code) => {
        failed.why ??= `it stopped (${code}): ${last.words.trim().split('\n').at(-1) ?? ''}`
        if (this.#running?.child === child) this.#forget()
      })
      const running = { model: id, child, url: `http://127.0.0.1:${port}`, key }
      const until = Date.now() + START_MS
      const wait = async (): Promise<void> => {
        if (failed.why !== null) throw new Error(`${id} did not start: ${failed.why}`)
        if (Date.now() > until) {
          child.kill()
          throw new Error(`${id} was not ready within two minutes.`)
        }
        const isReady = await fetch(`${running.url}/health`, { signal: AbortSignal.timeout(2_000) })
          .then(({ ok }) => ok)
          .catch(() => false)
        if (isReady) return
        await sleep(300)
        return wait()
      }
      await wait()
      this.#running = running
      this.loaded = id
      return running
    } finally {
      this.loading = null
    }
  }
  #forget() {
    this.#running = null
    this.loaded = null
  }

  /** Ends the program this class started, and no other. */
  async stop(): Promise<void> {
    const running = this.#running
    this.#forget()
    if (!running || running.child.exitCode !== null) return
    const closed = new Promise((resolve) => running.child.once('close', resolve))
    running.child.kill()
    await Promise.race([closed, sleep(5_000)])
  }
  /** Gives the graphics card back when nobody asked anything for a while. */
  async rest(): Promise<void> {
    if (this.#running && !this.#open.size && this.#now() - this.#usedAt >= IDLE_MS)
      await this.stop()
  }
}

/** The card is in use, which says nothing about the model. */
export class BusyCard extends Error {}

export function readReply(answer: unknown, model: string): Reply {
  const record = asRecord(answer)
  const [choice] = Array.isArray(record?.['choices']) ? record['choices'] : []
  const text = str(asRecord(asRecord(choice)?.['message'])?.['content'])
  if (text === null) throw new Error('the local model gave no answer')
  const usage = asRecord(record?.['usage'])
  const [tokensIn, tokensOut] = [num(usage?.['prompt_tokens']), num(usage?.['completion_tokens'])]
  const value = parse(text)
  return {
    ...{ value, model, tokens: (tokensIn ?? 0) + (tokensOut ?? 0) },
    ...(tokensIn === null ? {} : { tokensIn }),
    ...(tokensOut === null ? {} : { tokensOut }),
    // It runs on this computer, so an answer costs nothing but power.
    costUsd: 0,
  }
}
function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error('the local model did not finish its answer')
  }
}

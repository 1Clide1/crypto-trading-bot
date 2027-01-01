import { execFile, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { constants, cpus, freemem, setPriority, totalmem } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Ask, Reply } from '../agents/judges.ts'
import { asRecord, num, str } from '../engine/http.ts'
import type { LocalCost } from '../../shared/localModels.ts'
import { BusyComputer, cpuPct, hasRamFor, keptRamBytes, readProcess } from './cost.ts'
import type { ProcessCost } from './cost.ts'
import type { LocalFile } from './library.ts'
import { ContextNotes, NOTES_PROMPT, NOTES_SCHEMA } from './notes.ts'
import { compress, explainForm, withShortTexts } from './question.ts'

const GIB = 1024 ** 3
/** Next to the model itself: the conversation, and what the engine and Windows take. */
export const ROOM_BYTES = 1.5 * GIB
/**
 * For each agent, and for every question again. The longest so far had 2,130 tokens; choosing and
 * comparing strategies needs more. Measured: twice the 8K of before is as quick, for 0.2 to 0.5 GB.
 */
const CONTEXT_TOKENS = 16_384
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
/** On the card as a whole, a model is quickest. */
export const fitsCard = (bytes: number, card: Card | null): boolean =>
  card !== null && bytes + ROOM_BYTES <= card.totalBytes

/** Room on the card for the experts that are used most, and for the conversation. */
export const SHARED_CARD_BYTES = 5 * GIB
/** Windows and other programs need the rest. */
const MOST_OF_RAM = 0.85
/**
 * A model of many experts that is too large for the card. The ones that are used most stay on the
 * card, and the others in the RAM that nothing else needs. Other large models would crawl that way.
 */
export const canShare = (
  { bytes, isMixture }: Pick<LocalFile, 'bytes' | 'isMixture'>,
  card: Card | null,
  ramBytes = totalmem(),
): boolean =>
  isMixture &&
  card !== null &&
  !fitsCard(bytes, card) &&
  card.totalBytes >= SHARED_CARD_BYTES + ROOM_BYTES &&
  bytes <= card.totalBytes + ramBytes * MOST_OF_RAM
/**
 * Qwen 4 was measured: with four of its 41 layers on the card and the rest locked in the RAM it took
 * 18.1 GB and compared 10 coins in 2.6 seconds, against 3.7 out of the file cache. With everything
 * locked, only 1.2 GB were left for the rest of the computer. It also keeps its conversation in half
 * the space, without losing a detail of 61,000 words.
 */
const MEASURED = { model: /Qwen4-35B-A3B/i, layersInRam: 37, ramBytes: 18.1 * GIB }
/** So much RAM always stays free for the user, whatever a model could do with it. */
const USERS_RAM_BYTES = 3 * GIB
const canLock = (id: string, freeRamBytes: number) =>
  MEASURED.model.test(id) && freeRamBytes - MEASURED.ramBytes >= USERS_RAM_BYTES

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
/** A part inside the model guesses the next words, and the model checks them in one go. */
const guessing = ({ isGuessingAhead }: LocalFile): string[][] =>
  isGuessingAhead
    ? [
        ['--spec-type', 'draft-mtp'],
        ['--spec-draft-n-max', '3'],
        ['--cache-type-k-draft', 'q8_0'],
        ['--cache-type-v-draft', 'q8_0'],
      ]
    : []
interface Launch {
  file: LocalFile
  card: Card
  port: number
  seats: number
  freeRamBytes: number
}
/**
 * Some models think aloud although the question says not to, and use up their whole answer on it.
 * Gemma 4 lost 7 of 20 answers that way and Nemotron all 20.
 */
const WITHOUT_THINKING: string[][] = [['--reasoning-budget', '0']]

/**
 * How a model that fits on the card runs quickest. The numbers were measured in the user's own Local
 * AI Agent on a card of 8 GB. An older engine does not know every option, and gets only what it knows.
 */
export function launchArgs(
  { file, card, port, seats, freeRamBytes }: Launch,
  knows: (option: string) => boolean,
) {
  if (canShare(file, card)) return sharedArgs({ file, card, port, seats, freeRamBytes }, knows)
  const tight = isTight(file.bytes, card)
  const options: string[][] = [
    ['--batch-size', '2048'],
    // Measured on this desk's questions: 0.3 GB less on the card, and three agents together need 3.6
    // instead of 5.0 seconds.
    ['--ubatch-size', '512'],
    // Straight onto the card, without a copy in RAM: 1.5 GB instead of 3.8 for the rest of it.
    ['--load-mode', 'none'],
    // Puts the whole model on the card. A larger reserve moved a few layers off, and it wrote 27
    // instead of 70 words a second.
    ['--fit', 'on'],
    ['--fit-target', tight ? '512' : '768'],
    // Agents that work at once share the memory for what they read.
    ...(seats > 1 ? [['--kv-unified']] : []),
    // Every question begins with the same instructions, which are then not read again.
    ['--cache-ram', '512'],
    ['--checkpoint-min-step', '1024'],
    ...guessing(file),
    ...WITHOUT_THINKING,
    ['--no-ui'],
  ]
  return [
    ...['--model', file.path, '--host', '127.0.0.1', '--port', String(port)],
    ...['--ctx-size', String(CONTEXT_TOKENS * (tight ? 1 : seats)), '--parallel', String(seats)],
    // The conversation takes half the room that way.
    ...['--cache-type-k', 'q8_0', '--cache-type-v', 'q8_0'],
    // More only makes it slower: writing waits for the memory, not for the processor.
    ...['--threads', String(Math.min(MOST_THREADS, Math.ceil(cpus().length / 2))), '--jinja'],
    ...options.filter(([option]) => knows(option ?? '')).flat(),
  ]
}

/**
 * How a model of many experts runs when it is larger than the card. Also measured in the user's own
 * Local AI Agent: keeping the experts that are used most on the card made it write 46% faster.
 */
function sharedArgs(
  { file, port, seats, freeRamBytes }: Launch,
  knows: (option: string) => boolean,
) {
  const stored = MEASURED.model.test(file.id) ? 'q4_0' : 'q8_0'
  const isLocked = canLock(file.id, freeRamBytes)
  const options: string[][] = [
    ['--fit', 'on'],
    // The engine keeps about 300 MB more free than it is told.
    ['--fit-target', isLocked ? '1000' : '768'],
    ...(isLocked ? [['--n-cpu-moe', String(MEASURED.layersInRam)]] : []),
    ['--moe-cache-fit'],
    // The processor works out a part of what is missing on the card, instead of waiting for all of it.
    ['--moe-cache-cpu-share', '0.6'],
    // Locked in RAM when enough of it is free. Otherwise it stays in the file cache of the system,
    // which gives way as soon as another program needs the room.
    ['--load-mode', isLocked ? 'dio' : 'auto'],
    ['--lazy-mode', 'on'],
    ...(seats > 1 ? [['--kv-unified']] : []),
    ['--cache-ram', '256'],
    ['--ctx-checkpoints', '3'],
    ['--checkpoint-min-step', '1024'],
    ...guessing(file),
    ...WITHOUT_THINKING,
    ['--no-ui'],
  ]
  return [
    ...['--model', file.path, '--host', '127.0.0.1', '--port', String(port)],
    ...['--ctx-size', String(CONTEXT_TOKENS), '--parallel', String(seats)],
    ...['--cache-type-k', stored, '--cache-type-v', stored],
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

/** When less than this part of the reserve is left, the model makes room. */
const LEAST_RESERVE = 0.5
function giveWay(id: number) {
  try {
    setPriority(id, constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
    // It may have ended already, which is noticed elsewhere.
  }
}
const launch = (engine: string, args: string[], env: NodeJS.ProcessEnv): ChildProcess =>
  spawn(engine, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })

interface Running {
  model: string
  child: ChildProcess
  url: string
  key: string
  cardTotalBytes: number
  /** How much less of the card was free once it was loaded. */
  cardBytes: number | null
}
interface EngineDeps {
  card?: () => Promise<Card | null>
  help?: (engine: string) => Promise<string>
  launch?: (engine: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcess
  /** Whether there is enough RAM next to everything else that runs. */
  hasRam?: () => boolean
  /** Bytes of RAM that are free now. */
  freeRam?: () => number
  /** What the model keeps in mind between questions that did not fit. */
  notes?: ContextNotes
  process?: (id: number) => Promise<ProcessCost | null>
  now?: () => number
}
/** The longest answer, which also has to fit. */
const ANSWER_TOKENS = 400
const NOTES_MS = 20_000

const UNREAD = {
  ...{ questions: 0, compressed: 0 },
  lastTokens: null as number | null,
  mostTokens: null as number | null,
  knownPct: null as number | null,
  tokensPerSecond: null as number | null,
}

/**
 * Runs one model on this computer, for this app only. It starts a program of its own and never
 * touches one that another app started: when that one holds the graphics card, the desk waits.
 */
export class LocalEngine {
  loaded: string | null = null
  loading: string | null = null
  #deps: EngineDeps
  #notes: ContextNotes
  #running: Running | null = null
  /** Loading happens one at a time, because two models would not fit. */
  #queue: Promise<unknown> = Promise.resolve()
  /** Questions the loaded model still answers. It is not replaced before they are done. */
  #open = new Set<Promise<unknown>>()
  #usedAt = 0
  #read = { ...UNREAD }
  /** Since the app started, because each one also starts the program again. */
  #resets = 0
  #looked: { at: number; cost: ProcessCost; cpuPct: number | null } | null = null
  constructor(deps: EngineDeps = {}) {
    this.#deps = deps
    this.#notes = deps.notes ?? new ContextNotes(path.resolve('data/local-notes'))
  }
  #now = () => (this.#deps.now ?? Date.now)()
  #hasRamLeft = () => (this.#deps.freeRam ?? freemem)() >= keptRamBytes() * LEAST_RESERVE

  async ask(engine: string, file: LocalFile, seats: number, request: Ask): Promise<Reply> {
    const answering = this.#queue.then(async () => {
      const since = this.#now()
      const running = await this.#start(engine, file, seats)
      const loadMs = this.#now() - since
      const answer = this.#answer(running, file, request).then((reply) => ({ ...reply, loadMs }))
      const done = answer.catch(() => {})
      this.#open.add(done)
      void done.then(() => this.#open.delete(done))
      // Not the answer itself, or the next question would wait for it.
      return { answer }
    })
    this.#queue = answering.catch(() => {})
    return (await answering).answer
  }

  async #answer(running: Running, file: LocalFile, request: Ask): Promise<Reply> {
    this.#usedAt = this.#now()
    const { system: kind, schema, timeoutMs } = request
    const system = kind + explainForm(schema)
    const room = CONTEXT_TOKENS - ANSWER_TOKENS
    const short = compress(system, request.prompt, room, this.#notes.read(kind))
    this.#read.questions++
    if (short !== null) {
      this.#read.compressed++
      if (this.#notes.isFull(kind)) this.#beginAgain(running, kind, short.left)
    }
    const prompt = short?.prompt ?? request.prompt
    const answer = await this.#complete(running, { system, prompt, schema, timeoutMs })
    this.#note(answer)
    return readReply(answer, file.id)
  }
  async #complete(
    { url, key }: Running,
    { system, prompt, schema, timeoutMs }: Omit<Ask, 'model'>,
  ): Promise<unknown> {
    const response = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt },
        ],
        // The engine can then only write what fits the question.
        response_format: { type: 'json_schema', json_schema: { schema: withShortTexts(schema) } },
        // Thinking first would take longer than the coin waits.
        chat_template_kwargs: { enable_thinking: false },
        ...{ temperature: 0, max_tokens: ANSWER_TOKENS },
      }),
    }).catch((error: unknown) => {
      const isLate = error instanceof Error && error.name === 'TimeoutError'
      throw isLate ? new Error(`no answer within ${timeoutMs / 1000}s`) : error
    })
    if (!response.ok) throw new Error(`the local model answered with HTTP ${response.status}`)
    return response.json()
  }
  /**
   * Questions of this kind keep being too long. The model writes down what matters in the part that
   * never fits, and starts again with an empty context. The next question waits for that.
   */
  #beginAgain(running: Running, kind: string, left: string) {
    this.#queue = this.#queue.then(async () => {
      const text = compress(NOTES_PROMPT, left, CONTEXT_TOKENS - ANSWER_TOKENS)?.prompt ?? left
      const question = { system: NOTES_PROMPT, schema: NOTES_SCHEMA, prompt: text }
      try {
        const answer = await this.#complete(running, { ...question, timeoutMs: NOTES_MS })
        const notes = str(asRecord(readReply(answer, running.model).value)?.['notes'])
        if (notes === null) return
        this.#notes.write(kind, notes)
        await Promise.all(this.#open)
        if (this.#running === running) await this.stop()
        this.#resets++
      } catch {
        // Without notes, the middle is left out as before.
      }
    })
  }
  /** What the engine says about its own work. */
  #note(answer: unknown) {
    const record = asRecord(answer)
    const tokens = num(asRecord(record?.['usage'])?.['prompt_tokens'])
    const timings = asRecord(record?.['timings'])
    const known = num(timings?.['cache_n'])
    this.#read.lastTokens = tokens
    this.#read.mostTokens = Math.max(this.#read.mostTokens ?? 0, tokens ?? 0) || null
    this.#read.knownPct = tokens && known !== null ? (known / tokens) * 100 : null
    this.#read.tokensPerSecond = num(timings?.['predicted_per_second'])
  }

  /** What the loaded model takes. Nothing is loaded: null. */
  get cost(): LocalCost | null {
    if (!this.#running) return null
    return {
      ...{ contextTokens: CONTEXT_TOKENS, ...this.#read, resets: this.#resets },
      ...{ cardBytes: this.#running.cardBytes, cardTotalBytes: this.#running.cardTotalBytes },
      ...{ ramBytes: this.#looked?.cost.ramBytes ?? null, cpuPct: this.#looked?.cpuPct ?? null },
      ...{ ramFreeBytes: freemem(), ramTotalBytes: totalmem() },
    }
  }
  /** Reads what it takes now. When everything else needs the RAM, the model makes room. */
  async measure(): Promise<void> {
    const id = this.#running?.child.pid
    if (id === undefined) return
    const cost = await (this.#deps.process ?? readProcess)(id)
    const before = this.#looked
    const at = this.#now()
    if (cost)
      this.#looked = {
        ...{ at, cost },
        cpuPct:
          before && at > before.at ? cpuPct(before.cost, cost, (at - before.at) / 1000) : null,
      }
    if (!this.#open.size && !this.#hasRamLeft()) await this.stop()
  }

  /** Loads a model ahead of time, so the next question does not wait for it. */
  async prepare(engine: string, file: LocalFile, seats: number): Promise<void> {
    const loading = this.#queue.then(() => this.#start(engine, file, seats))
    this.#queue = loading.catch(() => {})
    await this.#queue
  }
  async #start(engine: string, file: LocalFile, seats: number): Promise<Running> {
    const { id, bytes } = file
    if (this.#running?.model === id && this.#running.child.exitCode === null) return this.#running
    await Promise.all(this.#open)
    await this.stop()
    const card = await (this.#deps.card ?? readCard)()
    if (!card) throw new Error('No graphics card was found for local models.')
    const needs = canShare(file, card) ? SHARED_CARD_BYTES : bytes
    if (needs + ROOM_BYTES > card.freeBytes)
      throw new BusyComputer(
        `The graphics card has ${(card.freeBytes / GIB).toFixed(1)} GB free and ${id} needs ${((needs + ROOM_BYTES) / GIB).toFixed(1)} GB. Another program uses it.`,
      )
    if (!(this.#deps.hasRam ?? hasRamFor)())
      throw new BusyComputer(
        'Too little RAM is free. The model waits, so that nothing else gets slow.',
      )
    this.loading = id
    try {
      const port = await freePort()
      const key = randomBytes(24).toString('hex')
      // In the environment, where a list of programs does not show it.
      const help = await (this.#deps.help ?? helpOf)(engine)
      const knows = (option: string) => new RegExp(`${option}(?![\\w-])`).test(help)
      const freeRamBytes = (this.#deps.freeRam ?? freemem)()
      const args = launchArgs({ file, card, port, seats, freeRamBytes }, knows)
      const child = (this.#deps.launch ?? launch)(engine, args, {
        ...process.env,
        LLAMA_API_KEY: key,
      })
      // Everything else on this computer goes first.
      if (child.pid !== undefined) giveWay(child.pid)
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
      const running: Running = {
        ...{ model: id, child, url: `http://127.0.0.1:${port}`, key },
        ...{ cardTotalBytes: card.totalBytes, cardBytes: null },
      }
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
      const after = await (this.#deps.card ?? readCard)()
      running.cardBytes = after ? Math.max(0, card.freeBytes - after.freeBytes) : null
      this.#running = running
      this.#read = { ...UNREAD }
      this.#looked = null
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

/** The model did answer, but with nothing that can be read. An engine in trouble is no such thing. */
export class UnusableAnswer extends Error {}

export function readReply(answer: unknown, model: string): Reply {
  const record = asRecord(answer)
  const [choice] = Array.isArray(record?.['choices']) ? record['choices'] : []
  const text = str(asRecord(asRecord(choice)?.['message'])?.['content'])
  if (text === null) throw new UnusableAnswer('the local model gave no answer')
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
    throw new UnusableAnswer('the local model did not finish its answer')
  }
}

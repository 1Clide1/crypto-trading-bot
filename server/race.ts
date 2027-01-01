import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { USUAL_QUESTION } from '../shared/tradeQuestion.ts'
import type { Candidate, ProviderId, Settings, Window } from '../shared/types.ts'
import { askClaude, closeClaude } from './agents/claude.ts'
import { COMPARE_PROMPT, COMPARE_SCHEMA, pickBest } from './agents/comparing.ts'
import type { Ask, Reply } from './agents/judges.ts'
import { UsageTracker } from './agents/usage.ts'
import { databaseConfig, openDatabase } from './db/connect.ts'
import { SCHEMAS, WRITERS } from './db/records.ts'
import type { UsageCall } from './db/records.ts'
import { APP_DATABASE } from './db/setup.ts'
import { randomFrom } from './engine/lab.ts'
import { JOBS } from '../shared/exams.ts'
import type { ExamResult } from '../shared/exams.ts'
import { saveExam } from './db/exams.ts'
import { describeExam, saysNothing, sitExam } from './exam.ts'
import { LocalEngine, canShare, fitsCard, readCard } from './local/engine.ts'
import { findLocalModels } from './local/library.ts'
import { OWN_FOLDER } from './local/locals.ts'
import { Store } from './store.ts'

/** One size of question, asked several times. */
export interface RaceResult {
  model: string
  coins: number
  /** Questions at the same time. */
  together: number
  /** The most coins in one question. More are compared in rounds. */
  group: number
  asked: number
  /** How often it found the one good coin. */
  right: number
  failed: number
  /** Half of the answers came within this time. */
  usualMs: number | null
  /** From the first question to the last answer. */
  allMs: number
  tokensIn: number | null
  tokensOut: number | null
  costUsd: number | null
  error: string | null
}
interface Size {
  coins: number
  together: number
  group: number
  questions: number
}

const windowOf = (
  priceChangePct: number,
  buyVolumeUsd: number,
  sellVolumeUsd: number,
  traders: number,
): Window => ({
  ...{ priceChangePct, buyVolumeUsd, sellVolumeUsd, traders },
  ...{ buys: traders, sells: Math.round(traders / 2), holderChangePct: null },
})
const FLAWS = ['linked', 'sellers', 'faded', 'few', 'top'] as const
/**
 * Made-up coins: one that is good in every way, and others that look alike but have one clear flaw
 * each. Which one is right is therefore known, and does not depend on luck in the market.
 */
export function raceCoins(count: number, seed: number): { coins: Candidate[]; best: number } {
  const random = randomFrom(seed)
  const between = (low: number, high: number) => low + random() * (high - low)
  const best = Math.floor(random() * count)
  const coins = Array.from({ length: count }, (_, index): Candidate => {
    const flaw = index === best ? null : FLAWS[Math.floor(random() * FLAWS.length)]!
    const has = (wanted: (typeof FLAWS)[number]) => flaw === wanted
    const traders = Math.round(has('few') ? between(4, 12) : between(250, 420))
    const bought = has('few') ? between(300, 900) : between(30_000, 60_000)
    const sold = bought * (has('sellers') ? between(1.8, 3) : between(0.35, 0.5))
    const [m5, h1, h6, h24] = has('faded')
      ? [between(-3, -1), between(-14, -7), between(40, 80), between(120, 300)]
      : [between(0.8, 2), between(4, 8), between(5, 12), between(8, 20)]
    return {
      ...{ mint: `M${index}`, symbol: `T${index}`, name: `T${index}`, icon: null },
      ...{ pairAddress: null, priceUsd: 1, mcapUsd: between(3e6, 2e7) },
      ...{ liquidityUsd: between(3e5, 9e5), holderCount: Math.round(between(8_000, 30_000)) },
      ...{ ageMinutes: between(20_000, 90_000), organicScore: between(70, 95), devPct: 0 },
      m5: windowOf(m5, bought, sold, traders),
      h1: windowOf(h1, bought * 9, sold * 9, traders * 7),
      h6: windowOf(h6, bought * 40, sold * 40, traders * 20),
      h24: windowOf(h24, bought * 120, sold * 120, traders * 50),
      topHoldersPct: has('top') ? between(62, 85) : between(12, 20),
      bundledPct: has('linked') ? between(32, 60) : between(0.5, 4),
      ...{ mintDisabled: true, freezeDisabled: true, launchpad: null, launchpadId: null },
      ...{ lpLockedPct: 100, rugRisks: [], fetchedAt: 0 },
    } as unknown as Candidate
  })
  return { coins, best }
}

const middleOf = (values: number[]) =>
  values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)] ?? null
/** Unknown as soon as one of them is. */
function averageOf(values: (number | undefined)[]): number | null {
  const known = values.filter((value) => value !== undefined)
  return known.length && known.length === values.length
    ? known.reduce((total, value) => total + value, 0) / known.length
    : null
}

/** Asks questions of one size, some at a time, and counts how many answers are right. */
export async function race(
  ask: (request: Ask) => Promise<Reply>,
  model: string,
  { coins: count, together, group, questions }: Size,
): Promise<RaceResult> {
  const isRounds = count > group
  // In rounds, the groups of one list already fill every place there is.
  const lists = isRounds ? 1 : together
  const waiting = Array.from({ length: questions }, (_, index) => raceCoins(count, 1_000 + index))
  const done: { isRight: boolean; ms: number; replies: Reply[] }[] = []
  const errors: string[] = []
  const startedAt = performance.now()
  const work = async (): Promise<void> => {
    const next = waiting.shift()
    if (!next) return
    const askedAt = performance.now()
    try {
      const { best, replies } = await pickBest(
        (prompt) =>
          ask({
            ...{ model, prompt, system: COMPARE_PROMPT, schema: COMPARE_SCHEMA },
            timeoutMs: 60_000,
          }),
        next.coins,
        USUAL_QUESTION,
        { most: group },
      )
      const loadMs = Math.max(0, ...replies.map((reply) => reply.loadMs ?? 0))
      done.push({ isRight: best === next.best, ms: performance.now() - askedAt - loadMs, replies })
    } catch (error) {
      errors.push((error as Error).message.slice(0, 160))
    }
    await work()
  }
  await Promise.all(Array.from({ length: lists }, work))
  const totalOf = (field: 'tokensIn' | 'tokensOut' | 'costUsd') =>
    averageOf(
      done.map(({ replies }) =>
        replies.reduce<number | undefined>((total, reply) => {
          const value = reply[field]
          return total === undefined || value === undefined ? undefined : total + value
        }, 0),
      ),
    )
  return {
    ...{ model, coins: count, together, group, asked: questions, failed: errors.length },
    right: done.filter(({ isRight }) => isRight).length,
    usualMs: middleOf(done.map(({ ms }) => ms)),
    allMs: performance.now() - startedAt,
    ...{ tokensIn: totalOf('tokensIn'), tokensOut: totalOf('tokensOut') },
    costUsd: totalOf('costUsd'),
    error: errors[0] ?? null,
  }
}

const FILE = 'data/race.json'
export function readRaces(): RaceResult[] {
  try {
    return JSON.parse(readFileSync(FILE, 'utf8')) as RaceResult[]
  } catch {
    return []
  }
}
/** The newest result of each kind stays. */
function save(found: RaceResult) {
  const keyOf = ({ model, coins, together, group }: RaceResult) =>
    [model, coins, together, group].join(':')
  const all = new Map([...readRaces(), found].map((result) => [keyOf(result), result]))
  mkdirSync('data', { recursive: true })
  writeFileSync(FILE, JSON.stringify([...all.values()], null, 1))
}
function describe(result: RaceResult): string {
  const { model, coins, together, right, asked, usualMs, allMs, tokensIn, tokensOut } = result
  const usual = usualMs === null ? '-' : (usualMs / 1000).toFixed(2)
  const cost = ((result.costUsd ?? 0) * 100).toFixed(3)
  const failed = result.error ? `, ${result.failed} failed: ${result.error}` : ''
  return `${model.padEnd(32)} ${coins} coins, ${result.group} in one, x${together}: right ${right}/${asked}, usual ${usual}s, all ${(allMs / 1000).toFixed(1)}s, ${Math.round(tokensIn ?? 0)}+${Math.round(tokensOut ?? 0)} tokens, $${cost} for 100${failed}`
}

/** Where the models are, as the user set it in the app. */
async function localSettings(): Promise<Pick<Settings, 'localEngine' | 'localFolders'>> {
  const config = databaseConfig()
  if (!config) throw new Error('database.local.json is missing.')
  const database = openDatabase(config, 'app', APP_DATABASE)
  try {
    const row = await database
      .selectFrom('settings')
      .select('value')
      .where('id', '=', 'main')
      .executeTakeFirstOrThrow()
    return row.value as Settings
  } finally {
    await database.destroy()
  }
}

async function keepExam(provider: ProviderId, result: ExamResult) {
  const config = databaseConfig()
  if (!config) return
  const database = openDatabase(config, 'app', APP_DATABASE)
  try {
    await saveExam(database, provider, result)
  } finally {
    await database.destroy()
  }
}
async function saveCalls(calls: UsageCall[]) {
  const config = databaseConfig()
  if (!config) return
  const database = openDatabase(config, 'app', APP_DATABASE)
  try {
    await database.transaction().execute(async (trx) => {
      for (const call of calls) await WRITERS.call(trx, SCHEMAS.call.parse(call))
    })
  } finally {
    await database.destroy()
  }
}

if (import.meta.main) {
  const [kind = 'local', only = '', sizes = '3,10,20,40,80', at = '1', each = '6', last = ''] =
    process.argv.slice(2)
  // For a race, the most coins in one question. For an exam, the jobs to ask about.
  const most = Number(last || 99)
  const jobs = last ? JOBS.filter((job) => last.split(',').includes(job)) : JOBS
  const plan: Size[] = at.split(',').flatMap((together) =>
    sizes.split(',').map((coins) => ({
      ...{ coins: Number(coins), together: Number(together), questions: Number(each) },
      group: most,
    })),
  )
  const calls: UsageCall[] = []
  /** Every call counts in what the desk used today, also one of a test. */
  const noted =
    (provider: ProviderId, ask: (request: Ask) => Promise<Reply>) => async (request: Ask) => {
      const at = Date.now()
      const save = (reply: Partial<Reply>, ok: boolean) =>
        calls.push({
          id: randomUUID(),
          ...{ at, provider, ok, tokens: reply.tokens ?? 0, latencyMs: Date.now() - at },
          ...{ model: reply.model ?? request.model, job: 'test' },
          ...{ tokensIn: reply.tokensIn ?? null, tokensOut: reply.tokensOut ?? null },
          costUsd: reply.costUsd ?? null,
        })
      try {
        const reply = await ask(request)
        save(reply, true)
        return reply
      } catch (error) {
        save({}, false)
        throw error
      }
    }
  const run = async (ask: (request: Ask) => Promise<Reply>, model: string, size: Size) => {
    const result = await race(ask, model, size)
    save(result)
    // After every size, so that a run which is stopped halfway is not left out of the day.
    await saveCalls(calls.splice(0))
    console.info(describe(result))
  }
  const examine = async (
    provider: ProviderId,
    ask: (request: Ask) => Promise<Reply>,
    model: string,
    together: number,
  ) => {
    for (const job of jobs) {
      const result = await sitExam(ask, model, job, {
        ...{ questions: Number(each), together, provider },
      })
      if (saysNothing(result)) console.info('Too few answers came, so this one is not kept.')
      else await keepExam(provider, result)
      await saveCalls(calls.splice(0))
      console.info(describeExam(result))
    }
  }
  if (kind === 'cloud' || kind === 'cloud-exam') {
    const usage = new UsageTracker(new Store(':memory:'))
    const ask = noted('claude', (request) => askClaude(request, usage))
    for (const model of only.split(','))
      for (const size of plan)
        if (kind === 'cloud') await run(ask, model, size)
        else await examine('claude', ask, model, size.together)
    closeClaude()
  } else {
    const { localEngine, localFolders } = await localSettings()
    const card = await readCard()
    const files = await findLocalModels([OWN_FOLDER, ...localFolders])
    const engine = new LocalEngine()
    const fitting = files.filter(
      (file) => file.id.includes(only) && (fitsCard(file.bytes, card) || canShare(file, card)),
    )
    for (const file of fitting) {
      const state = { seats: 0 }
      for (const size of plan) {
        // Room for each question at the same time is set aside when the model is loaded.
        if (size.together !== state.seats) await engine.stop()
        state.seats = size.together
        const ask = noted('local', (request) => engine.ask(localEngine, file, state.seats, request))
        if (kind === 'exam') await examine('local', ask, file.id, size.together)
        else await run(ask, file.id, size)
      }
    }
    await engine.stop()
  }
  process.exit(0)
}

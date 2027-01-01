import { MOST_UNUSABLE } from '../shared/exams.ts'
import type { ExamJob, ExamResult } from '../shared/exams.ts'
import { capacityOf } from '../shared/capacity.ts'
import type { Capacity } from '../shared/capacity.ts'
import { USUAL_QUESTION } from '../shared/tradeQuestion.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type {
  Candidate,
  GroupRecord,
  ProviderId,
  StrategyId,
  StrategyRecord,
} from '../shared/types.ts'
import { COMPARE_PROMPT, COMPARE_SCHEMA, pickBest } from './agents/comparing.ts'
import { IDEAS_PROMPT, IDEAS_SCHEMA, ideasRequest, readIdeas } from './agents/ideas.ts'
import type { LabInfo } from './agents/ideas.ts'
import {
  ANSWER_SCHEMA,
  SEATS,
  STRATEGY_PROMPT,
  judgeRequest,
  parseAnswer,
  strategyQuestion,
  systemPrompt,
} from './agents/judges.ts'
import type { Ask, Reply } from './agents/judges.ts'
import { UnusableAnswer } from './local/engine.ts'
import { pilotPrompt, pilotRequest, pilotSchema, readCommand } from './agents/pilot.ts'
import type { PilotView } from './agents/pilot.ts'
import { TUNING_PROMPT, TUNING_SCHEMA, readTuning, tuningRequest } from './agents/tuning.ts'
import { randomFrom } from './engine/lab.ts'
import { STRATEGIES } from './engine/strategies.ts'
import { raceCoins } from './race.ts'

type AskModel = (request: Omit<Ask, 'model' | 'timeoutMs'>) => Promise<Reply>
/** true: right. A text: wrong, and what it said. It throws when the answer cannot be used. */
type Verdict = true | string

const ALL: StrategyId[] = STRATEGIES.map(({ id }) => id)
/** One strategy clearly earned more than the others, over enough coins. */
function recordWith(best: StrategyId, random: () => number): StrategyRecord[] {
  return ALL.map((strategy) => {
    const isBest = strategy === best
    const avgPct = isBest ? 2 + random() * 2 : -3 - random() * 3
    return {
      ...{ strategy, measured: 40 + Math.round(random() * 40), following: 2, missed: 0, avgPct },
      ...{ recentAvgPct: avgPct, wonPct: isBest ? 62 : 28, graded: 40, gainedFirstPct: null },
      ...{ startingOdds: isBest ? 0.6 : 0.35, targetGraded: 40 },
      ...{ reachedTargetPct: isBest ? 60 : 25, targetOdds: isBest ? 0.6 : 0.3 },
    }
  })
}
const group = (label: string, avgPct: number): GroupRecord => ({
  ...{ label, measured: 45, following: 1, avgPct, wonPct: avgPct > 0 ? 60 : 25 },
})

/** The good coin of a list, and one with a flaw that anyone can see. */
function pairOf(seed: number, isFlaw: (coin: Candidate) => boolean): [Candidate, Candidate] {
  const { coins, best } = raceCoins(12, seed)
  const flawed = coins.find((coin, index) => index !== best && isFlaw(coin))
  return flawed ? [coins[best]!, flawed] : pairOf(seed + 1_000, isFlaw)
}
const background = {
  ...{ wantedBy: ['scalp' as const], record: [], mood: null, question: USUAL_QUESTION },
  strategy: 'scalp' as const,
}
async function odds(ask: AskModel, coin: Candidate, focus: string) {
  const reply = await ask({
    ...{ system: systemPrompt(focus), prompt: judgeRequest(coin, background) },
    schema: ANSWER_SCHEMA,
  })
  return parseAnswer(reply.value)
}

const row = (number: number, status: string, five: number, buys: number, why: string) => {
  const sells = Math.round(buys / (five > 0 ? 3 : 0.4))
  const changes = [five, five * 2, five * 3].map((pct) => `${pct > 0 ? '+' : ''}${pct}.0`)
  return `Coin${number} $${3 + number}.2M, ${changes.join(' / ')}, ${buys}-${sells}, $400K, ${status === 'ready' ? 88 : 40 - number}, ${status}, ${why}`
}
/** Situations on the screen in which only one command makes sense. */
function screenOf(kind: number, random: () => number): { seen: PilotView; right: string } {
  const at = Math.floor(random() * 6)
  const coins = Array.from({ length: 6 }, (_, index) => ({
    mint: `M${index}`,
    text:
      kind !== 2 && index === at
        ? row(index + 1, 'ready', 4, 240, 'Scalp wants it: a fast rise')
        : row(index + 1, 'waiting', -4, 30, 'It falls and nobody buys'),
  }))
  if (kind === 1) {
    const step = { at: 1, provider: 'local' as const, text: `Open Coin${at + 1}`, reason: '' }
    return {
      seen: {
        ...{ view: { page: 'coin', coins, open: coins[at]!.text }, positions: [] },
        recent: [{ ...step, result: 'Opened' }],
      },
      right: 'consider_buying',
    }
  }
  return {
    seen: { view: { page: 'feed', coins }, positions: [], recent: [] },
    right: kind === 0 ? `open_coin M${at}` : 'wait',
  }
}

const EXIT = STRATEGIES[0]!.exit
const LAB: LabInfo[] = [
  { name: 'Scalp', style: 'day', exit: EXIT, original: { ...EXIT, stopPct: 10 } },
]

/** One question of each job, made from a number, so every model gets exactly the same ones. */
const QUESTIONS: Record<
  ExamJob,
  (ask: AskModel, seed: number, capacity: Capacity) => Promise<Verdict>
> = {
  judge: async (ask, seed) => {
    const [good, bad] = pairOf(
      seed,
      ({ h1, m5 }) => (h1.priceChangePct ?? 0) < 0 || m5.sellVolumeUsd > m5.buyVolumeUsd,
    )
    const high = await odds(ask, good, SEATS[0].focus)
    const low = await odds(ask, bad, SEATS[0].focus)
    return (
      high.pUpFirst >= low.pUpFirst + 0.05 ||
      `the good coin got ${high.pUpFirst}, the falling one ${low.pUpFirst}`
    )
  },
  check: async (ask, seed) => {
    const [good, bad] = pairOf(
      seed,
      ({ bundledPct, topHoldersPct }) => (bundledPct ?? 0) > 30 || (topHoldersPct ?? 0) > 60,
    )
    const low = await odds(ask, good, SEATS[2].focus)
    const high = await odds(ask, bad, SEATS[2].focus)
    return (
      high.pManipulated >= low.pManipulated + 0.05 ||
      `linked wallets got ${high.pManipulated}, a clean coin ${low.pManipulated}`
    )
  },
  pick: async (ask, seed, capacity) => {
    const { coins, best } = raceCoins(10, seed)
    const one = (prompt: string) => ask({ prompt, system: COMPARE_PROMPT, schema: COMPARE_SCHEMA })
    const found = await pickBest(one, coins, USUAL_QUESTION, capacity)
    if (found.best === null) throw new Error('it picked no coin of the list')
    return found.best === best || `picked ${found.best} instead of ${best}`
  },
  strategy: async (ask, seed) => {
    const random = randomFrom(seed)
    const best = ALL[Math.floor(random() * ALL.length)]!
    const others = ALL.filter((id) => id !== best)
    const last = others[Math.floor(random() * others.length)]!
    const options = ALL.filter((id) => id !== last)
    const why = `${last} lost 70% of its last 20 trades.`
    const question = strategyQuestion(options, recordWith(best, random), why)
    const { value } = await ask({ system: STRATEGY_PROMPT, ...question })
    const { strategy } = value as { strategy?: unknown }
    if (!options.some((option) => option === strategy)) throw new Error('no strategy of the list')
    return strategy === best || `chose ${String(strategy)} instead of ${best}`
  },
  feed: async (ask, seed) => {
    const random = randomFrom(seed)
    const best = ALL[Math.floor(random() * ALL.length)]!
    const names = ['pump.fun', 'Bags', 'StonkFun']
    const pad = names[Math.floor(random() * names.length)]!
    const { value } = await ask({
      ...{ system: TUNING_PROMPT, schema: TUNING_SCHEMA },
      prompt: tuningRequest(
        DEFAULT_SETTINGS,
        DEFAULT_SETTINGS,
        {
          ...{ scans: 30, coinsChecked: 900, passedFilters: 200, judged: 12, bought: 4 },
          turnedDownBy: { 'no-entry': 160 },
        },
        {
          ...{ plan: null, record: recordWith(best, random), readyNow: {}, risingLastHourPct: 50 },
          origins: {
            launchpads: names.map((name) => group(name, name === pad ? 3 : -4)),
            ...{ bundles: [], listings: [], newListings: [] },
          },
          launchpadsNow: Object.fromEntries(names.map((name) => [name, 12])),
        },
      ),
    })
    const { style, launchpad } = readTuning(DEFAULT_SETTINGS, value, names)
    return (
      (style === best && launchpad === pad) ||
      `looks for ${style} from ${launchpad ?? 'any'} instead of ${best} from ${pad}`
    )
  },
  screen: async (ask, seed) => {
    const random = randomFrom(seed)
    const { seen, right } = screenOf(seed % 3, random)
    const { value } = await ask({
      ...{ system: pilotPrompt(DEFAULT_SETTINGS), schema: pilotSchema(seen) },
      prompt: pilotRequest(seen, { plan: null, record: recordWith('scalp', random) }),
    })
    const command = readCommand(value, seen)
    if (typeof command === 'string') throw new Error(command)
    const did = command.action === 'open_coin' ? `open_coin ${command.mint}` : command.action
    return did === right || `${did} instead of ${right}`
  },
  ideas: async (ask, seed) => {
    // It sold too late or its losses ran too far, and the reason is written there.
    const isLate = seed % 2 === 0
    const why = isLate
      ? 'Most trades reached +5% within 8 minutes and then lost it all before 20 minutes.'
      : 'Most losing trades had already fallen 4% within a minute and then went on to the stop.'
    const { value } = await ask({
      ...{ system: IDEAS_PROMPT, schema: IDEAS_SCHEMA },
      prompt: ideasRequest(LAB, [
        {
          ...{ strategy: 'Scalp', style: 'day', stage: 'backtest-1', at: 1, hasPassed: false },
          ...{ trades: 140, averagePct: -1.4, why },
        },
      ]),
    })
    const [idea] = readIdeas(value, LAB)
    if (!idea) throw new Error('no idea that code allows')
    const isFitting = isLate
      ? idea.exit.maxHoldMinutes < EXIT.maxHoldMinutes ||
        idea.exit.takeProfits[0]!.atPct < EXIT.takeProfits[0]!.atPct
      : idea.exit.stopPct < EXIT.stopPct
    return isFitting || idea.label
  },
}

const placeAt = (values: number[], share: number) =>
  values.toSorted((left, right) => left - right)[
    Math.min(values.length - 1, Math.floor(values.length * share))
  ] ?? null

export interface SatExam extends ExamResult {
  /** How often no answer came at all: an error or a timeout, not a wrong or unreadable answer. */
  silent: number
}
/** With more than a few questions without an answer, an exam says nothing about the model. */
export const saysNothing = ({ silent, asked }: SatExam): boolean => silent > asked * MOST_UNUSABLE

/** Asks every question of one job, some at the same time, and counts what was right. */
export async function sitExam(
  ask: (request: Ask) => Promise<Reply>,
  model: string,
  job: ExamJob,
  /** Every model gets the same coins, compared the way the desk lets this model compare. */
  { questions, together, provider }: { questions: number; together: number; provider: ProviderId },
): Promise<SatExam> {
  const waiting = Array.from({ length: questions }, (_, index) => index + 1)
  const done = { right: 0, unusable: 0, example: null as string | null }
  const times: number[] = []
  const silent = { count: 0 }
  const timed: AskModel = async (request) => {
    const at = performance.now()
    const reply = await ask({ ...request, model, timeoutMs: 45_000 }).catch((error: unknown) => {
      if (!(error instanceof UnusableAnswer)) silent.count++
      throw error
    })
    times.push(performance.now() - at - (reply.loadMs ?? 0))
    return reply
  }
  const work = async (): Promise<void> => {
    const seed = waiting.shift()
    if (seed === undefined) return
    try {
      const verdict = await QUESTIONS[job](timed, seed, capacityOf(provider, model))
      if (verdict === true) done.right++
      else done.example ??= verdict
    } catch (error) {
      done.unusable++
      done.example ??= (error as Error).message.slice(0, 160)
    }
    return work()
  }
  await Promise.all(Array.from({ length: together }, work))
  return {
    ...{ model, job, together, asked: questions, ...done, at: Date.now() },
    ...{ usualMs: placeAt(times, 0.5), slowMs: placeAt(times, 0.9), silent: silent.count },
  }
}

export function describeExam(result: ExamResult): string {
  const { model, job, together, right, asked, unusable, usualMs, slowMs, example } = result
  const seconds = (ms: number | null) => (ms === null ? '-' : `${(ms / 1000).toFixed(1)}s`)
  const lost = unusable ? `, ${unusable} unusable` : ''
  return `${model.padEnd(30)} ${job.padEnd(9)} x${together} ${right}/${asked}${lost}, usual ${seconds(usualMs)}, slow ${seconds(slowMs)}${example ? ` | ${example}` : ''}`
}

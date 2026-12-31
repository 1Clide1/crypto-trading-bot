import { randomUUID } from 'node:crypto'
import type { CheckStatus, CheckedPart, SystemCheckState } from '../shared/types.ts'
import {
  launchpadSwitches,
  restartWithAnOpenTrade,
  stopThatSells,
  strategyThatFails,
  testsThatDecide,
  timeWithoutPrices,
  tradeFromBuyToSale,
} from './rehearsal.ts'

/** What a look at one part found. A plain text means that it works. */
export type Finding =
  | string
  | {
      status: CheckStatus
      reason: string
      /** It needs an hour awake to catch up, and is looked at again after that. */
      isCatchingUp?: boolean
    }
export interface Part {
  part: string
  look: () => Finding | Promise<Finding>
}

export const working = (reason: string): Finding => ({ status: 'working', reason })
export const broken = (reason: string): Finding => ({ status: 'not-working', reason })
export const tooEarly = (reason: string): Finding => ({ status: 'not-enough-data', reason })

/** The rules in action, on a made-up market. They need no internet, database or model. */
export const REHEARSED: Part[] = [
  { part: 'A paper trade from buy to sale', look: tradeFromBuyToSale },
  { part: 'The stop', look: stopThatSells },
  { part: 'Replacing a strategy that fails', look: strategyThatFails },
  { part: 'A restart with an open trade', look: restartWithAnOpenTrade },
  { part: 'A time without prices', look: timeWithoutPrices },
  { part: 'The launchpad switches', look: launchpadSwitches },
  { part: 'Backtests and blind test', look: testsThatDecide },
]

const LONGEST_MS = 60_000
/** After a start, daily work has this long to catch up on what was missed. */
export const CATCH_UP_MS = 60 * 60_000
const AGAIN_MS = 24 * 60 * 60_000
const SLEPT_MS = 2 * 60_000
/** After a start, the feed and the models need a moment before it is fair to judge them. */
const AFTER_START_MS = 3 * 60_000

interface CheckDeps {
  /** The parts that only the running app has. */
  live: () => Part[]
  save: (checked: CheckedPart & { id: string; at: number }) => void
  announce: (isGood: boolean, text: string) => void
  onChange: () => void
  now?: () => number
  rehearsed?: Part[]
  longestMs?: number
}

/**
 * Looks at every part of the app, one after another, so that it never gets in the way of trading.
 * Code decides whether a part works; no model is asked.
 */
export class SystemCheck {
  state: SystemCheckState = { at: null, isRunning: false, parts: [] }
  #deps: CheckDeps
  /** Since the app started, or the computer woke up. */
  awakeSince: number
  #workedAt: number | null = null
  #isCatchingUp = false
  /** The last daily check. A second look in between does not move the next one. */
  #dailyAt: number | null = null
  /** What was said to be broken. Only a part that works again leaves it. */
  #broken = new Set<string>()
  constructor(deps: CheckDeps) {
    this.#deps = deps
    this.awakeSince = this.#now()
  }
  #now = () => (this.#deps.now ?? Date.now)()

  /** Some minutes after every start, and once a day from then on. */
  async work(): Promise<void> {
    const { at, isRunning } = this.state
    const now = this.#now()
    // This is asked every second. After a long silence the computer slept, and every price is old.
    if (this.#workedAt !== null && now - this.#workedAt > SLEPT_MS) this.awakeSince = now
    this.#workedAt = now
    const hasCaughtUp = this.#isCatchingUp && now - this.awakeSince >= CATCH_UP_MS
    const isDaily = at === null || now - (this.#dailyAt ?? at) >= AGAIN_MS
    if (isRunning || now - this.awakeSince < AFTER_START_MS) return
    if (isDaily) this.#dailyAt = now
    if (isDaily || hasCaughtUp) await this.run()
  }
  async run(): Promise<void> {
    if (this.state.isRunning) return
    this.state = { ...this.state, isRunning: true }
    this.#isCatchingUp = false
    this.#deps.onChange()
    const at = this.#now()
    const parts = [...(this.#deps.rehearsed ?? REHEARSED), ...this.#deps.live()]
    try {
      const found = await parts.reduce<Promise<CheckedPart[]>>(async (earlier, part) => {
        const known = await earlier
        return [...known, await this.#look(part)]
      }, Promise.resolve([]))
      this.state = { at, isRunning: false, parts: found }
      for (const checked of found) this.#deps.save({ id: randomUUID(), at, ...checked })
    } finally {
      this.state = { ...this.state, isRunning: false }
      this.#deps.onChange()
    }
    this.#tell()
  }
  #tell() {
    const partsWith = (wanted: CheckStatus) =>
      this.state.parts.filter(({ status }) => status === wanted).map(({ part }) => part)
    const news = partsWith('not-working').filter((part) => !this.#broken.has(part))
    const hadTrouble = this.#broken.size > 0
    for (const part of partsWith('working')) this.#broken.delete(part)
    for (const part of news) this.#broken.add(part)
    if (news.length)
      this.#deps.announce(false, `System check: not working: ${news.join(', ')}. See Settings.`)
    else if (hadTrouble && !this.#broken.size)
      this.#deps.announce(true, 'System check: everything works again.')
  }

  /** A part that hangs or throws is not working. It never stops the look at the others. */
  async #look({ part, look }: Part): Promise<CheckedPart> {
    const startedAt = performance.now()
    const longestMs = this.#deps.longestMs ?? LONGEST_MS
    const timer: { id?: NodeJS.Timeout } = {}
    const tooLong = new Promise<never>((_resolve, reject) => {
      timer.id = setTimeout(
        () => reject(new Error(`No answer within ${longestMs / 1000} seconds.`)),
        longestMs,
      )
    })
    try {
      const found = await Promise.race([Promise.resolve().then(look), tooLong])
      const { status, reason, isCatchingUp } =
        typeof found === 'string'
          ? { status: 'working' as const, reason: found, isCatchingUp: false }
          : found
      if (isCatchingUp) this.#isCatchingUp = true
      return { part, status, reason, tookMs: Math.round(performance.now() - startedAt) }
    } catch (error) {
      const reason = (error as Error).message.slice(0, 300)
      return {
        ...{ part, status: 'not-working', reason },
        tookMs: Math.round(performance.now() - startedAt),
      }
    } finally {
      clearTimeout(timer.id)
    }
  }
}

import { PAPER_STRATEGIES } from '../../server/engine/paperRules.ts'
import { vi } from 'vitest'
import { UsageTracker } from '../../server/agents/usage.ts'
import type { Judges } from '../../server/agents/judges.ts'
import { Desk } from '../../server/desk.ts'
import type { DeskDeps } from '../../server/desk.ts'
import { engine as real } from '../../server/engine/index.ts'
import { Store } from '../../server/store.ts'
import type { Candidate, JudgeAnswer, PriceTick, ProviderId, Settings } from '../../shared/types.ts'
import { candidate, win } from '../engine/helpers.ts'

export const NOON = new Date(2026, 11, 30, 12).getTime()
export const MINTS = ['CoinA', 'CoinB', 'CoinC', 'CoinD'] as const

/** Two coins suit the same strategy, so they compete for its one place. */
const WINDOWS: Record<(typeof MINTS)[number], Partial<Candidate>> = {
  CoinA: { m5: win({ priceChangePct: 6, buyVolumeUsd: 9_000 }), h1: win({ priceChangePct: 4 }) },
  CoinB: { m5: win({ priceChangePct: 7, buyVolumeUsd: 9_000 }), h1: win({ priceChangePct: 4 }) },
  CoinC: { m5: win({ priceChangePct: -4 }), h1: win({ priceChangePct: 20 }) },
  CoinD: { h1: win({ priceChangePct: 20 }), h6: win({ priceChangePct: 40 }) },
}

export const answer = (provider: ProviderId, pUpFirst = 0.75, pManipulated = 0.1): JudgeAnswer => ({
  provider,
  seat: 'Momentum',
  model: 'm',
  pUpFirst,
  pMoveAlreadySpent: 0.2,
  pManipulated,
  bestStrategy: 'none',
  note: '',
  latencyMs: 1,
  tokens: 1,
})

type Verdicts = Awaited<ReturnType<Judges['judge']>>
const setImmediateNow = setImmediate
/** Lets everything that can finish without a timer finish. */
export const settle = () => new Promise<void>((resolve) => setImmediateNow(resolve))

/**
 * The real desk, engine and store with a scripted market, clock and judges. Nothing happens by
 * itself, so every order of events can be tried. Needs fake timers.
 */
export class DeskWorld {
  now = NOON
  prices = new Map<string, number | null>(MINTS.map((mint) => [mint, 1]))
  listed: readonly string[] = MINTS
  /** Replaces the facts of every coin. */
  facts: Partial<Candidate> = {}
  /** What the agent on the screen answers, and the coin page it is looking at. */
  command: unknown = null
  openPage: string | null = null
  costPct: DeskDeps['costPct'] = async () => 1
  whyWait: () => string | null = () => null
  /** Most rules about models only matter while they decide. */
  trader: Settings['trader'] = 'ai'
  store = new Store(':memory:')
  usage = new UsageTracker(this.store)
  asked: { mint: string; reply: (verdicts: Verdicts) => void }[] = []
  liquidityUsd = 2e5
  isProven = true
  /** Which strategy the agent wants next. null: it does not answer. */
  choose: () => ReturnType<Judges['chooseStrategy']> = () => Promise.resolve(null)
  isSourceUp = true
  /** What the desk asked the real wallet to sell. */
  sold: [id: string, fraction: number, isAll: boolean][] = []
  copied: string[] = []
  live: DeskDeps['live'] = {
    paperBought: async (position) => void this.copied.push(position.mint),
    paperSold: async (id, fraction, isAll) => void this.sold.push([id, fraction, isAll]),
  }
  late: ((answers: JudgeAnswer[]) => void)[] = []
  desk: Desk

  paperSignals?: DeskDeps['paperSignals']
  constructor(paperSignals?: DeskDeps['paperSignals']) {
    this.paperSignals = paperSignals
    this.setModels(true)
    this.desk = this.#open()
  }
  setModels(isAvailable: boolean) {
    this.usage.setConfigured('claude', isAvailable)
    this.usage.setConfigured('grok', isAvailable)
  }
  #coins = () =>
    MINTS.map((mint) =>
      candidate({
        ...WINDOWS[mint],
        priceUsd: this.prices.get(mint) ?? 1,
        ...this.facts,
        mint,
        symbol: mint,
      }),
    )
  #screen(): DeskDeps['terminal']['state'] {
    const openMint = () => this.openPage
    return {
      get coin() {
        const mint = openMint()
        return mint ? { details: { mint } } : null
      },
    } as unknown as DeskDeps['terminal']['state']
  }
  #open(): Desk {
    const desk = new Desk({
      store: this.store,
      ...(this.live ? { live: this.live } : {}),
      usage: this.usage,
      now: () => this.now,
      costPct: (mint, usd) => this.costPct!(mint, usd),
      whyWait: () => this.whyWait(),
      isProven: () => this.isProven,
      ...(this.paperSignals ? { paperSignals: this.paperSignals } : {}),
      engine: {
        ...real,
        ...(this.paperSignals ? { strategies: [...real.strategies, ...PAPER_STRATEGIES] } : {}),
        fetchUniverse: async () => this.#coins().filter(({ mint }) => this.listed.includes(mint)),
        enrich: async (coin) => coin,
        fetchPrices: async (mints): Promise<PriceTick[]> =>
          mints.flatMap((mint) => {
            // SOL always has a price, unless the source itself is down.
            const priceUsd = mint.startsWith('So111') ? 150 : (this.prices.get(mint) ?? null)
            if (priceUsd === null || !this.isSourceUp) return []
            return [{ mint, priceUsd, liquidityUsd: this.liquidityUsd, at: this.now }]
          }),
      },
      coins: { byMint: async (mints) => this.#coins().filter(({ mint }) => mints.includes(mint)) },
      judges: {
        judge: ({ mint }) =>
          new Promise((reply) => {
            this.asked.push({ mint, reply })
          }),
        tune: async () => null,
        steer: async () => ({ provider: 'claude', value: this.command }),
        chooseStrategy: () => this.choose(),
        prepare: vi.fn(),
        activity: [],
      },
      terminal: {
        state: this.#screen(),
        look: () => ({
          page: this.openPage ? 'coin' : 'feed',
          coins: MINTS.map((mint) => ({ mint, text: mint })),
        }),
        gesture: async () => true,
        showFeed: vi.fn(),
        reveal: vi.fn(),
        showCoin: async () => null,
      },
    })
    desk.settings = { ...desk.settings, trader: this.trader }
    return desk
  }
  async scan() {
    void this.desk.scan()
    await settle()
  }
  /** Answers the oldest question. The second model may answer later. */
  async reply(answers: JudgeAnswer[], isSecondLate = false) {
    const question = this.asked.shift()
    if (!question) return
    question.reply({
      answers,
      failures: [],
      ...(isSecondLate
        ? { late: new Promise<JudgeAnswer[]>((resolve) => this.late.push(resolve)) }
        : {}),
    })
    await settle()
  }
  async secondOpinion(answers: JudgeAnswer[]) {
    this.late.shift()?.(answers)
    await settle()
  }
  async tick(afterMs = 3_000) {
    this.now += afterMs
    await this.desk.priceTick()
    await settle()
  }
  /** The process dies: nothing it was waiting for ever arrives. */
  crash(downMs = 0) {
    this.asked = []
    this.late = []
    this.now += downMs
    this.desk = this.#open()
  }
  /** The market offers only CoinA, and the agents approve it. */
  async offerOne(answers = [answer('claude'), answer('grok')], isSecondLate = false) {
    this.listed = ['CoinA']
    this.desk.start()
    await this.scan()
    await this.reply(answers, isSecondLate)
  }
}

import type { AxiomStats, Candidate, ConnectionCheck, ConnectionTest } from '../shared/types.ts'
import type { AxiomWindow } from './browser/axiom.ts'

interface TestDeps {
  axiom: Pick<
    AxiomWindow,
    | 'state'
    | 'detail'
    | 'control'
    | 'readPulse'
    | 'showCoin'
    | 'showFeed'
    | 'feedControls'
    | 'readFilterOptions'
    | 'openCoin'
    | 'look'
  >
  coinsByPool: (pools: string[]) => Promise<Candidate[]>
  onChange: () => void
}

const STEPS = [
  ['window', 'Axiom window is open'],
  ['human', 'Human check is passed'],
  ['sign-in', 'You are signed in'],
  ['pulse', 'Agents can read the Pulse list'],
  ['market', 'Pulse coins match market data'],
  ['click', 'Agents can click a coin'],
  ['coin', 'Agents can read a coin’s stats'],
  ['agree', 'Axiom and public data agree'],
  ['back', 'Agents can go back to the feed'],
] as const
type StepKey = (typeof STEPS)[number][0]

const STAT_NAMES: Record<keyof AxiomStats, string> = {
  top10Pct: 'top 10 holders',
  devPct: 'developer',
  snipersPct: 'snipers',
  insidersPct: 'insiders',
  bundlersPct: 'bundlers',
  lpBurnedPct: 'liquidity burned',
  mcapUsd: 'market cap',
  liquidityUsd: 'liquidity',
}
const describe = (key: keyof AxiomStats, value: number) =>
  key.endsWith('Usd')
    ? `${STAT_NAMES[key]} $${Math.round(value).toLocaleString('en-US')}`
    : `${STAT_NAMES[key]} ${value}%`

const blank = (): ConnectionCheck[] =>
  STEPS.map(([key, label]) => ({ key, label, status: 'waiting', detail: '' }))

/** Proves, step by step, that the agents can use the user's signed-in Axiom window. */
export class ConnectionTester {
  result: ConnectionTest = { running: false, finishedAt: null, checks: blank(), report: null }
  #deps: TestDeps
  constructor(deps: TestDeps) {
    this.#deps = deps
  }

  reset() {
    this.result = { running: false, finishedAt: null, checks: blank(), report: null }
  }

  /** Keeps the first three steps in line with what the window shows right now. */
  follow() {
    const { state, control } = this.#deps.axiom
    if (state === 'closed' || state === 'error' || state === 'opening') {
      if (!this.result.running) this.reset()
      return
    }
    this.#markWindow()
    const untested = this.result.finishedAt === null && !this.result.running
    if (state === 'signed-in' && control === 'agents' && untested) void this.run()
  }

  #markWindow() {
    const { state, detail } = this.#deps.axiom
    const blocked = /human/.test(detail)
    const signedIn = state === 'signed-in'
    this.#mark('window', 'pass', 'Open.')
    this.#mark(
      'human',
      blocked ? 'waiting' : 'pass',
      blocked ? 'Complete the check in the window.' : 'Passed.',
    )
    this.#mark('sign-in', signedIn ? 'pass' : 'waiting', detail)
  }

  async run() {
    const { axiom } = this.#deps
    if (this.result.running) return
    if (axiom.state !== 'signed-in') throw new Error('Sign in to Axiom first.')
    if (axiom.control === 'user') throw new Error('Hand control back to the agents first.')
    this.result = { ...this.result, running: true, report: null }
    this.#markWindow()
    for (const key of ['pulse', 'market', 'click', 'coin', 'agree', 'back'] as const)
      this.#mark(key, 'waiting', '')
    await this.#readSteps().catch((error: unknown) => {
      const stuck = this.result.checks.find((check) => check.status === 'running')
      if (stuck) this.#mark(stuck.key as StepKey, 'fail', (error as Error).message)
    })
    this.#mark('back', 'running', 'Returning to Pulse.')
    await axiom.showFeed()
    const isBack = (await axiom.look().catch(() => null))?.page === 'feed'
    this.#mark('back', isBack ? 'pass' : 'fail', isBack ? 'Pulse is open.' : 'Pulse did not open.')
    this.result = { ...this.result, running: false, finishedAt: Date.now() }
    this.#deps.onChange()
  }

  async #readSteps() {
    const { axiom, coinsByPool } = this.#deps
    this.#mark('pulse', 'running', 'Opening Pulse.')
    const pools = await axiom.readPulse()
    if (!pools.length)
      return this.#mark('pulse', 'fail', 'Pulse opened, but no coins could be read from it.')
    const controls = (await axiom.feedControls()).join(', ') || 'none recognised'
    const options = (await axiom.readFilterOptions()).join(', ') || 'could not be opened'
    this.#mark('pulse', 'pass', `Read ${pools.length} coins.`)

    this.#mark('market', 'running', 'Looking them up.')
    const coins = await coinsByPool(pools)
    if (!coins.length)
      return this.#mark('market', 'fail', 'None of the coins were found in public market data.')
    this.#mark(
      'market',
      coins.length < pools.length / 2 ? 'warn' : 'pass',
      `Matched ${coins.length} of ${pools.length}. Brand-new coins can be missing.`,
    )

    const coin = coins.toSorted((left, right) => right.liquidityUsd - left.liquidityUsd)[0]!
    const pool = coin.pairAddress ?? ''
    this.#mark('click', 'running', `Clicking ${coin.symbol}.`)
    const opened = await axiom.openCoin(pool)
    if (opened === null)
      return this.#mark('click', 'fail', `${coin.symbol} did not open when it was clicked.`)
    this.#mark(
      'click',
      opened === 'clicked' ? 'pass' : 'warn',
      opened === 'clicked'
        ? `Clicked ${coin.symbol} and its page opened.`
        : `${coin.symbol} could not be clicked safely, so its page was opened directly.`,
    )

    this.#mark('coin', 'running', `Reading ${coin.symbol}.`)
    const { axiom: stats, excerpt } = await axiom.showCoin(pool)
    this.result = {
      ...this.result,
      report: `${excerpt}\nFeed controls: ${controls}\nFilter options: ${options}`,
    }
    const found = (Object.keys(STAT_NAMES) as (keyof AxiomStats)[]).flatMap((key) => {
      const value = stats?.[key]
      return value == null ? [] : [describe(key, value)]
    })
    if (!stats || !found.length)
      return this.#mark('coin', 'fail', `${coin.symbol} opened, but no stats could be read.`)
    this.#mark(
      'coin',
      stats.bundlersPct === null ? 'warn' : 'pass',
      `${coin.symbol}: ${found.join(', ')}.${stats.bundlersPct === null ? ' Bundlers were not found.' : ''}`,
    )

    if (stats.mcapUsd === null)
      return this.#mark('agree', 'warn', 'Axiom’s market cap was not found, so nothing to compare.')
    const gap = (stats.mcapUsd / coin.mcapUsd - 1) * 100
    this.#mark(
      'agree',
      Math.abs(gap) <= 10 ? 'pass' : 'warn',
      `${coin.symbol} market cap differs by ${Math.abs(gap).toFixed(1)}%.`,
    )
  }

  #mark(key: StepKey, status: ConnectionCheck['status'], detail: string) {
    this.result = {
      ...this.result,
      checks: this.result.checks.map((check) =>
        check.key === key ? { ...check, status, detail } : check,
      ),
    }
    this.#deps.onChange()
  }
}

import type { DeskReport, DeskSnapshot, PriceTick, ProviderId, Trade } from '../shared/types.ts'
import { RULES } from '../shared/playbook.ts'
import type { Filled } from './db/checks.ts'
import type { Store } from './store.ts'
import { broken, tooEarly, working } from './systemCheck.ts'
import type { Finding, Part } from './systemCheck.ts'

const MINUTE = 60_000
/** The feed asks every 8 seconds, so this is many refusals in a row. */
const OLDEST_FEED_MS = 2 * MINUTE
const OLDEST_PRICE_MINUTES = 15
const CENT = 0.01
const SOL = 'So11111111111111111111111111111111111111112'

export interface LiveDeps {
  now: () => number
  snapshot: () => Pick<
    DeskSnapshot,
    'marketFeed' | 'signIns' | 'usage' | 'local' | 'database' | 'trades' | 'strategyRecord' | 'pool'
  >
  /** False while neither someone looks nor an agent works: then the feed rests on purpose. */
  isFeedNeeded: () => boolean
  prices: (mints: string[]) => Promise<PriceTick[]>
  store: Pick<Store, 'filled' | 'newestTrade'>
  /** What a model would read before a question about a coin of the feed. null: there is no coin. */
  briefing: () => string | null
  analytics: () => DeskReport
  trackedWallets: () => number
}

const count = (value: number) => Math.round(value).toLocaleString('en-US')

function lookAtFeed({ snapshot, isFeedNeeded, now }: LiveDeps): Finding {
  const { at, coins, error } = snapshot().marketFeed
  if (!isFeedNeeded()) return tooEarly('Nobody looks and no agent works, so the feed rests.')
  if (at === null || !coins.length) return broken(error ?? 'It has shown no coin yet.')
  const ageMs = now() - at
  return ageMs > OLDEST_FEED_MS
    ? broken(`Its prices are ${Math.round(ageMs / MINUTE)} minutes old. ${error ?? ''}`)
    : working(`${coins.length} coins, ${Math.round(ageMs / 1_000)} seconds old.`)
}

function lookAtModel(provider: ProviderId, { snapshot }: LiveDeps): Finding {
  const { usage, signIns, local } = snapshot()
  const own = usage.find((entry) => entry.provider === provider)
  if (!own?.enabled) return tooEarly('You switched it off.')
  if (own.level === 'stop') return tooEarly('Its limit is used up. It is back after the reset.')
  if (!own.configured)
    return broken(
      provider === 'local' ? (local.problem ?? 'It is not ready.') : 'You are not signed in.',
    )
  const { check } = signIns[provider]
  if (check === null || check === 'testing')
    return tooEarly('Its test question is not answered yet.')
  return check.ok ? working(check.detail) : broken(check.detail)
}

/** One real trade from the database, held against what Analytics counts. */
async function followOneTrade({ store, analytics, snapshot }: LiveDeps): Promise<Finding> {
  const saved = await store.newestTrade()
  if (!saved) return tooEarly('No trade has finished yet.')
  const shown = snapshot().trades.find(({ id }) => id === saved.id)
  if (!shown) return broken('The newest trade of the database is missing in the app.')
  if (Math.abs(shown.pnlUsd - saved.pnlUsd) > CENT)
    return broken(`The app shows ${shown.pnlUsd} and the database holds ${saved.pnlUsd}.`)
  if (saved.costs < 2) return broken('The cost of its buy or its sale was not saved.')
  const report = analytics()
  const counted = report.strategies.reduce((total, { trades }) => total + trades, 0)
  return working(
    `${shown.symbol}: the same result in the app and the database, with its costs. Analytics counts ${counted} trades.`,
  )
}

/** The profit of all strategies has to be the sum of their trades. */
function addUp({ analytics }: LiveDeps, trades: Trade[]): Finding {
  if (!trades.length) return tooEarly('No trade has finished yet.')
  const { strategies } = analytics()
  const shown = strategies.reduce((total, { netPnlUsd }) => total + netPnlUsd, 0)
  const sum = trades.reduce((total, { pnlUsd }) => total + pnlUsd, 0)
  return Math.abs(shown - sum) > CENT
    ? broken(`Analytics shows $${shown.toFixed(2)}, but the trades add up to $${sum.toFixed(2)}.`)
    : working(`$${shown.toFixed(2)}, exactly what the trades add up to.`)
}

const isFilled = (value: number | undefined, text: (value: number) => string, none: string) =>
  value ? working(text(value)) : tooEarly(none)

/** The parts that only the running app has. They look, and change nothing. */
export function liveParts(deps: LiveDeps, rulesTrades: () => Trade[]): Part[] {
  const known: { filled: Promise<Filled | null> | null } = { filled: null }
  // All of these come from one question.
  const filled = async (): Promise<Filled> => {
    const found = await (known.filled ??= deps.store.filled())
    if (!found) throw new Error('The database is away.')
    return found
  }
  return [
    { part: 'The feed', look: () => lookAtFeed(deps) },
    {
      part: 'Live prices',
      look: async () => {
        const [tick] = await deps.prices([SOL])
        return tick ? working(`SOL is $${tick.priceUsd.toFixed(2)}.`) : broken('No price for SOL.')
      },
    },
    {
      part: 'The database',
      look: async () => {
        const { isUp, waiting, problem } = deps.snapshot().database
        if (!isUp) return broken(problem ?? 'It is away.')
        await filled()
        return working(`Saves and answers. ${waiting} records are on their way.`)
      },
    },
    {
      part: 'The price history',
      look: async () => {
        const { priceMinutes } = await filled()
        if (priceMinutes === null) return tooEarly('No price was saved yet.')
        return priceMinutes > OLDEST_PRICE_MINUTES
          ? broken(`The newest one is ${Math.round(priceMinutes)} minutes old.`)
          : working(`The newest one is ${Math.round(priceMinutes)} minutes old.`)
      },
    },
    {
      part: 'Candles for the tests',
      look: async () => {
        const { candles, candleCoins } = await filled()
        return isFilled(
          candles,
          (all) => `${count(all)} candles of ${candleCoins} histories.`,
          'None was collected yet.',
        )
      },
    },
    {
      part: 'Tests of the strategies',
      look: async () =>
        isFilled(
          (await filled()).tests,
          (all) => `${count(all)} results were saved.`,
          'No test has ended yet.',
        ),
    },
    {
      part: 'The linked-wallet scanner',
      look: async () => {
        const { coins } = deps.snapshot().marketFeed
        const { bundlerChecks } = await filled()
        const scanned = coins.filter(({ bundledPct }) => bundledPct !== null).length
        if (!coins.length) return tooEarly(`${count(bundlerChecks)} scans, but no coin to look at.`)
        return scanned
          ? working(`${scanned} of the ${coins.length} coins in the feed are scanned.`)
          : broken('No coin in the feed is scanned.')
      },
    },
    {
      part: 'The wallet tracker',
      look: async () => {
        const wallets = deps.trackedWallets()
        if (!wallets) return tooEarly('No wallet is tracked.')
        return isFilled(
          (await filled()).walletTrades,
          (all) => `${count(all)} trades of ${wallets} wallets.`,
          'None of their trades was read yet.',
        )
      },
    },
    { part: 'Claude', look: () => lookAtModel('claude', deps) },
    { part: 'Grok', look: () => lookAtModel('grok', deps) },
    { part: 'The model on this computer', look: () => lookAtModel('local', deps) },
    {
      part: 'What models read first',
      look: () => {
        const text = deps.briefing()
        if (text === null) return tooEarly('There is no coin in the feed to write it for.')
        return text.includes(deps.snapshot().pool.strategy)
          ? working(`${text.split('\n').length} lines, ${text.length} characters.`)
          : broken('It does not name the strategy in charge.')
      },
    },
    {
      part: 'What a trade may bring',
      look: () => {
        const { strategyRecord, pool } = deps.snapshot()
        const own = strategyRecord.find(({ strategy }) => strategy === pool.strategy)
        const measured = own?.measured ?? 0
        return measured < RULES.enoughCoins
          ? tooEarly(`${measured} of the ${RULES.enoughCoins} coins it needs for ${pool.strategy}.`)
          : working(`Rests on ${measured} coins that ${pool.strategy} wanted.`)
      },
    },
    { part: 'One real trade, from the database to Analytics', look: () => followOneTrade(deps) },
    { part: 'The sums in Analytics', look: () => addUp(deps, rulesTrades()) },
  ]
}

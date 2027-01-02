import type { DeskReport, DeskSnapshot, PriceTick, ProviderId, Trade } from '../shared/types.ts'
import { isByTheRules } from '../shared/types.ts'
import { RULES } from '../shared/playbook.ts'
import type { Filled } from './db/checks.ts'
import type { Store } from './store.ts'
import { CATCH_UP_MS, broken, tooEarly, working } from './systemCheck.ts'
import type { Finding, Part } from './systemCheck.ts'

const MINUTE = 60_000
/** The feed asks every 8 seconds, so this is many refusals in a row. */
const OLDEST_FEED_MS = 2 * MINUTE
const OLDEST_PRICE_MINUTES = 15
/** For a few coins no history can be read at all. That says nothing about the reading itself. */
const MOST_STUCK = 5
const DAY_MINUTES = 24 * 60
/** What is collected once a day is late after this. */
const OLDEST_DAILY_MINUTES = 26 * 60
/** A price from the first source is seconds old. The second one lags behind. */
const OLDEST_LIVE_MS = 15_000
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
  /** When Solana last answered about any of them. */
  walletsAnsweredAt: () => number | null
  /** Since the app started, or the computer woke up. */
  awakeSince: () => number
}

const count = (value: number) => Math.round(value).toLocaleString('en-US')

function lookAtFeed({ snapshot, isFeedNeeded, now }: LiveDeps): Finding {
  const { at, coins, error } = snapshot().marketFeed
  if (!isFeedNeeded()) return tooEarly('Nobody looks and no agent works, so the feed rests.')
  if (at === null) return broken(error ?? 'It has shown no coin yet.')
  const ageMs = now() - at
  if (!coins.length && !error && ageMs <= OLDEST_FEED_MS)
    return tooEarly('It works, but no coin passes your limits now.')
  if (!coins.length) return broken(error ?? 'It shows no coin.')
  return ageMs > OLDEST_FEED_MS
    ? broken(`Its prices are ${Math.round(ageMs / MINUTE)} minutes old. ${error ?? ''}`)
    : working(`${coins.length} coins, ${Math.round(ageMs / 1_000)} seconds old.`)
}

function lookAtModel(provider: ProviderId, { now, snapshot }: LiveDeps): Finding {
  const { usage, signIns, local } = snapshot()
  const own = usage.find((entry) => entry.provider === provider)
  if (!own?.enabled) return tooEarly('You switched it off.')
  if (own.trouble) return broken(`It rests for a while, because it ${own.trouble}`)
  if (own.level === 'stop') return tooEarly('Its limit is used up. It is back after the reset.')
  if (!own.configured)
    return broken(
      provider === 'local' ? (local.problem ?? 'It is not ready.') : 'You are not signed in.',
    )
  // What it really did last says more than the test question of the sign-in, which may be old.
  const { lastCall } = own
  if (lastCall?.error && lastCall.failures > 1)
    return broken(`Its last ${lastCall.failures} answers failed: ${lastCall.error}`)
  if (lastCall && !lastCall.error)
    return working(`Its last answer came ${agoOf((now() - lastCall.at) / MINUTE)}.`)
  const { check } = signIns[provider]
  if (check === null || check === 'testing')
    return tooEarly('Its test question is not answered yet.')
  if (!check.ok) return broken(check.detail)
  // One slow answer is no news. The next one shows whether it is more than that.
  return lastCall ? tooEarly(`Its last answer failed: ${lastCall.error}`) : working(check.detail)
}

/** One real trade from the database, held against what Analytics counts. */
async function followOneTrade({ store, analytics, snapshot }: LiveDeps): Promise<Finding> {
  const saved = await store.newestTrade()
  if (!saved) return tooEarly('No trade has finished yet.')
  const shown = snapshot().trades.find(({ id }) => id === saved.id)
  if (!shown) return broken('The newest trade of the database is missing in the app.')
  if (Math.abs(shown.pnlUsd - saved.pnlUsd) > CENT)
    return broken(`The app shows ${shown.pnlUsd} and the database holds ${saved.pnlUsd}.`)
  if (!saved.hasCosts) return broken('The cost of its buy or its sale was not saved.')
  const report = analytics()
  const counted = report.strategies.reduce((total, { trades }) => total + trades, 0)
  const matches = `${shown.symbol}: the same result in the app and the database, with its costs.`
  if (!isByTheRules(shown))
    return working(`${matches} Analytics leaves it out on purpose: it was not bought by the rules.`)
  if (!counted) return broken('Analytics does not count it.')
  return working(`${matches} Analytics counts ${counted} trades.`)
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

const agoOf = (minutes: number) =>
  minutes < 90
    ? `${Math.round(minutes)} minutes ago`
    : minutes < 2 * DAY_MINUTES
      ? `${Math.round(minutes / 60)} hours ago`
      : `${Math.round(minutes / DAY_MINUTES)} days ago`

/** Whether something is still being collected. That it once was proves nothing about today. */
function isStillFilled(
  { now, awakeSince }: LiveDeps,
  { minutes, limit, text }: { minutes: number | null; limit: number; text: string },
): Finding {
  const hasHadTime = now() - awakeSince() >= CATCH_UP_MS
  if (minutes !== null && minutes <= limit) return working(`${text} Last time ${agoOf(minutes)}.`)
  const last = minutes === null ? 'It never happened yet.' : `Last time ${agoOf(minutes)}.`
  return hasHadTime
    ? broken(last)
    : {
        ...{ status: 'not-enough-data', isCatchingUp: true },
        reason: `${last} It catches up after a start.`,
      }
}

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
        if (!tick) return broken('No price for SOL.')
        const lateMs = deps.now() - tick.at
        return lateMs > OLDEST_LIVE_MS
          ? broken(`The price of SOL is ${Math.round(lateMs / 1_000)} seconds old.`)
          : working(`SOL is $${tick.priceUsd.toFixed(2)}.`)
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
        const { candles, candleCoins, candleMinutes, candlesDue, coinsWaiting } = await filled()
        const text = `${count(candles)} candles of ${candleCoins} histories.`
        // Each is read once a week, so a quiet day is fine while none is late.
        const isQuiet = !candlesDue && coinsWaiting <= MOST_STUCK
        if (candleMinutes !== null && isQuiet)
          return working(`${text} Last time ${agoOf(candleMinutes)}.`)
        return isStillFilled(deps, { minutes: candleMinutes, limit: OLDEST_DAILY_MINUTES, text })
      },
    },
    {
      part: 'Tests of the strategies',
      look: async () => {
        const { tests, testMinutes } = await filled()
        const text = `${count(tests)} results were saved.`
        return isStillFilled(deps, { minutes: testMinutes, limit: OLDEST_DAILY_MINUTES, text })
      },
    },
    {
      part: 'The linked-wallet scanner',
      look: async () => {
        const { coins } = deps.snapshot().marketFeed
        const { bundlerChecks } = await filled()
        // Coins that are only there to look at are never scanned.
        const large = coins.filter(({ status }) => status !== 'small')
        const scanned = large.filter(({ bundledPct }) => bundledPct !== null).length
        if (!large.length) return tooEarly(`${count(bundlerChecks)} scans, but no coin to look at.`)
        return scanned
          ? working(`${scanned} of the ${large.length} coins in the feed are scanned.`)
          : broken('No coin in the feed is scanned.')
      },
    },
    {
      part: 'The wallet tracker',
      look: async () => {
        const wallets = deps.trackedWallets()
        if (!wallets) return tooEarly('No wallet is tracked.')
        const { walletTrades } = await filled()
        const answeredAt = deps.walletsAnsweredAt()
        // A wallet may trade nothing for weeks, so what counts is whether anyone answers about it.
        return isStillFilled(deps, {
          minutes: answeredAt === null ? null : (deps.now() - answeredAt) / MINUTE,
          limit: CATCH_UP_MS / MINUTE,
          text: `${count(walletTrades)} trades of ${wallets} wallets.`,
        })
      },
    },
    { part: 'Claude', look: () => lookAtModel('claude', deps) },
    { part: 'Grok', look: () => lookAtModel('grok', deps) },
    { part: 'ChatGPT', look: () => lookAtModel('openai', deps) },
    { part: 'Gemini', look: () => lookAtModel('gemini', deps) },
    { part: 'The model on this computer', look: () => lookAtModel('local', deps) },
    {
      part: 'What models read first',
      look: () => {
        const text = deps.briefing()
        if (text === null) return tooEarly('There is no coin in the feed to write it for.')
        return text.includes(`The pool trades ${deps.snapshot().pool.strategy}:`)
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

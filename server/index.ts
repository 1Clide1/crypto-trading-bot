import { PAPER_STRATEGIES } from './engine/paperRules.ts'
import { PaperSignals } from './engine/paperChoice.ts'
import { whyNotPaths } from './local/paths.ts'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { json as readJson } from 'node:stream/consumers'
import { z } from 'zod'
import { MIN_MCAP_USD, whyNotBuyable, whyNotShown } from '../shared/coinRules.ts'

import { nameOfLaunchpad } from '../shared/launchpads.ts'
import { LOOK_REASONS, describeLooks } from '../shared/looks.ts'
import type { LookReason } from '../shared/looks.ts'
import type { ExamResult } from '../shared/exams.ts'
import { reportDue, trialFacts } from '../shared/trial.ts'
import { listReports, makeReport, reportFile } from './report.ts'
import { resultsNow } from '../shared/resultVersions.ts'
import { describeMove, nextJudge } from '../shared/modelAdvice.ts'
import type { ModelPair } from '../shared/modelAdvice.ts'
import { DEFAULT_SETTINGS, isByTheRules, isDeskTrade } from '../shared/types.ts'
import type {
  Candidate,
  CoinCounts,
  DeskSnapshot,
  ProviderId,
  Settings,
  StrategyId,
  StrategyInfo,
  Traders,
} from '../shared/types.ts'
import { notProven } from './engine/analytics.ts'
import { engine } from './engine/index.ts'
import { withAdopted } from './engine/strategies.ts'
import { LocalExam } from './localExam.ts'
import { adoptedNow } from './lab.ts'
import { Store } from './store.ts'
import { tradersOf } from './traders.ts'
import { Uptime } from './uptime.ts'
import { databaseConfig, openDatabase } from './db/connect.ts'
import { lookAfterDatabase } from './db/care.ts'
import { APP_DATABASE } from './db/setup.ts'
import { whatWeThinkOf } from './engine/funnel.ts'
import { priceGuard } from './engine/priceGuard.ts'
import { UsageTracker } from './agents/usage.ts'
import { clearGeminiKey, setGeminiKey } from './agents/geminiKey.ts'
import { briefingOf, isBriefingWorse, ownScore } from './agents/briefing.ts'
import { Judges } from './agents/judges.ts'
import { closeClaude } from './agents/claude.ts'
import { closeGrok } from './agents/grok.ts'
import { SignIns } from './agents/signIn.ts'
import {
  alsoFollow,
  fetchCoins,
  findPictures,
  latestCoins,
  picturesOf,
  chartBars,
  screenCoins,
  screenPrices,
} from './coinFeed.ts'
import { launchpadRows } from './launchpadRows.ts'
import { liveParts } from './liveParts.ts'
import { SystemCheck } from './systemCheck.ts'
import { BundlerScans } from './bundlerScans.ts'
import { Charts } from './charts.ts'
import { CandleLog } from './candleLog.ts'
import { CoinLooks } from './coinLooks.ts'
import { EarlyRises } from './earlyRises.ts'
import { Listings } from './listings.ts'
import { ModelTrials } from './modelTrials.ts'
import { MarketWatch } from './marketWatch.ts'
import { stripReader } from './engine/exchanges.ts'
import { Origins } from './origins.ts'
import { PickRecord } from './pickRecord.ts'
import { PriceLog } from './priceLog.ts'
import { Tryouts, bandOf } from './tryouts.ts'
import { Terminal } from './terminal.ts'
import { WalletWatch } from './walletWatch.ts'
import { WalletChannels } from './walletChannels.ts'
import { walletProfit } from '../shared/walletProfit.ts'
import { parseWallets } from '../shared/wallets.ts'
import type { WalletRow } from '../shared/wallets.ts'
import { MOST_SAVED, SavedCoins } from './savedCoins.ts'
import { RANGE_NAMES } from '../shared/chartRanges.ts'
import { modelName } from '../shared/localModels.ts'
import { Locals, OWN_FOLDER } from './local/locals.ts'
import { LiveMarketFeed } from './marketFeed.ts'
import { LiveBroker } from './live/broker.ts'
import { inPlainWords, onLimit } from './engine/http.ts'
import { rangeFor } from './engine/downtime.ts'
import { aboutCostPct } from './engine/fills.ts'
import { usualBuyUsd } from './engine/pool.ts'
import { emptyBelowUsd } from '../shared/playbook.ts'
import { roundTripCostPct } from './live/jupiter.ts'
import { savedKey } from './live/savedKey.ts'
import { openWallet } from './live/wallet.ts'
import { Desk } from './desk.ts'
import { PhoneDoor } from './phone.ts'
import { LEAST_PRIORITY } from '../shared/backtests.ts'
import type { BacktestPage, BacktestRun, HistoryProgress } from '../shared/backtests.ts'
import { forPhone } from '../shared/phone.ts'

/** A scan buys, so it needs newer figures than the screen, whose prices are updated separately. */
const SCAN_AGE_MS = 30_000
/** Open trades need the same source for their own prices, so lists then load less often. */
const SCREEN_AGE_MS = { quiet: 40_000, trading: 75_000 }
const PORT = Number(process.env['PORT'] ?? 4321)
const ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`])
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`])
const built = process.argv.includes('--built')

const clients = new Set<ServerResponse>()
const phones = new Set<ServerResponse>()
const counted = { coins: null as CoinCounts | null }
const screen = { stale: true }
const changed = () => {
  screen.stale = true
}
const databaseSettings = databaseConfig(process.env['DESK_DATABASE'])
if (!databaseSettings) console.warn('database.local.json is missing, so nothing is saved for good.')
const database = databaseSettings && openDatabase(databaseSettings, 'app', APP_DATABASE)
const store = new Store(process.env['DESK_LOCAL'], {
  database,
  strategies: [...engine.strategies, ...PAPER_STRATEGIES],
  needsDatabase: true,
})
await store.open()
/** Changed in place, so the desk and everything that follows coins see the same. */
const inUse: StrategyInfo[] = [...engine.strategies, ...PAPER_STRATEGIES]
/** Takes over what the learning loop proved to be better. Open trades keep the plan they have. */
async function useAdopted(): Promise<StrategyInfo[]> {
  if (!database) return []
  const next = withAdopted(await adoptedNow(database))
  return next.flatMap((info, index) => {
    const isSame = JSON.stringify(inUse[index]!.exit) === JSON.stringify(info.exit)
    inUse[index] = info
    return isSame ? [] : [info]
  })
}
await useAdopted().catch(() => {})
const origins = new Origins({ store })
const earlyRises = new EarlyRises({ store })
const bundlers = new BundlerScans({ store, settings: () => desk.settings })
const listings = new Listings({ store, settings: () => desk.settings })
const marketWatch = new MarketWatch({ store, strip: stripReader() })
const walletWatch = new WalletWatch({
  store,
  settings: () => desk.settings,
  solUsd: () => marketWatch.mood?.watched.find(({ symbol }) => symbol === 'SOL')?.priceUsd ?? null,
  launchpadsOf: async (mints) => {
    const found = new Map(
      origins.fill(await fetchCoins(mints)).map(({ mint, launchpadId }) => [mint, launchpadId]),
    )
    // Every coin made on pump.fun has an address that ends like this, also when no list knows it.
    return new Map(
      mints.map((mint) => [mint, found.get(mint) ?? (mint.endsWith('pump') ? 'pump-fun' : null)]),
    )
  },
})
const MOST_WALLETS = 400
const KEPT_FOR_USER = 100
/** New ones have to prove themselves. A wallet that is known only gets the other source added. */
function addWallets(wallets: { address: string; label: string }[], source: string) {
  for (const { address, label } of wallets) {
    const known = store.wallets().get(address)
    if (known && !known.sources.includes(source))
      store.saveWallet({ ...known, sources: [...known.sources, source] })
    // The user's own list always finds a place.
    const most = source === 'user' ? MOST_WALLETS : MOST_WALLETS - KEPT_FOR_USER
    if (known || store.wallets().size >= most) continue
    store.saveWallet({
      ...{ address, label, sources: [source], status: 'candidate', note: 'Not checked yet' },
      ...{ trades30d: 0, split: {}, addedAt: Date.now(), readTo: 0 },
    })
  }
}
const walletChannels = new WalletChannels({
  store,
  settings: () => desk.settings,
  add: addWallets,
})
const paperSignals = new PaperSignals()
const fill = (coins: Candidate[]): Candidate[] =>
  paperSignals.fill(
    walletWatch.fill(
      marketWatch.fill(listings.fill(bundlers.fill(earlyRises.fill(origins.fill(coins))))),
    ),
    desk.pool.strategy,
    Date.now(),
  )
/** The safety facts of one coin, measured now. */
const enrich: typeof engine.enrich = async (coin, signal) =>
  bundlers.measure(await engine.enrich(coin, signal))
/** Every way a coin gets into the app goes through here, so its launchpad is always filled in. */
const market = {
  universe: async () => fill(await latestCoins(SCAN_AGE_MS)),
  screen: async () =>
    fill(await screenCoins(SCREEN_AGE_MS[desk.positions.length ? 'trading' : 'quiet'])),
  byMint: async (mints: string[]) => fill(await fetchCoins(mints)),
}
const met = { mints: [] as string[], at: 0 }
// What tracked wallets buy comes first, because only so many can be followed.
alsoFollow(() => [...new Set([...walletWatch.popular, ...met.mints])])
/** Which coins stay in the feed after they left the lists. Prices are saved once a minute. */
async function refreshMet() {
  if (Date.now() - met.at < 5 * 60_000 || !store.health.isUp) return
  met.at = Date.now()
  met.mints = await store.coinsWorthFollowing(Date.now() - 14 * 24 * 60 * 60_000)
}
const usage = new UsageTracker(store)
const exams = { all: [] as ExamResult[], readAt: 0 }
/** Read again now and then, because an exam runs in a process of its own. */
async function readExams() {
  if (Date.now() - exams.readAt < 5 * 60_000) return
  const all = await store.examResults()
  Object.assign(exams, { all, readAt: Date.now() })
}
const locals: Locals = new Locals({
  settings: () => desk.settings,
  scores: () => trials.scores,
  exams: () => exams.all,
  onChange: changed,
  choose: (localModel) => {
    desk.updateSettings({ ...desk.settings, localModel })
    if (localModel)
      desk.say(
        'desk',
        'info',
        `${modelName(localModel)} does best on this computer, so it works from now on.`,
      )
  },
})
const judges = new Judges(
  usage,
  { local: (request) => locals.ask(request) },
  {
    ...{ seats: () => locals.seats, rivals: () => locals.rivals },
    mayDo: (job) => locals.mayDo(job),
  },
)
judges.onActivity = changed
const localExam = new LocalExam({
  chosen: () => {
    const { localModel, providers } = desk.settings
    return providers.local && localModel && usage.isConfigured('local')
      ? { id: localModel, seats: locals.seats }
      : null
  },
  results: () => (exams.readAt ? exams.all : null),
  ask: async (request) => {
    const at = Date.now()
    const call = { model: request.model, job: 'test' as const }
    try {
      const reply = await locals.ask(request)
      usage.record('local', { ...reply, ...call, latencyMs: Date.now() - at })
      return reply
    } catch (failure) {
      const error = (failure as Error).message.slice(0, 240)
      // Not the last word about the model that works: an exam is meant to find its limits.
      usage.record('local', { ...call, job: 'trial', tokens: 0, latencyMs: Date.now() - at, error })
      throw failure
    }
  },
  save: async (result) => {
    await store.saveExam('local', result)
    exams.all = await store.examResults()
  },
  isFree: () => judges.activity.every(({ thinkingAbout }) => !thinkingAbout.length),
})
const charts = new Charts({
  read: chartBars,
  next: () =>
    marketFeed.current.coins.flatMap(({ mint, status }) => {
      const pool = marketFeed.candidateOf(mint)?.pairAddress ?? null
      return status === 'small' || status === 'done' ? [] : [{ mint, pool }]
    }),
})
const saved = new SavedCoins({
  settings: () => desk.settings,
  save: (savedCoins) => desk.updateSettings({ ...desk.settings, savedCoins }),
  byMint: (mints) => market.byMint(mints),
  isNeeded: () => clients.size > 0,
  onChange: changed,
})
const terminal: Terminal = new Terminal({
  // Agents only work with coins they could buy. The small ones are for the user to see.
  rows: () => marketFeed.current.coins.filter(({ status }) => status !== 'small'),
  coin: async (mint) => {
    const [coin] = await market.byMint([mint])
    const isHeld = desk.positions.some((position) => position.mint === mint)
    // The user may keep looking at what was saved. Buying it still needs every check.
    if (!coin || (!isHeld && !saved.has(mint) && whyNotShown(coin, desk.settings))) return null
    return enrich(coin)
  },
  bars: (mint, pool, range) => charts.load(mint, pool, true, range),
  known: (mint, range) => {
    const details = marketFeed.candidateOf(mint)
    return details && { details, bars: charts.ready(mint, range) ?? [] }
  },
  reasonOf: (coin) => whatWeThinkOf(coin, desk.settings, Date.now()),
  chanceOf: (reason) => describeLooks(looks.results.find((result) => result.reason === reason)),
  mayAct: () => desk.control === 'agents',
  // A page that opens does not wait for the next regular update.
  onChange: () => {
    changed()
    setImmediate(sendUpdate)
  },
})
const live = new LiveBroker({
  store,
  maxSlippagePct: () => desk.settings.maxSlippagePct,
  openPaperIds: () => desk.positions.map((position) => position.id),
  announce: (good, text) => desk.say('broker', good ? 'good' : 'bad', text),
  mayNotCopy: ({ mint, launchpadId, entryMcapUsd }) =>
    whyNotBuyable(
      {
        launchpadId: launchpadId ?? null,
        mcapUsd: entryMcapUsd ?? 0,
        // The paper buy already needed an answer. Only a later one can change that.
        earlyRise: store.earlyRises().get(mint)?.verdict ?? 'old',
      },
      desk.settings,
    ),
  notProven: (strategy) => notProven(desk.analytics().readiness, strategy),
  onChange: changed,
})
const tryouts: Tryouts = new Tryouts({
  engine: { ...engine, strategies: inUse },
  store,
  // The desk asks for results while it is being made, so its own settings do not exist yet.
  settings: () => store.settings(),
  bundledPct: async (coin) => (await enrich(coin)).bundledPct,
})
/** What the desk has measured itself, for the model that is asked about this coin. */
function briefingFor(coin: Candidate, { pct, trades, limitPct }: DeskSnapshot['failure']) {
  return (_provider: ProviderId, model: string): string => {
    const { launchpads, bundles } = tryouts.origins
    const pad = coin.launchpadId === null ? 'unknown' : nameOfLaunchpad(coin.launchpadId)
    const band = bandOf(coin.bundledPct)
    const reason = whatWeThinkOf(coin, desk.settings, Date.now())
    const lookFor = (wanted: LookReason) => looks.results.find((look) => look.reason === wanted)
    return briefingOf({
      pool: { ...{ strategy: desk.pool.strategy, failedPct: pct, trades, limitPct } },
      strategies: tryouts.record,
      groups: [
        { name: `Coins from ${pad}`, record: launchpads.find(({ label }) => label === pad) },
        {
          name: `Coins with ${band} held by linked wallets`,
          record: bundles.find(({ label }) => label === band),
        },
      ],
      looks: [
        ...(reason
          ? [{ name: `Like this one: ${LOOK_REASONS[reason].label}`, result: lookFor(reason) }]
          : []),
        { name: 'Bought by tracked traders', result: lookFor('wallets') },
      ],
      own: ownScore(trials.scores, model),
    })
  }
}
const desk: Desk = new Desk({
  paperSignals,
  whyWait: () => whyTestsFirst(),
  live,
  tryouts,
  costPct: roundTripCostPct,
  compare: (...question) => judges.compare(...question),
  isBriefingUsed: () => !isBriefingWorse(trials.briefing),
  briefing: briefingFor,
  terminal,
  engine: { ...engine, strategies: inUse, fetchUniverse: market.universe, enrich },
  store,
  usage,
  judges,
  coins: { byMint: market.byMint },
  mood: () => marketWatch.mood,
  barsSince: async ({ mint, pairAddress }, from) => {
    const bars = await chartBars(mint, pairAddress, true, rangeFor(Date.now() - from))
    return bars.length
      ? bars.map(({ time, open, high, low, close }) => ({
          ...{ t: time, o: open, h: high, l: low, c: close, v: null },
        }))
      : null
  },
  onRejected: (rejection) => looks.turnedDown(rejection),
  onChange: changed,
})
const signIns = new SignIns({
  local: () => locals.isReady(),
  usage,
  judges,
  settings: () => desk.settings,
  onChange: changed,
  announce: (provider, good, text) => desk.say(provider, good ? 'good' : 'warn', text),
})
const picks = new PickRecord({
  store,
  prices: (mints) => engine.fetchPrices(mints),
  costPct: () => {
    const { feePct, fixedFeeUsd } = desk.settings
    const tradeUsd = usualBuyUsd(desk.settings)
    return 2 * (feePct + (fixedFeeUsd / tradeUsd) * 100)
  },
})
const marketFeed: LiveMarketFeed = new LiveMarketFeed({
  coins: market.screen,
  prices: screenPrices,
  chosen: () => new Set(tryouts.mints.filter((mint) => tryouts.wasPicked(mint))),
  rank: (coins, excluded) => desk.rank(coins, excluded),
  aboutCostPct: (coin) => aboutCostPct(coin, usualBuyUsd(desk.settings), desk.settings),
  onRanked: (ranked) => {
    picks.note(ranked)
    desk.onFeed(ranked)
  },
  isNeeded: () => clients.size > 0 || desk.running,
  onChange: changed,
})
/** Moves the judging to another size of Claude once the results prove that it is worth it. */
function chooseJudge(pairs: ModelPair[]) {
  const { claudeJudgeAuto, claudeJudgeModel: now } = desk.settings
  const next = claudeJudgeAuto ? nextJudge(now, pairs) : now
  if (next === now) return
  desk.updateSettings({ ...desk.settings, claudeJudgeModel: next })
  desk.say('desk', 'info', describeMove(now, next))
}
const candleLog = new CandleLog({ store })
const looks = new CoinLooks({ store, settings: () => desk.settings })
const trials = new ModelTrials({
  store,
  looks,
  coins: () =>
    marketFeed.current.coins.flatMap(({ mint, status }) => {
      const coin = marketFeed.candidateOf(mint)
      return coin ? [{ coin, status }] : []
    }),
  ask: (coin, onAsked) => desk.compareModels(coin, onAsked),
  onPairs: chooseJudge,
  exam: {
    models: () => (usage.routing(desk.settings).active.includes('local') ? locals.candidates : []),
    ask: (model, prompt) => judges.answerLater(model, prompt),
    isFree: () => judges.activity.every(({ thinkingAbout }) => !thinkingAbout.length),
    done: () => locals.prepare(),
  },
  isOn: () => desk.running,
})
const priceLog = new PriceLog({
  store,
  settings: () => desk.settings,
  coins: async () => {
    const coins = await market.screen()
    looks.note(coins)
    return coins
  },
  alsoFollow: () => looks.following,
  lookUp: market.byMint,
})
const pads = { rows: launchpadRows([], [], desk.settings), coins: [] as Candidate[], at: 0 }
/** The Launchpads tab changes slowly, so it is worked out now and then instead of on every update. */
async function refreshLaunchpads() {
  // Until the settings are read, a new launchpad cannot be told from a known one.
  if (Date.now() - pads.at < 10_000 || !store.knowsBalances) return
  pads.at = Date.now()
  if (clients.size || desk.running) pads.coins = await market.screen()
  pads.rows = launchpadRows(pads.coins, tryouts.origins.launchpads, desk.settings)
  for (const { id, name } of pads.rows) {
    if (!id.startsWith('new:') || id in desk.settings.launchpads) continue
    desk.setLaunchpad(id, 'off')
    desk.say(
      'desk',
      'warn',
      `Jupiter reports a new launchpad: ${name}. It is off until you change it.`,
    )
  }
}
const lastLook = { at: 0 }
function lookForPictures() {
  if (Date.now() - lastLook.at < 60_000) return
  lastLook.at = Date.now()
  void findPictures(namedOn(desk.snapshot())).catch(() => {})
}
const { version } = z
  .object({ version: z.string() })
  .parse(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')))
const nameOfStrategy = (id: StrategyId) =>
  engine.strategies.find((strategy) => strategy.id === id)?.name ?? id
const kept = { at: 0 }
/** Once a day, so later it shows whether a newer version did better. */
async function keepResults() {
  const now = Date.now()
  if (now - kept.at < 24 * 60 * 60_000 || !store.hasReadHistory || !store.health.isUp) return
  kept.at = now
  const groups = resultsNow(tryouts.record, tryouts.origins, nameOfStrategy)
  await store.saveVersion({ version, at: now, groups }).catch(() => {
    // The database was away. Tried again in an hour.
    kept.at = now - 23 * 60 * 60_000
  })
}
const compared = { at: 0, traders: null as Traders | null }
/** Worked out again every few minutes, because it draws thousands of times. */
function tradersNow(): Traders {
  const now = Date.now()
  if (compared.traders && now - compared.at < 5 * 60_000) return compared.traders
  const traders = tradersOf(tryouts.inUse, tryouts.everything, store.decisions(), desk.settings)
  Object.assign(compared, { at: now, traders })
  return traders
}
const report = { isBusy: false, triedAt: 0 }
async function writeReport(): Promise<void> {
  const { trialStartedAt: startedAt } = desk.settings
  if (startedAt === null) throw new Error('Start the trial first.')
  if (report.isBusy) throw new Error('A report is being written already.')
  report.isBusy = true
  try {
    const until = Date.now()
    const trades = store.trades()
    const trial = trialFacts({ startedAt, until }, trades, desk.snapshot().pools, {
      uptimePct: await store.uptimePct(startedAt, until),
      open: desk.positions.map((position) => ({
        ...position,
        worthUsd: engine.liquidationValue(position, desk.settings),
      })),
    })
    await makeReport({
      ...{ trial, version, groups: resultsNow(tryouts.record, tryouts.origins, nameOfStrategy) },
      trades: trades.filter((trade) => isDeskTrade(trade) && trade.openedAt >= startedAt),
      changes: await store.improvements(),
    })
  } finally {
    report.isBusy = false
  }
}
/** After each week of the trial, and every week from then on. */
async function writeDueReport() {
  const now = Date.now()
  const due = reportDue(desk.settings.trialStartedAt, now)
  if (due === null || report.isBusy || now - report.triedAt < 60 * 60_000) return
  report.triedAt = now
  const since = desk.settings.trialStartedAt! + due * 24 * 60 * 60_000
  if ((await listReports()).some(({ at }) => at >= since)) return
  try {
    await writeReport()
  } catch (failure) {
    const why = failure instanceof Error ? failure.message : 'Unknown reason.'
    return desk.say('desk', 'warn', `The report of day ${due} has no PDF. ${why}`)
  }
  desk.say('desk', 'info', `The report of day ${due} is ready. See Settings, Analytics.`)
}
const systemCheck: SystemCheck = new SystemCheck({
  live: () =>
    liveParts(
      {
        now: Date.now,
        snapshot,
        isFeedNeeded: () => clients.size > 0 || desk.running,
        prices: (mints) => engine.fetchPrices(mints),
        store,
        briefing: () => {
          const [first] = marketFeed.current.coins
          const coin = first && marketFeed.candidateOf(first.mint)
          return coin ? briefingFor(coin, desk.snapshot().failure)('claude', 'sonnet') : null
        },
        analytics: () => desk.analytics(),
        walletsAnsweredAt: () => walletWatch.answeredAt,
        awakeSince: () => systemCheck.awakeSince,
        trackedWallets: () =>
          [...store.wallets().values()].filter(({ status }) => status === 'on').length,
      },
      () => store.trades().filter(isByTheRules),
    ),
  save: (checked) => store.saveCheck(checked),
  announce: (isGood, text) => desk.say('desk', isGood ? 'good' : 'bad', text),
  onChange: changed,
})
const lastHealth = { isUp: store.health.isUp }
/** Says once when the database goes away or comes back, and takes in what was missed. */
function onStoreChange() {
  const { isUp, problem } = store.health
  changed()
  if (isUp === lastHealth.isUp) return
  lastHealth.isUp = isUp
  if (isUp) {
    desk.readHistory()
    tryouts.readHistory()
    picks.readHistory()
    live.readHistory()
    if (!live.state.address) void connectSavedWallet()
  }
  desk.say(
    'desk',
    isUp ? 'good' : 'bad',
    isUp
      ? 'The database is back. Everything that was waiting is saved.'
      : `The database is away (${problem}). Stops keep working; nothing new is bought.`,
  )
}
const asked = { lookedAt: 0 }
/** Once a day a model may suggest how to sell better. Only for strategies whose tests show something. */
async function askForIdeas() {
  const now = Date.now()
  if (now - asked.lookedAt < 60 * 60_000 || !database || !store.health.isUp || !desk.running) return
  asked.lookedAt = now
  const before = await store.modelIdeas()
  if (before && now - before.at < 24 * 60 * 60_000) return
  const tests = await store.testResults()
  const known = new Set(tests.filter(({ trades }) => trades > 0).map(({ strategy }) => strategy))
  const infos = (await store.labInfos()).filter(({ name }) => known.has(name))
  if (!infos.length) return
  const ideas = await judges.suggestExits(infos, tests, desk.settings)
  if (ideas) await store.saveIdeas(ideas, now)
}
const TESTS_AGAIN_MS = 6 * 60 * 60_000
const TESTS_AGAIN_COINS = 25
const backtests = {
  appliedAt: null as number | null,
  state: 'waiting' as BacktestPage['state'],
  last: null as BacktestRun | null,
  startedAt: 0,
  run: null as ChildProcess | null,
  history: null as HistoryProgress | null,
  /** How many coins had a history at the last round. */
  tested: null as number | null,
}
const countHistory = async () => {
  backtests.history = await store.historyProgress().catch(() => backtests.history)
  if (backtests.history && backtests.tested === null)
    backtests.tested = backtests.history.kept.read + backtests.history.filtered.read
}
setInterval(() => void countHistory(), 60_000)
setTimeout(() => void countHistory(), 3_000)
onLimit.tell = (host, askAgainAt) =>
  void store.saveLimit(host, Date.now(), askAgainAt).catch(() => {})
/** Before anything is bought on paper, every strategy is tested on every coin that was found. */
async function backtestAll() {
  const now = Date.now()
  if (backtests.run || !database || !store.health.isUp) return
  const { history, tested } = backtests
  const read = history ? history.kept.read + history.filtered.read : 0
  // New history can change the answer, so there is no reason to wait for the usual time then.
  const hasMore = tested !== null && read - tested >= TESTS_AGAIN_COINS
  const waitMs = hasMore ? TESTS_AGAIN_MS / 12 : TESTS_AGAIN_MS
  if (
    backtests.startedAt &&
    now - backtests.startedAt < (backtests.last?.trades ? waitMs : 10 * 60_000)
  )
    return
  backtests.tested = history ? read : null
  backtests.startedAt = now
  backtests.state = 'running'
  backtests.last = (await store.backtestRun().catch(() => null)) ?? backtests.last
  backtests.run = spawn(process.execPath, ['server/backtests.ts'], {
    ...{ stdio: 'ignore', windowsHide: true },
  })
  const ended = async (isGood: boolean) => {
    backtests.run = null
    backtests.last = (await store.backtestRun().catch(() => null)) ?? backtests.last
    backtests.state = isGood ? 'done' : 'failed'
    const { last } = backtests
    if (isGood && last)
      desk.say(
        ...(['desk', 'good'] as const),
        `Backtests done: ${last.trades.toLocaleString('en-US')} trades on ${last.coins} coins.`,
      )
    else
      desk.say(
        'desk',
        'warn',
        last
          ? 'The backtests did not finish. The last saved results are used.'
          : 'No saved backtests yet. New paper buys wait. Stops keep working.',
      )
  }
  backtests.run.on('error', () => void ended(false))
  backtests.run.on('close', (code) => void ended(code === 0))
}
const whyTestsFirst = (): string | null => {
  if (!backtests.last) return 'Waiting for the first saved backtests. Stops keep working.'
  if (backtests.appliedAt !== backtests.last.at)
    return 'Waiting for usable day results and the paper balance. Stops keep working.'
  return null
}
setInterval(() => {
  const { last } = backtests
  if (last && last.at !== backtests.appliedAt && desk.useBacktests(last))
    backtests.appliedAt = last.at
  void backtestAll()
}, 5_000)
/** Coins the feed shows and rates high enough. Those it filters out never get here. */
const listForTests = () =>
  store
    .listForTests(
      marketFeed.current.coins
        .filter(({ priority }) => priority >= LEAST_PRIORITY)
        .map(({ mint, symbol, priority }) => ({ mint, symbol, priority })),
    )
    .catch(() => {})
const countCoins = async () => {
  counted.coins = await store.coinCounts().catch(() => counted.coins)
  changed()
}
setInterval(() => void listForTests().then(countCoins), 60_000)
setTimeout(() => void countCoins(), 5_000)

/**
 * Every strategy is tested again once a day. In a process of its own, because it calculates for a
 * while and a stop-loss must never wait for that.
 */
const lab = { lookedAt: 0, run: null as ChildProcess | null }
async function testStrategies() {
  const now = Date.now()
  const isTime = now - lab.lookedAt >= 10 * 60_000 && now - startedAt >= 10 * 60_000
  if (!isTime || lab.run || !database || !store.health.isUp) return
  lab.lookedAt = now
  // Saved with the results, so starting the app again does not start the tests again.
  const testedAt = await store.strategiesTestedAt()
  if (testedAt !== null && now - testedAt < 24 * 60 * 60_000) return
  // It is left to finish when the app closes: a blind test has only one try.
  lab.run = spawn(process.execPath, ['server/lab.ts'], { stdio: 'ignore', windowsHide: true })
  lab.run.on('error', () => (lab.run = null))
  lab.run.on('close', (code) => {
    lab.run = null
    void useAdopted().then(
      (changes) => {
        for (const { name, changed } of changes)
          desk.say(
            ...(['desk', 'info'] as const),
            changed
              ? `${name} sells in a new way from now on. ${changed.why}`
              : `${name} sells as it did before again.`,
          )
      },
      () => {},
    )
    // A run that fails again and again must not keep the computer busy.
    if (code) lab.lookedAt = Date.now() + 50 * 60_000
    if (code) desk.say('desk', 'warn', 'The daily test of the strategies did not finish.')
  })
}
const MINUTE = 60_000
const startedAt = Date.now()
const uptime = new Uptime((from, to, why) => store.saveUptime(from, to, why), startedAt)
setInterval(() => uptime.seen(Date.now()), MINUTE)

const refusedAt = new Map<string, number>()
/** One note per coin in ten minutes is enough to see what a source got wrong. */
priceGuard.onRefused = (tick, last) => {
  if (Date.now() - (refusedAt.get(tick.mint) ?? 0) < 10 * MINUTE) return
  refusedAt.set(tick.mint, Date.now())
  store.reportIssue('prices', 'A sudden price that nothing confirmed was not used.', {
    ...tick,
    lastPriceUsd: last,
  })
}

const care: { day: string; isBusy: boolean } = { day: '', isBusy: false }
/** Once a day, and at the first start of a day. */
async function lookAfterRecords() {
  const today = new Date().toDateString()
  if (!database || !store.health.isUp) return
  if (care.isBusy || care.day === today) return
  care.isBusy = true
  try {
    const { mismatches, madeUp, purged, problem } = await lookAfterDatabase(
      database,
      databaseSettings,
      APP_DATABASE,
    )
    care.day = today
    for (const { name, cashUsd, expectedUsd } of mismatches) {
      const reason = `The ${name} balance holds $${cashUsd.toFixed(2)}, but its trades add up to $${expectedUsd.toFixed(2)}.`
      store.reportIssue('balances', reason)
      desk.say('desk', 'bad', reason)
    }
    if (purged.length) {
      const reason = `Removed because it is wrong: ${purged.join(', ')}. Today's backup still has it.`
      store.reportIssue('database', reason)
      desk.say('desk', 'info', reason)
    }
    if (madeUp.length) {
      const reason = `The database holds records that cannot be real: ${madeUp.join(', ')}.`
      store.reportIssue('database', reason)
      desk.say('desk', 'bad', reason)
    }
    if (problem) desk.say('desk', 'bad', `Today's backup did not work. ${problem}`)
    else desk.say('desk', 'good', 'Balances checked. Backup saved and tested.')
  } finally {
    care.isBusy = false
  }
}
setInterval(() => void lookAfterRecords(), MINUTE)

store.onChange = onStoreChange
if (database && !store.health.isUp)
  desk.say('desk', 'bad', `The database is away (${store.health.problem}). Nothing new is bought.`)
/** Connects the wallet from .env. Real money stays off until the user turns it on. */
async function connectSavedWallet() {
  const key = savedKey(process.env['DESK_ENV'] ?? '.env')
  if (!key) return
  try {
    await live.connect(await openWallet(key))
    desk.say('broker', 'info', 'Connected the wallet from .env. Real money is off.')
  } catch (error) {
    desk.say('broker', 'warn', `The wallet in .env: ${(error as Error).message}`)
  }
}
void connectSavedWallet()
marketFeed.start()
void signIns.watch()

setInterval(() => {
  desk.startIfReady()
  void desk.pilotTurn()
  void desk.pickTurn()
  // The moving chart is for someone who looks. It shares its source with the price history.
  if (clients.size) void terminal.refreshCoin()
  live.reconcile()
  // Only for someone who may open one. The agents read a coin's figures, not its chart.
  if (clients.size) void charts.work().catch(() => {})
  void bundlers.work().catch(() => {})
  void listings.work().catch(() => {})
  void origins.work().catch(() => {})
  void earlyRises.work().catch(() => {})
  void testStrategies().catch(() => {})
  void refreshMet().catch(() => {})
  void looks.work().catch(() => {})
  void trials.work().catch(() => {})
  void walletWatch.work().catch(() => {})
  void walletChannels.work().catch(() => {})
  if (clients.size) lookForPictures()
  void saved.work().catch(() => {})
  void systemCheck.work().catch(() => {})
  void keepResults().catch(() => {})
  void askForIdeas().catch(() => {})
  void readExams().catch(() => {})
  void localExam.work().catch(() => {})
  void writeDueReport().catch(() => {})
  void marketWatch.work().catch(() => {})
  void paperSignals
    .work(
      desk.pool.strategy,
      marketFeed.current.coins.filter((row) => row.status !== 'small').map((row) => row.mint),
      desk.positions,
      Date.now(),
    )
    .catch(() => {})
  void candleLog.work().catch(() => {})
  void priceLog.work().catch(() => {})
  void refreshLaunchpads().catch(() => {})
  void picks.check()
}, 1000)

// An unexpected background error must not stop the price checks on open trades.
process.on('unhandledRejection', (cause) => {
  console.error(cause)
  desk.say('desk', 'bad', `Something went wrong in the background: ${(cause as Error).message}`)
})

const num = (min: number, max: number) => z.number().min(min).max(max)
const model = z.string().regex(/^[\w.-]{2,60}$/)
const access = z.enum(['off', 'test', 'full'])
const MOST_FOLDERS = 5
const mintSchema = z
  .string()
  .regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'That is not a Solana token address.')
const savedCoin = z.object({
  mint: mintSchema,
  symbol: z.string().max(60),
  name: z.string().max(120),
})
const settingsSchema: z.ZodType<Settings> = z
  .object({
    autoStart: z.boolean(),
    hasSeenGuide: z.boolean(),
    trialStartedAt: z.number().int().positive().nullable(),
    agentTuning: z.boolean(),
    practiceBuys: z.boolean(),
    trader: z.enum(['bot', 'ai']),
    agentPilot: z.boolean(),
    pilotSeconds: num(10, 300),
    providers: z
      .object({
        ...{ claude: z.boolean(), grok: z.boolean() },
        ...{
          openai: z.boolean().default(false),
          gemini: z.boolean().default(false),
          local: z.boolean().default(false),
        },
      })
      .refine((on) => Object.values(on).some(Boolean), 'Keep at least one model switched on.'),
    poolStartUsd: num(40, 1_000_000),
    riskPerTradePct: num(0.1, 3),
    maxCoinPct: num(10, 25),
    maxOpenCoins: z.number().int().min(1).max(5),
    dailyLossLimitPct: num(1, 20),
    hardStopPct: num(2, 10),
    launchpads: z.record(z.string(), access),
    minMcapUsd: num(MIN_MCAP_USD, 1e10),
    maxMcapUsd: num(2 * MIN_MCAP_USD, 1e12),
    minLiquidityUsd: num(10_000, 1e9),
    maxTopHoldersPct: num(5, 100),
    maxBundledPct: num(1, 100),
    minScore: num(0, 100),
    minConfidence: num(0.5, 0.95),
    scanSeconds: num(30, 900),
    agentsPerProvider: z.number().int().min(0).max(3),
    claudeModel: model,
    claudeJudgeModel: model,
    claudeJudgeAuto: z.boolean(),
    grokModel: model,
    chatGptModel: model,
    geminiModel: model,
    // Whether they are there is checked when they change, in whyNotPaths.
    localEngine: z.string().max(400),
    localFolders: z.array(z.string().max(400)).max(MOST_FOLDERS),
    localModel: z.string().max(200).nullable(),
    localModelAuto: z.boolean(),
    savedCoins: z.array(savedCoin).max(MOST_SAVED),
    walletChannels: z
      .array(z.string().regex(/^\w{4,40}$/, 'That is not the name of a Telegram channel.'))
      .max(5),
    maxSlippagePct: num(0.1, 3),
    usageWarnPct: num(10, 97),
    usageStopPct: num(20, 98),
    grokDailyTokenBudget: num(10_000, 1e10),
    feePct: num(0, 10),
    fixedFeeUsd: num(0, 20),
  })
  .refine(
    (settings) => settings.usageWarnPct < settings.usageStopPct,
    'The warning level must be below the stop level.',
  )
  .refine(
    (settings) => settings.poolStartUsd >= 2 * emptyBelowUsd(settings),
    'A pool that small would be empty too soon. Start with more, or allow more in one coin.',
  )
  .refine(
    (settings) => settings.minMcapUsd < settings.maxMcapUsd,
    'Minimum market cap must be below the maximum.',
  )

type Named = Pick<ReturnType<Desk['snapshot']>, 'positions' | 'trades' | 'decisions' | 'rejections'>
const namedOn = ({ positions, trades, decisions, rejections }: Named) => [
  ...new Set([positions, trades, decisions, rejections].flat().map(({ mint }) => mint)),
]
const snapshot = (): DeskSnapshot => {
  const own = desk.snapshot()
  return { ...own, viewOnly: false, pictures: picturesOf(namedOn(own)), ...others() }
}
const others = () => ({
  marketFeed: marketFeed.current,
  pickResults: picks.results,
  lookResults: looks.results,
  traders: tradersNow(),
  mood: marketWatch.display,
  trialScores: trials.scores,
  briefing: { score: trials.briefing, isUsed: !isBriefingWorse(trials.briefing) },
  saved: saved.rows,
  database: store.health,
  coinCounts: counted.coins,
  launchpads: pads.rows,
  terminal: terminal.state,
  live: live.state,
  systemCheck: systemCheck.state,
  signIns: signIns.state,
  local: locals.state,
})
const provider = z.enum(['claude', 'grok', 'openai', 'gemini', 'local'])
const limitsSchema = z.object({
  strategy: z.enum(['scalp', 'pullback', 'runner', 'rebound']),
  tradeUsd: num(1, 100),
  maxLossUsd: num(1, 500),
})
const terminalSchema = z.object({
  action: z.enum(['feed', 'open']),
  target: z.string().max(60),
})
type Body = Record<string, unknown>

const actions: Record<string, (body: Body) => unknown> = {
  'live/connect': async (body) => {
    await live.connect(await openWallet(z.string().max(500).parse(body['secret'])))
  },
  'live/disconnect': () => live.disconnect(),
  'live/enable': ({ confirmation, ...limits }) =>
    live.enable(limitsSchema.parse(limits), z.string().parse(confirmation)),
  'live/test': ({ confirmation }) => live.testTrade(z.string().max(50).parse(confirmation)),
  'live/disable': () => live.disable(),
  'live/sell': () => live.sellAll(),
  'terminal/act': async (body) => {
    const { action, target } = terminalSchema.parse(body)
    if (desk.running && desk.control === 'agents') throw new Error('Press Take over first.')
    if (action === 'feed') terminal.showFeed()
    else if (!(await terminal.showCoin(target))) throw new Error('No data for that coin.')
  },
  'desk/take-over': () => desk.takeOver(),
  'desk/hand-back': () => desk.handBack(),
  'desk/reset-tuning': () => desk.resetTuning(),
  'desk/study': (body) =>
    desk.setStudy(body['mint'] === null ? null : mintSchema.parse(body['mint'])),
  'desk/start': () => desk.start(),
  'desk/stop': () => {
    desk.stoppedByUser = true
    desk.stop()
  },
  'desk/kill': () => {
    desk.stoppedByUser = true
    live.disable()
    desk.kill()
  },
  'desk/close': (body) => desk.closeOne(String(body['id'])),
  'desk/buy': (body) => {
    const { mint, seenPriceUsd } = z
      .object({ mint: mintSchema, seenPriceUsd: z.number().positive() })
      .parse(body)
    return desk.buyAsUser(mint, seenPriceUsd)
  },
  // Looking and saving change nothing the agents do, so they need no taking over.
  'coin/save': (body) => {
    const { isSaved, ...coin } = savedCoin.extend({ isSaved: z.boolean() }).parse(body)
    saved.set(coin, isSaved)
  },
  'coin/range': (body) => terminal.showRange(z.enum(RANGE_NAMES).parse(body['range'])),
  'desk/reset': () => desk.resetPaper(),
  // It only looks, and its made-up trades have a memory of their own.
  'system/check': () => systemCheck.run(),
  'report/make': () => writeReport(),
  // The switches have their own action, so no other setting can carry them along.
  settings: async (body) => {
    const next = settingsSchema.parse({
      ...DEFAULT_SETTINGS,
      ...desk.settings,
      ...body,
      // Who names a size wants that one, whatever the results say.
      ...('claudeJudgeModel' in body ? { claudeJudgeAuto: false } : {}),
      launchpads: desk.settings.launchpads,
      // Chosen by its own action, which refuses a model that is not good enough.
      localModel: desk.settings.localModel,
      localModelAuto: desk.settings.localModelAuto,
      savedCoins: desk.settings.savedCoins,
    })
    const problem = whyNotPaths(desk.settings, next)
    if (problem) throw new Error(problem)
    desk.updateSettings(next)
    if ('localFolders' in body) await locals.look(true)
  },
  'launchpads/access': (body) => {
    const change = z.object({ id: z.string().max(60), access }).parse(body)
    if (!pads.rows.some(({ id }) => id === change.id))
      throw new Error('That launchpad is not known.')
    desk.setLaunchpad(change.id, change.access)
    pads.at = 0
    pads.rows = launchpadRows(pads.coins, tryouts.origins.launchpads, desk.settings)
    const isShown = (coin: Pick<Candidate, 'launchpadId' | 'mcapUsd' | 'earlyRise'>) =>
      whyNotShown(coin, desk.settings) === null
    marketFeed.show(isShown)
    const open = terminal.state.coin?.details
    const isHeld = desk.positions.some(({ mint }) => mint === open?.mint)
    if (open && !isHeld && !isShown(open)) terminal.showFeed()
    void marketFeed.refresh()
  },
  'local/choose': (body) => {
    const id = z.string().max(200).nullable().parse(body['id'])
    if (id === null) {
      desk.updateSettings({ ...desk.settings, localModelAuto: true })
      return locals.look(true)
    }
    locals.check(id)
    desk.updateSettings({ ...desk.settings, localModel: id, localModelAuto: false })
    void signIns.refresh()
  },
  'local/download': (body) => {
    const { repo, file } = z
      .object({ repo: z.string().max(200), file: z.string().max(300) })
      .parse(body)
    return locals.download(repo, file)
  },
  'local/cancel': () => locals.downloads.cancel(),
  'wallets/add': (body) => {
    const { wallets, skipped } = parseWallets(z.string().max(200_000).parse(body['list']))
    if (!wallets.length) throw new Error('There is no Solana address in that text.')
    const known = wallets.filter(({ address }) => store.wallets().has(address)).length
    if (store.wallets().size + wallets.length - known > MOST_WALLETS)
      throw new Error(`At most ${MOST_WALLETS} wallets can be followed for free.`)
    addWallets(wallets, 'user')
    return { added: wallets.length - known, known, skipped }
  },
  'wallets/switch': (body) => {
    const { address, isOn } = z
      .object({ address: z.string().max(50), isOn: z.boolean() })
      .parse(body)
    const wallet = store.wallets().get(address)
    if (!wallet) throw new Error('That wallet is not on the list.')
    const note = isOn ? 'Being checked again' : 'You switched it off'
    store.saveWallet({ ...wallet, status: isOn ? 'candidate' : 'off', note })
  },
  'local/delete': async (body) => {
    const id = z.string().max(200).parse(body['id'])
    await locals.remove(id)
    if (desk.settings.localModel === id) desk.updateSettings({ ...desk.settings, localModel: null })
    void signIns.refresh()
  },
  'local/move': async (body) => {
    const { id, folder } = z
      .object({ id: z.string().max(200), folder: z.string().trim().min(3).max(400) })
      .parse(body)
    const { localFolders } = desk.settings
    const isKnown = [OWN_FOLDER, ...localFolders].some(
      (known) => known.toLowerCase() === folder.toLowerCase(),
    )
    if (!isKnown && localFolders.length >= MOST_FOLDERS)
      throw new Error(`The app looks at ${MOST_FOLDERS} folders at most. Remove one first.`)
    await locals.move(id, folder)
    if (!isKnown) desk.updateSettings({ ...desk.settings, localFolders: [...localFolders, folder] })
    await locals.look(true)
  },
  'phone/open': () => phoneDoor.open(),
  'phone/close': () => phoneDoor.close(),
  'models/refresh': () => signIns.refresh(),
  'models/sign-in': (body) => signIns.start(provider.parse(body['provider'])),
  'models/test': (body) => signIns.test(provider.parse(body['provider'])),
  'models/gemini-key': async (body) => {
    setGeminiKey(z.string().max(500).parse(body['key']))
    await signIns.refresh()
  },
  'models/gemini-key/clear': async () => {
    clearGeminiKey()
    await signIns.refresh()
  },
}

async function walletRows(): Promise<{
  rows: WalletRow[]
  waiting: number
  problem: string | null
}> {
  const results = await store.walletResults()
  const last = new Map(store.walletTrades().map(({ wallet, at }) => [wallet, at]))
  const rows = [...store.wallets().values()].map((wallet) => ({
    ...{ address: wallet.address, label: wallet.label, status: wallet.status, note: wallet.note },
    ...{ trades30d: wallet.trades30d, split: wallet.split },
    lastTradeAt: last.get(wallet.address) ?? null,
    ...(results.get(wallet.address) ?? { graded: 0, up: 0 }),
    profit: walletWatch.profits.get(wallet.address) ?? walletProfit([], Date.now()),
    sources: wallet.sources,
  }))
  const problem = walletWatch.problem ?? walletChannels.problem
  return { rows, waiting: walletWatch.waiting, problem }
}

const asEvent = (now: DeskSnapshot) => `data: ${JSON.stringify(now)}\n\n`
function sendUpdate() {
  if (!screen.stale || !(clients.size + phones.size)) return
  screen.stale = false
  const now = snapshot()
  for (const client of clients) client.write(asEvent(now))
  if (!phones.size) return
  for (const phone of phones) phone.write(asEvent(forPhone(now)))
}
setInterval(sendUpdate, 500)

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}
function json(res: ServerResponse, code: number, content: unknown) {
  res
    .writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    .end(JSON.stringify(content))
}
async function readBody(req: IncomingMessage): Promise<Body> {
  if (Number(req.headers['content-length'] ?? Infinity) > 100_000)
    throw new Error('Request too large.')
  return z.record(z.string(), z.unknown()).parse(await readJson(req))
}

const vite = built
  ? null
  : await (
      await import('vite')
    ).createServer({ server: { middlewareMode: true, ws: { port: PORT + 1 } }, appType: 'spa' })

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Only this machine's own page may talk to the desk, even if another site tries.
  if (!HOSTS.has(req.headers.host ?? '')) return void res.writeHead(403).end()
  return answer(req, res, false)
}
const phoneDoor = new PhoneDoor({
  port: PORT + 2,
  answer: (req, res) => void answer(req, res, true),
  watching: () => phones.size,
})

async function answer(req: IncomingMessage, res: ServerResponse, isPhone: boolean): Promise<void> {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`)
  if (!url.pathname.startsWith('/api/')) {
    if (vite && !isPhone) return vite.middlewares(req, res)
    const root = join(process.cwd(), 'dist')
    const file = normalize(join(root, url.pathname === '/' ? 'index.html' : url.pathname))
    if (!file.startsWith(root + sep)) return void res.writeHead(403).end()
    return void readFile(file).then(
      (content) =>
        res
          .writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
          .end(content),
      () => res.writeHead(404).end(),
    )
  }
  const site = req.headers['sec-fetch-site'] ?? 'none'
  if (site !== 'same-origin' && site !== 'none') return void res.writeHead(403).end()
  const name = url.pathname.slice(5)
  try {
    if (req.method === 'GET' && name === 'stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      const watchers = isPhone ? phones : clients
      res.write(asEvent(isPhone ? forPhone(snapshot()) : snapshot()))
      watchers.add(res)
      void marketFeed.refresh()
      return void req.on('close', () => watchers.delete(res))
    }
    if (req.method === 'GET' && name === 'analytics') return json(res, 200, desk.analytics())
    if (req.method === 'GET' && name === 'desk-history')
      return json(res, 200, await store.deskHistory())
    if (req.method === 'GET' && name === 'decision-history') {
      const offset = z.coerce.number().int().nonnegative().parse(url.searchParams.get('offset'))
      const decisions = store.decisions()
      const end = Math.max(0, decisions.length - offset)
      return json(res, 200, {
        rows: decisions.slice(Math.max(0, end - 20), end).reverse(),
        more: end > 20,
      })
    }
    if (req.method === 'GET' && name === 'local/search')
      return json(
        res,
        200,
        await locals.search((url.searchParams.get('words') ?? '').slice(0, 100)),
      )
    if (req.method === 'GET' && name === 'wallets') return json(res, 200, await walletRows())
    if (req.method === 'GET' && name === 'phone') return json(res, 200, phoneDoor.state)
    if (req.method === 'GET' && name === 'backtests')
      return json(res, 200, {
        ...{ run: backtests.last, coins: await store.testedCoins(), state: backtests.state },
        history: backtests.history,
      } satisfies BacktestPage)
    if (req.method === 'GET' && name === 'tests') return json(res, 200, await store.testResults())
    if (req.method === 'GET' && name === 'result-versions')
      return json(res, 200, await store.resultVersions())
    if (req.method === 'GET' && name === 'reports') return json(res, 200, await listReports())
    if (req.method === 'GET' && name === 'report') {
      const file = reportFile(url.searchParams.get('name') ?? '')
      const body = file && (await readFile(file).catch(() => null))
      if (!body) return json(res, 404, { error: 'That report is not there.' })
      const type = file.endsWith('.pdf') ? 'application/pdf' : 'text/html; charset=utf-8'
      return void res
        .writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
        .end(body)
    }
    if (req.method === 'GET' && name === 'exams') return json(res, 200, await store.examResults())
    if (req.method === 'GET' && name === 'improvements')
      return json(res, 200, await store.improvements())
    if (req.method === 'GET' && name === 'periods')
      return json(res, 200, await store.periodResults())
    if (req.method === 'GET' && name === 'models') return json(res, 200, await store.modelScores())
    if (req.method === 'GET' && name === 'model-pairs')
      return json(res, 200, await store.modelPairs())
    if (req.method === 'GET' && name === 'backtest')
      return json(
        res,
        200,
        await readFile('data/backtest.json', 'utf8').then(
          (text) => JSON.parse(text) as unknown,
          () => null,
        ),
      )
    const act = req.method === 'POST' && Object.hasOwn(actions, name) ? actions[name] : undefined
    if (!act) return json(res, 404, { error: 'Not found' })
    if (!ORIGINS.has(req.headers.origin ?? '')) return json(res, 403, { error: 'Wrong origin' })
    await act(await readBody(req))
    changed()
    json(res, 200, { ok: true })
  } catch (error) {
    json(res, 400, {
      error:
        error instanceof z.ZodError
          ? error.issues
              .map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(': '))
              .join('; ')
          : inPlainWords((error as Error).message),
    })
  }
}
const server = createServer((req, res) => void handle(req, res))
server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(
    error.code === 'EADDRINUSE'
      ? `Port ${PORT} is busy. The desk may already be running at http://localhost:${PORT}`
      : error,
  )
  process.exit(1)
})
server.listen(PORT, '127.0.0.1', () =>
  console.info(`Trading desk: http://localhost:${PORT}  (paper money only)`),
)

const exit = { started: false }
async function shutdown() {
  if (exit.started) return
  exit.started = true
  void phoneDoor.close()
  desk.shutdown()
  // Closing paper trades also sells real coins; that has to finish before the key is gone.
  live.disable()
  await Promise.race([live.settle(), new Promise((resolve) => setTimeout(resolve, 90_000))])
  closeClaude()
  closeGrok()
  await locals.stop()
  signIns.stop()
  marketFeed.stop()
  candleLog.stop()
  await vite?.close()
  uptime.seen(Date.now(), 'closed')
  await store.close()
  process.exit(0)
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const)
  process.on(signal, () => void shutdown())

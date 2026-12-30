import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { json as readJson } from 'node:stream/consumers'
import { z } from 'zod'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Settings } from '../shared/types.ts'
import { engine } from './engine/index.ts'
import { Store } from './store.ts'
import { UsageTracker } from './agents/usage.ts'
import { Judges } from './agents/judges.ts'
import { closeClaude } from './agents/claude.ts'
import { SignIns } from './agents/signIn.ts'
import { AxiomWindow, attachCommand } from './browser/axiom.ts'
import { coinsFromPools, coinsInTab, fetchCoins, minuteBars } from './axiomFeed.ts'
import { TERMINAL_TABS, Terminal } from './terminal.ts'
import { LiveMarketFeed } from './marketFeed.ts'
import { detectBrowsers } from './browser/detect.ts'
import { LiveBroker } from './live/broker.ts'
import { roundTripCostPct } from './live/jupiter.ts'
import { openWallet } from './live/wallet.ts'
import { ConnectionTester } from './connectionTest.ts'
import { Desk } from './desk.ts'

const PORT = Number(process.env['PORT'] ?? 4321)
const ATTACH_PORT = 9223
const ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`])
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`])
const built = process.argv.includes('--built')

const clients = new Set<ServerResponse>()
const screen = { stale: true }
const changed = () => {
  screen.stale = true
}
const store = new Store(process.env['DESK_DB'])
const usage = new UsageTracker(store)
const judges = new Judges(usage)
judges.onActivity = changed
const axiom = new AxiomWindow(() => {
  tester.follow()
  changed()
})
const tester = new ConnectionTester({ axiom, coinsByPool: coinsFromPools, onChange: changed })
const terminal: Terminal = new Terminal({
  rows: () => marketFeed.current.coins,
  onTab: () => marketFeed.refresh(true),
  coin: async (mint) => {
    const coin = (await fetchCoins([mint]))[0]
    return coin ? engine.enrich(coin) : null
  },
  bars: minuteBars,
  mayAct: () => axiom.control === 'agents',
  onChange: changed,
})
const live = new LiveBroker({
  store,
  openPaperIds: () => desk.positions.map((position) => position.id),
  announce: (good, text) => desk.say('broker', good ? 'good' : 'bad', text),
  onChange: changed,
})
const desk: Desk = new Desk({
  live,
  costPct: roundTripCostPct,
  terminal,
  engine,
  store,
  usage,
  judges,
  axiom,
  coins: { byMint: fetchCoins, byPool: coinsFromPools },
  onChange: changed,
})
const signIns = new SignIns({
  usage,
  judges,
  settings: () => desk.settings,
  onChange: changed,
  announce: (provider, good, text) => desk.say(provider, good ? 'good' : 'warn', text),
})
const browsers = await detectBrowsers()
const marketFeed: LiveMarketFeed = new LiveMarketFeed({
  trending: () => coinsInTab(terminal.state.tab),
  isNeeded: () => clients.size > 0,
  onChange: changed,
})
marketFeed.start()
void signIns.watch()

setInterval(() => {
  if (tester.result.finishedAt === null) tester.follow()
  desk.startIfReady(tester.result.finishedAt !== null)
  void desk.pilotTurn()
  void terminal.refreshCoin()
  live.reconcile()
}, 1000)

// An unexpected background error must not stop the price checks on open trades.
process.on('unhandledRejection', (cause) => {
  console.error(cause)
  desk.say('desk', 'bad', `Something went wrong in the background: ${(cause as Error).message}`)
})

const num = (min: number, max: number) => z.number().min(min).max(max)
const model = z.string().regex(/^[\w.-]{2,60}$/)
const settingsSchema: z.ZodType<Settings> = z
  .object({
    autoStart: z.boolean(),
    agentTuning: z.boolean(),
    agentPilot: z.boolean(),
    pilotSeconds: num(10, 300),
    coinSource: z.enum(['pulse', 'trending', 'both']),
    browserId: z.string().nullable(),
    bankPerStrategyUsd: num(20, 1_000_000),
    riskPerTradePct: num(0.1, 3),
    maxPositionPct: num(1, 25),
    dailyLossLimitPct: num(1, 20),
    hardStopPct: num(2, 10),
    minMcapUsd: num(50_000, 1e10),
    maxMcapUsd: num(100_000, 1e12),
    minLiquidityUsd: num(10_000, 1e9),
    maxTopHoldersPct: num(5, 100),
    maxBundlerPct: num(0, 100),
    minScore: num(0, 100),
    minConfidence: num(0.5, 0.95),
    scanSeconds: num(30, 900),
    agentsPerProvider: z.number().int().min(0).max(3),
    claudeModel: model,
    grokModel: model,
    usageWarnPct: num(10, 95),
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
    (settings) => settings.minMcapUsd < settings.maxMcapUsd,
    'Minimum market cap must be below the maximum.',
  )

const snapshot = () => ({
  ...desk.snapshot(),
  browsers: browsers.map((browser) => ({
    ...browser,
    attachCommand: attachCommand(browser, ATTACH_PORT),
  })),
  attachPort: ATTACH_PORT,
  connection: tester.result,
  marketFeed: marketFeed.current,
  terminal: terminal.state,
  live: live.state,
  signIns: signIns.state,
})
const provider = z.enum(['claude', 'grok'])
const at = z.number().min(0).max(1)
const inputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('click'), x: at, y: at }),
  z.object({ type: z.literal('wheel'), x: at, y: at, dy: num(-2000, 2000) }),
  z.object({ type: z.literal('text'), text: z.string().min(1).max(200) }),
  z.object({
    type: z.literal('key'),
    key: z.enum([
      'Enter',
      'Backspace',
      'Tab',
      'Escape',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
    ]),
  }),
])
const limitsSchema = z.object({
  strategy: z.enum(['scalp', 'pullback', 'runner']),
  tradeUsd: num(1, 100),
  maxLossUsd: num(1, 500),
})
const terminalSchema = z.object({
  action: z.enum(['feed', 'tab', 'open']),
  target: z.string().max(60),
})
type Body = Record<string, unknown>
function choose(body: Body) {
  const browser = browsers.find((browser) => browser.id === body['browserId'])
  if (!browser) throw new Error('Choose a browser first.')
  desk.updateSettings({ ...desk.settings, browserId: browser.id })
  return browser
}

const actions: Record<string, (body: Body) => unknown> = {
  'axiom/open': (body) => {
    desk.stoppedByUser = false
    void axiom.open(choose(body))
  },
  'axiom/attach': (body) => {
    desk.stoppedByUser = false
    void axiom.attach(choose(body), ATTACH_PORT)
  },
  'axiom/confirm': () => axiom.confirmSignedIn(),
  'axiom/test': () => tester.run(),
  'axiom/close': () => axiom.close(),
  'view/input': (body) => axiom.input(inputSchema.parse(body)),
  'view/focus': () => axiom.focusWindow(),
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
    if (desk.running && axiom.control === 'agents') throw new Error('Press Take over first.')
    if (action === 'feed') terminal.showFeed()
    else if (action === 'tab')
      await terminal.showTab(TERMINAL_TABS.find((tab) => tab === target) ?? 'Rising')
    else if (!(await terminal.showCoin(target))) throw new Error('No data for that coin.')
  },
  'desk/take-over': () => desk.takeOver(),
  'desk/hand-back': () => desk.handBack(),
  'desk/reset-tuning': () => desk.resetTuning(),
  'desk/study': (body) =>
    desk.setStudy(
      body['mint'] === null
        ? null
        : z
            .string()
            .regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'That is not a Solana token address.')
            .parse(body['mint']),
    ),
  'desk/start': (body) => desk.start(body['practice'] === true),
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
  'desk/reset': () => desk.resetPaper(),
  settings: (body) =>
    desk.updateSettings(settingsSchema.parse({ ...DEFAULT_SETTINGS, ...desk.settings, ...body })),
  'models/refresh': () => signIns.refresh(),
  'models/sign-in': (body) => signIns.start(provider.parse(body['provider'])),
  'models/test': (body) => signIns.test(provider.parse(body['provider'])),
}

setInterval(() => {
  if (!screen.stale || !clients.size) return
  screen.stale = false
  const data = `data: ${JSON.stringify(snapshot())}\n\n`
  for (const client of clients) client.write(data)
}, 500)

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
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`)
  if (!url.pathname.startsWith('/api/')) {
    if (vite) return vite.middlewares(req, res)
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
      res.write(`data: ${JSON.stringify(snapshot())}\n\n`)
      clients.add(res)
      void marketFeed.refresh()
      return void req.on('close', () => clients.delete(res))
    }
    if (req.method === 'GET' && name === 'view') {
      const frame = await axiom.frame()
      res.writeHead(frame ? 200 : 204, {
        'content-type': 'image/jpeg',
        'cache-control': 'no-store',
      })
      return void res.end(frame)
    }
    if (req.method === 'GET' && name === 'analytics') return json(res, 200, desk.analytics())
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
          : (error as Error).message,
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
  desk.shutdown()
  // Closing paper trades also sells real coins; that has to finish before the key is gone.
  live.disable()
  await Promise.race([live.settle(), new Promise((resolve) => setTimeout(resolve, 90_000))])
  closeClaude()
  signIns.stop()
  marketFeed.stop()
  await axiom.close()
  await vite?.close()
  store.close()
  process.exit(0)
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const)
  process.on(signal, () => void shutdown())

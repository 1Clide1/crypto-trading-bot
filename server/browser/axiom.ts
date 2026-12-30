import puppeteer from 'puppeteer-core'
import type { Browser, CDPSession, Page } from 'puppeteer-core'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AxiomState, AxiomStats, BrowserInfo, Pointer } from '../../shared/types.ts'
import { openControlledWindow, openPlainWindow } from './launch.ts'
import type { PlainWindow } from './launch.ts'
import { excerptOf, parseStats, readState } from './reading.ts'
import type { PageFacts } from './reading.ts'
import { clickCoin, clickTab, describePage, pointAtOrderButton, scrollFeed } from './commands.ts'
import type { FeedTab, Hand, PageView } from './commands.ts'

const HOME = 'https://axiom.trade/'
/** Only these words are collected, so account names and balances are never included. */
const FEED_CONTROL =
  /^(filters?|settings?|display|columns?|sort|presets?|new pairs|final stretch|migrated|apply( all)?|reset|protocols?|audit|metrics|socials)\b[^\d$]*$/i
const FILTER_OPTION =
  /^(market cap|mc|liquidity|volume|holders|top 10|dev|snipers?|insiders?|bundlers?|bundled?|age|txns?|num buys|num sells|b\.? ?curve|bonding|global fees|pro traders|keywords|search|exclude|protocols?|audit|metrics|\$ metrics|socials|twitter|website|telegram|dex paid|reset|apply( all)?|import|export|new pairs|final stretch|migrated)\b[^\d]*$/i
const HUMAN_CHECK_LIMIT_MS = 90_000
const REFUSED =
  'Axiom keeps asking whether a person is here, which means it does not accept windows controlled by an app. The desk does not try to get around that. Practice mode works without Axiom.'
const STEP_LIMIT_MS = 20_000
const PICTURE_LIMIT_MS = 2_500
/** A page that hangs must not hold up everything waiting behind it. */
function withLimit<Outcome>(work: Promise<Outcome>, ms: number): Promise<Outcome> {
  const limit = Promise.withResolvers<never>()
  const timer = setTimeout(() => limit.reject(new Error('The page took too long.')), ms)
  return Promise.race([work, limit.promise]).finally(() => clearTimeout(timer))
}
const NOTHING_READ: CoinReading = { axiom: null, excerpt: '' }

export interface CoinReading {
  axiom: AxiomStats | null
  excerpt: string
}

/** Asks again until there is an answer or the tries run out. */
async function poll<Answer>(
  tries: number,
  ask: () => Promise<Answer | null>,
): Promise<Answer | null> {
  const answer = await ask()
  if (answer !== null || tries <= 1) return answer
  await wait(500)
  return poll(tries - 1, ask)
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const isAxiom = (url: string) => {
  try {
    return /(^|\.)axiom\.trade$/.test(new URL(url).hostname)
  } catch {
    return false
  }
}

export type UserInput =
  | { type: 'click'; x: number; y: number }
  | { type: 'wheel'; x: number; y: number; dy: number }
  | { type: 'text'; text: string }
  | {
      type: 'key'
      key:
        | 'Enter'
        | 'Backspace'
        | 'Tab'
        | 'Escape'
        | 'ArrowUp'
        | 'ArrowDown'
        | 'ArrowLeft'
        | 'ArrowRight'
    }

/**
 * The one browser window the desk works in. The agents open pages, scroll, and press coin links,
 * feed tabs and the feed's Filter button. Nothing they call can type or place an order. input() passes on the user's own
 * clicks and keys from the in-app view, and only while the user has taken over.
 */
export class AxiomWindow {
  state: AxiomState = 'closed'
  detail = 'Not open.'
  browserId: string | null = null
  #browser: Browser | null = null
  #page: Page | null = null
  #profile: string | null = null
  #signInWindow: PlainWindow | null = null
  #ownsBrowser = false
  #confirmed = false
  /** When the human check first appeared without a signed-in page since. */
  #refusedSince: number | null = null
  control: 'agents' | 'user' = 'agents'
  pointer: Pointer | null = null
  #speaksChrome = true
  #camera: { page: Page; session: CDPSession } | null = null
  #frame: { at: number; data: Uint8Array } | null = null
  #shooting: Promise<void> | null = null
  #queue: Promise<unknown> = Promise.resolve()
  #timer: NodeJS.Timeout | null = null
  #onChange: () => void
  constructor(onChange: () => void) {
    this.#onChange = onChange
  }
  get url() {
    return this.#page?.url() ?? null
  }
  #set(state: AxiomState, detail: string) {
    if (state === this.state && detail === this.detail) return
    this.state = state
    this.detail = detail
    this.#onChange()
  }

  /** Opens the chosen browser with a new, empty profile, so every launch needs a fresh sign-in. */
  async open(chosen: BrowserInfo) {
    await this.close()
    this.browserId = chosen.id
    this.#speaksChrome = chosen.engine === 'chromium'
    this.#set('opening', `Opening ${chosen.name}.`)
    try {
      const profile = await mkdtemp(join(tmpdir(), 'trading-desk-'))
      this.#profile = profile
      this.#signInWindow = await openPlainWindow(chosen, profile, HOME)
      this.#set(
        'signing-in',
        `Sign in to Axiom in the ${chosen.name} window, then close that window. It reopens here by itself.`,
      )
      await this.#signInWindow.closed
      // Cancelled, or started again, while the window was open.
      if (this.#profile !== profile) return
      this.#signInWindow = null
      this.#set('opening', `Reopening ${chosen.name} for the agents.`)
      this.#ownsBrowser = true
      const browser = await openControlledWindow(chosen, profile)
      const page = (await browser.pages())[0] ?? (await browser.newPage())
      this.#adopt(browser, page)
      await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 45_000 })
      await this.#check()
    } catch (error) {
      await this.#fail(error)
    }
  }

  /** Takes over a browser the user already opened with remote control switched on. */
  async attach(chosen: BrowserInfo, port: number) {
    await this.close()
    this.browserId = chosen.id
    this.#speaksChrome = chosen.engine === 'chromium'
    this.#set('opening', `Looking for ${chosen.name} on port ${port}.`)
    try {
      const browser =
        chosen.engine === 'firefox'
          ? await puppeteer.connect({
              browserWSEndpoint: `ws://127.0.0.1:${port}/session`,
              protocol: 'webDriverBiDi',
              defaultViewport: null,
            })
          : await puppeteer.connect({
              browserURL: `http://127.0.0.1:${port}`,
              defaultViewport: null,
            })
      this.#ownsBrowser = false
      const page =
        (await browser.pages()).find((page) => isAxiom(page.url())) ?? (await browser.newPage())
      this.#adopt(browser, page)
      if (!isAxiom(page.url()))
        await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 45_000 })
      await this.#check()
    } catch (error) {
      await this.#fail(
        new Error(
          `Could not take over ${chosen.name}. Close it fully, open it again with the command shown, then try once more. (${(error as Error).message})`,
        ),
      )
    }
  }

  #adopt(browser: Browser, page: Page) {
    this.#browser = browser
    this.#page = page
    this.#confirmed = false
    this.#refusedSince = null
    browser.once('disconnected', () => {
      if (this.#browser === browser) void this.close('The browser was closed.')
    })
    this.#timer = setInterval(() => void this.#check(), 2000)
  }
  async #fail(cause: unknown) {
    const msg = (cause as Error).message
    await this.close()
    this.#set('error', msg)
  }
  async #facts(): Promise<PageFacts | null> {
    try {
      return await this.#page!.evaluate(() => ({
        title: document.title,
        text: document.body.innerText,
        url: location.href,
        buttons: [...document.querySelectorAll('button, a')].map((element) =>
          element.textContent.trim(),
        ),
      }))
    } catch {
      return null
    }
  }
  async #check() {
    if (!this.#page) return
    // Sign-in may open a new tab or window; follow the newest Axiom tab if ours was closed.
    if (this.#page.isClosed()) {
      const next = (await this.#browser?.pages())?.findLast((page) => isAxiom(page.url()))
      if (!next) return void this.close('The Axiom tab was closed.')
      this.#page = next
    }
    const facts = await this.#facts()
    if (!facts) return
    if (!isAxiom(facts.url))
      return this.#set('waiting-for-sign-in', 'Finish signing in, then return to Axiom.')
    const reading = readState(facts)
    if (/human/.test(reading.detail)) {
      this.#refusedSince ??= Date.now()
      if (Date.now() - this.#refusedSince > HUMAN_CHECK_LIMIT_MS)
        return void this.#fail(new Error(REFUSED))
    } else if (reading.state === 'signed-in') this.#refusedSince = null
    if (this.#confirmed && reading.state !== 'signed-in' && !/human/.test(reading.detail))
      return this.#set('signed-in', 'You confirmed the sign-in. The desk is driving this window.')
    this.#set(reading.state, reading.detail)
  }
  /** For when Axiom changes its page and the sign-in is not recognised automatically. */
  confirmSignedIn() {
    if (this.#page) {
      this.#confirmed = true
      void this.#check()
    }
  }

  /** Shows a coin in the user's window and reads Axiom's figures for it. */
  showCoin(pairAddress: string): Promise<CoinReading> {
    const next = this.#queue.then(() => this.#readCoin(pairAddress))
    this.#queue = next
    return next
  }
  async #readCoin(pairAddress: string): Promise<CoinReading> {
    const page = this.#page
    if (
      !page ||
      this.control === 'user' ||
      this.state !== 'signed-in' ||
      !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pairAddress)
    )
      return NOTHING_READ
    try {
      if (!page.url().includes(pairAddress))
        await page.goto(`${HOME}meme/${pairAddress}?chain=sol`, {
          waitUntil: 'domcontentloaded',
          timeout: 12_000,
        })
      const read = async (): Promise<CoinReading> => {
        const facts = await this.#facts()
        if (!facts?.url.includes(pairAddress)) return NOTHING_READ
        return { axiom: parseStats(facts.text), excerpt: excerptOf(facts.text) }
      }
      const complete = await poll(12, async () => {
        const reading = await read()
        return this.#userHasControl() || reading.axiom?.bundlersPct != null ? reading : null
      })
      if (this.#userHasControl()) return NOTHING_READ
      const reading = complete ?? (await read())
      const found = Object.values(reading.axiom ?? {}).some((figure) => figure !== null)
      return found ? reading : { ...reading, axiom: null }
    } catch {
      return NOTHING_READ
    }
  }

  /** Goes back to the live feed, where the agents watch between coins. */
  showFeed(): Promise<void> {
    const next = this.#queue.then(() => this.#openPulse()).catch(() => {})
    this.#queue = next
    return next
  }
  async #openPulse() {
    const page = this.#page
    if (!page || this.control === 'user' || this.state !== 'signed-in') return
    if (/\/pulse/.test(page.url())) return
    await page.goto(`${HOME}pulse?chains=sol`, { waitUntil: 'domcontentloaded', timeout: 15_000 })
  }

  /** Names of the feed's own filter and display controls, to learn what Axiom offers. */
  async feedControls(): Promise<string[]> {
    const names = await this.#page
      ?.evaluate(() =>
        [...document.querySelectorAll('button, [role=button], [role=tab]')].map((element) =>
          (element.getAttribute('aria-label') ?? element.textContent).trim(),
        ),
      )
      .catch(() => [])
    return [...new Set(names)].filter((name) => name.length < 30 && FEED_CONTROL.test(name))
  }

  /**
   * Opens the feed's own filter, notes the names of its options and closes it again.
   * This is the only thing in Axiom the agents press: a button named exactly "Filter" or
   * "Filters", on the feed page.
   */
  async readFilterOptions(): Promise<string[]> {
    const page = this.#page
    if (!page || this.control === 'user' || !/\/pulse/.test(page.url())) return []
    try {
      const pressed = await page.evaluate(() => {
        const button = [...document.querySelectorAll<HTMLElement>('button')].find((element) =>
          /^filters?$/i.test((element.getAttribute('aria-label') ?? element.innerText).trim()),
        )
        button?.click()
        return button !== undefined
      })
      if (!pressed) return []
      await wait(900)
      const names = await page.evaluate(() =>
        [
          ...document.querySelectorAll<HTMLElement>('label, button, [role=tab], h2, h3, p, span'),
        ].map((element) => element.innerText.trim()),
      )
      await page.keyboard.press('Escape')
      return [...new Set(names)].filter((name) => name.length < 30 && FILTER_OPTION.test(name))
    } catch {
      return []
    }
  }

  /** Pool addresses of the coins listed on Axiom's Pulse page. */
  readPulse(): Promise<string[]> {
    const next = this.#queue
      .then(async () => {
        const page = this.#page
        if (!page || this.control === 'user' || this.state !== 'signed-in') return []
        await this.#openPulse()
        const found = await poll(12, async () => {
          const links = await page.evaluate(() =>
            [...document.querySelectorAll('a[href*="/meme/"]')].map(
              (element) => element.getAttribute('href') ?? '',
            ),
          )
          const pools = [
            ...new Set(
              links.flatMap(
                (link) => /\/meme\/([1-9A-HJ-NP-Za-km-z]{32,44})/.exec(link)?.[1] ?? [],
              ),
            ),
          ]
          return pools.length || this.#userHasControl() ? pools : null
        })
        return found ?? []
      })
      .catch(() => [])
    this.#queue = next
    return next
  }

  /** Runs one step in the agents' window, in order with everything else that uses it. */
  #step<Outcome>(idle: Outcome, act: (page: Page) => Promise<Outcome>): Promise<Outcome> {
    const next = this.#queue.then(() => {
      const page = this.#page
      const free = page && this.control === 'agents' && this.state === 'signed-in'
      return free ? withLimit(act(page), STEP_LIMIT_MS) : idle
    })
    this.#queue = next.catch(() => {})
    return next
  }
  #hand: Hand = {
    onMove: (pointer) => {
      this.pointer = pointer
      this.#onChange()
    },
    mayAct: () => this.control === 'agents',
  }
  look(): Promise<PageView | null> {
    return this.#step<PageView | null>(null, describePage)
  }
  switchTab(tab: FeedTab): Promise<boolean> {
    return this.#step(false, (page) => clickTab(page, tab, this.#hand))
  }
  scroll(direction: 'up' | 'down'): Promise<void> {
    return this.#step(undefined, (page) => scrollFeed(page, direction))
  }
  /** Clicks the coin in the feed, or goes to its page directly when it cannot be clicked safely. */
  openCoin(pool: string): Promise<'clicked' | 'opened' | null> {
    return this.#step<'clicked' | 'opened' | null>(null, async (page) => {
      await clickCoin(page, pool, this.#hand)
      await wait(1200)
      if (this.#userHasControl()) return null
      if (page.url().includes(pool)) return 'clicked'
      await page.goto(`${HOME}meme/${pool}?chain=sol`, {
        waitUntil: 'domcontentloaded',
        timeout: 12_000,
      })
      return page.url().includes(pool) ? 'opened' : null
    })
  }
  /** Shows where a real order would be pressed, without pressing it. */
  pointAtOrder(side: 'buy' | 'sell', pool: string): Promise<string | null> {
    return this.#step<string | null>(null, async (page) =>
      page.url().includes(pool) ? pointAtOrderButton(page, side, this.#hand) : null,
    )
  }
  get openPool(): string | null {
    return /\/meme\/([1-9A-HJ-NP-Za-km-z]{32,44})/.exec(this.url ?? '')?.[1] ?? null
  }

  /**
   * Chrome is asked directly: the library's own screenshots wait for each other, so one that
   * hangs while a page is changing would freeze the view for good.
   */
  async #photograph(page: Page): Promise<Uint8Array> {
    if (!this.#speaksChrome)
      return page.screenshot({ type: 'jpeg', quality: 60, captureBeyondViewport: false })
    if (this.#camera?.page !== page) this.#camera = { page, session: await page.createCDPSession() }
    const { data } = await this.#camera.session.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 60,
      optimizeForSpeed: true,
    })
    return Buffer.from(data, 'base64')
  }

  /** Latest picture of the window for the in-app view. Several viewers share one capture. */
  async frame(): Promise<Uint8Array | null> {
    const page = this.#page
    if (!page) return null
    if (this.#frame && Date.now() - this.#frame.at < 250) return this.#frame.data
    this.#shooting ??= withLimit(this.#photograph(page), PICTURE_LIMIT_MS)
      .then(
        (data) => {
          this.#frame = { at: Date.now(), data }
        },
        () => {},
      )
      .finally(() => {
        this.#shooting = null
      })
    await this.#shooting
    return this.#frame?.data ?? null
  }

  /** x and y are fractions of the picture, 0 to 1. */
  async input(action: UserInput) {
    const page = this.#page
    if (!page || this.control !== 'user') throw new Error('Take over first.')
    if (action.type === 'text') return page.keyboard.type(action.text)
    if (action.type === 'key') return page.keyboard.press(action.key)
    const size = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
    const [x, y] = [action.x * size.w, action.y * size.h]
    if (action.type === 'click') return page.mouse.click(x, y)
    await page.mouse.move(x, y)
    await page.mouse.wheel({ deltaY: action.dy })
  }
  #userHasControl() {
    return this.control === 'user'
  }
  async focusWindow() {
    await this.#page?.bringToFront()
  }

  async close(detail = 'Not open.') {
    const browser = this.#browser
    const profile = this.#profile
    const signInWindow = this.#signInWindow
    this.#signInWindow = null
    if (this.#timer) clearInterval(this.#timer)
    this.#browser = this.#page = this.#profile = this.#timer = this.#frame = this.#camera = null
    this.pointer = null
    this.control = 'agents'
    if (browser && this.#ownsBrowser) await browser.close().catch(() => {})
    else await browser?.disconnect()
    signInWindow?.stop()
    await signInWindow?.closed.catch(() => {})
    // Only ever deletes the temporary profile created in open().
    if (profile)
      await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(
        () => {},
      )
    this.#set('closed', detail)
  }
}

/** The command that opens a browser so the desk can take it over later. */
export function attachCommand(browser: BrowserInfo, port: number): string {
  return browser.engine === 'firefox'
    ? `"${browser.path}" --remote-debugging-port ${port} https://axiom.trade/`
    : `"${browser.path}" --remote-debugging-port=${port} --user-data-dir="%TEMP%\\trading-desk-${browser.id}" https://axiom.trade/`
}

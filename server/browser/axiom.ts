import puppeteer from 'puppeteer-core'
import type { Browser, Page } from 'puppeteer-core'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AxiomState, AxiomStats, BrowserInfo } from '../../shared/types.ts'

const HOME = 'https://axiom.trade/'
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

export interface PageFacts {
  title: string
  text: string
  url: string
}

/** Decides what the user needs to do, from what the page shows. */
export function readState(facts: PageFacts): { state: AxiomState; detail: string } {
  if (
    /just a moment|performing security verification|checking your browser/i.test(
      `${facts.title}\n${facts.text.slice(0, 600)}`,
    )
  )
    return {
      state: 'waiting-for-sign-in',
      detail: 'Axiom is checking that you are human. Complete the check in the browser window.',
    }
  const lines = facts.text.split('\n').map((line) => line.trim().toLowerCase())
  if (lines.some((line) => line === 'log in' || line === 'login' || line === 'sign up'))
    return { state: 'waiting-for-sign-in', detail: 'Sign in to Axiom in the browser window.' }
  if (lines.includes('deposit'))
    return { state: 'signed-in', detail: 'Signed in. The desk is driving this window.' }
  return {
    state: 'waiting-for-sign-in',
    detail: 'Waiting for Axiom to finish loading. If you are already signed in, confirm it here.',
  }
}

const HOLDER_LABEL =
  /^(top \d+|dev|snipers?|insiders?|bundle(?:rs?|d)?|lp|pro|bots?|fresh|phishing)\b[^%]*$/i
const STATS: Record<keyof AxiomStats, string> = {
  top10Pct: 'top 10',
  devPct: 'dev',
  snipersPct: 'snipers?',
  insidersPct: 'insiders?',
  bundlersPct: 'bundle(?:rs?|d)?',
  lpBurnedPct: 'lp burned',
}
const PERCENT = /^<?\s*(\d+(?:\.\d+)?)\s*%$/

/**
 * Finds one holder share in a page's text. Axiom lists several holder percentages side by side,
 * so the neighbouring number may belong to another label. The start of the list shows whether
 * numbers come before or after their labels; if that is unclear the answer is null.
 */
const NO_STATS: AxiomStats = {
  top10Pct: null,
  devPct: null,
  snipersPct: null,
  insidersPct: null,
  bundlersPct: null,
  lpBurnedPct: null,
}
export const parseBundlers = (text: string) => parseShare(text, STATS.bundlersPct)
export function parseStats(text: string): AxiomStats {
  return Object.fromEntries(
    Object.entries(STATS).map(([stat, label]) => [stat, parseShare(text, label)]),
  ) as unknown as AxiomStats
}
function parseShare(text: string, label: string): number | null {
  const lines = text
    .split(/[\n\t]+/)
    .map((line) => line.trim())
    .filter(Boolean)
  const inline = lines
    .map(
      (line) =>
        new RegExp(`^${label}\\b[^\\d%]*(\\d+(?:\\.\\d+)?)\\s*%$`, 'i').exec(line) ??
        new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*%\\s*${label}\\b`, 'i').exec(line),
    )
    .find(Boolean)
  const valid = (digits: string | undefined) => {
    const percent = Number(digits)
    return digits !== undefined && percent >= 0 && percent <= 100 ? percent : null
  }
  if (inline) return valid(inline[1])
  const at = lines.findIndex(
    (line) => new RegExp(`^${label}\\b`, 'i').test(line) && HOLDER_LABEL.test(line),
  )
  if (at < 0) return null
  const before = PERCENT.exec(lines[at - 1] ?? '')
  const after = PERCENT.exec(lines[at + 1] ?? '')
  if (!before || !after) return valid((before ?? after)?.[1])
  const continues = (index: number) =>
    index > 0 && (PERCENT.test(lines[index]!) ? HOLDER_LABEL : PERCENT).test(lines[index - 1]!)
  const firstOf = (index: number): number => (continues(index) ? firstOf(index - 1) : index)
  return valid((PERCENT.test(lines[firstOf(at)]!) ? before : after)[1])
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
 * The one browser window the desk works in. The agents can only navigate and read:
 * nothing they call can click, type or place an order. input() passes on the user's own
 * clicks and keys from the in-app view, and only while the user has taken over.
 */
export class AxiomWindow {
  state: AxiomState = 'closed'
  detail = 'Not open.'
  browserId: string | null = null
  #browser: Browser | null = null
  #page: Page | null = null
  #profile: string | null = null
  #ownsBrowser = false
  #confirmed = false
  control: 'agents' | 'user' = 'agents'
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
    this.#set('opening', `Opening ${chosen.name}.`)
    try {
      this.#profile = await mkdtemp(join(tmpdir(), 'trading-desk-'))
      this.#ownsBrowser = true
      const browser = await puppeteer.launch({
        browser: chosen.engine === 'firefox' ? 'firefox' : 'chrome',
        executablePath: chosen.path,
        headless: false,
        userDataDir: this.#profile,
        defaultViewport: null,
        timeout: 45_000,
      })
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

  /** Shows a coin in the user's window and reads its bundler share. null = could not read it. */
  showCoin(pairAddress: string): Promise<{ axiom: AxiomStats | null }> {
    const next = this.#queue.then(() => this.#readCoin(pairAddress))
    this.#queue = next
    return next
  }
  async #readCoin(pairAddress: string): Promise<{ axiom: AxiomStats | null }> {
    const page = this.#page
    if (
      !page ||
      this.control === 'user' ||
      this.state !== 'signed-in' ||
      !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pairAddress)
    )
      return { axiom: null }
    try {
      if (!page.url().includes(pairAddress))
        await page.goto(`${HOME}meme/${pairAddress}?chain=sol`, {
          waitUntil: 'domcontentloaded',
          timeout: 12_000,
        })
      const read = async () => {
        const facts = await this.#facts()
        return facts?.url.includes(pairAddress) ? parseStats(facts.text) : null
      }
      const full = await poll(12, async () => {
        const stats = await read()
        return this.#userHasControl() || stats?.bundlersPct != null ? (stats ?? NO_STATS) : null
      })
      if (this.#userHasControl()) return { axiom: null }
      const stats = full ?? (await read())
      return { axiom: stats && Object.values(stats).some((share) => share !== null) ? stats : null }
    } catch {
      /* a slow page is a missing number, not a crash */
    }
    return { axiom: null }
  }

  /** Pool addresses of the coins listed on Axiom's Pulse page. */
  readPulse(): Promise<string[]> {
    const next = this.#queue
      .then(async () => {
        const page = this.#page
        if (!page || this.control === 'user' || this.state !== 'signed-in') return []
        if (!/\/pulse/.test(page.url()))
          await page.goto(`${HOME}pulse?chains=sol`, {
            waitUntil: 'domcontentloaded',
            timeout: 15_000,
          })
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

  /** Latest picture of the window for the in-app view. Several viewers share one capture. */
  async frame(): Promise<Uint8Array | null> {
    const page = this.#page
    if (!page) return null
    if (this.#frame && Date.now() - this.#frame.at < 250) return this.#frame.data
    this.#shooting ??= page
      .screenshot({ type: 'jpeg', quality: 60, captureBeyondViewport: false })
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
    if (this.#timer) clearInterval(this.#timer)
    this.#browser = this.#page = this.#profile = this.#timer = this.#frame = null
    this.control = 'agents'
    if (browser && this.#ownsBrowser) await browser.close().catch(() => {})
    else await browser?.disconnect()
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

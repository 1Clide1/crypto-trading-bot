import puppeteer from 'puppeteer-core'
import type { Browser, Page } from 'puppeteer-core'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AxiomState, BrowserInfo } from '../../shared/types.ts'

const HOME = 'https://axiom.trade/'
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const isAxiom = (url: string) => { try { return /(^|\.)axiom\.trade$/.test(new URL(url).hostname) } catch { return false } }

export interface PageFacts { title: string; text: string; url: string }

/** Decides what the user needs to do, from what the page shows. */
export function readState(p: PageFacts): { state: AxiomState; detail: string } {
  if (/just a moment|performing security verification|checking your browser/i.test(`${p.title}\n${p.text.slice(0, 600)}`))
    return { state: 'waiting-for-sign-in', detail: 'Axiom is checking that you are human. Complete the check in the browser window.' }
  const lines = p.text.split('\n').map((l) => l.trim().toLowerCase())
  if (lines.some((l) => l === 'log in' || l === 'login' || l === 'sign up')) return { state: 'waiting-for-sign-in', detail: 'Sign in to Axiom in the browser window.' }
  if (lines.includes('deposit')) return { state: 'signed-in', detail: 'Signed in. The desk is driving this window.' }
  return { state: 'waiting-for-sign-in', detail: 'Waiting for Axiom to finish loading. If you are already signed in, confirm it here.' }
}

const HOLDER_LABEL = /^(top \d+|dev|snipers?|insiders?|bundle(?:rs?|d)?|lp|pro|bots?|fresh|phishing)\b[^%]*$/i
const PERCENT = /^<?\s*(\d+(?:\.\d+)?)\s*%$/

/**
 * Finds the bundler share in a page's text. Axiom lists several holder percentages side by side,
 * so the neighbouring number may belong to another label. The start of the list shows whether
 * numbers come before or after their labels; if that is unclear the answer is null.
 */
export function parseBundlers(text: string): number | null {
  const lines = text.split(/[\n\t]+/).map((l) => l.trim()).filter(Boolean)
  const inline = lines.map((l) => /^bundle(?:rs?|d)?\b[^\d%]*(\d+(?:\.\d+)?)\s*%$/i.exec(l) ?? /^(\d+(?:\.\d+)?)\s*%\s*bundle(?:rs?|d)?\b/i.exec(l)).find(Boolean)
  const valid = (s: string | undefined) => { const n = Number(s); return s !== undefined && n >= 0 && n <= 100 ? n : null }
  if (inline) return valid(inline[1])
  const at = lines.findIndex((l) => /^bundle(?:rs?|d)?\b/i.test(l) && HOLDER_LABEL.test(l))
  if (at < 0) return null
  const before = PERCENT.exec(lines[at - 1] ?? '')
  const after = PERCENT.exec(lines[at + 1] ?? '')
  if (!before || !after) return valid((before ?? after)?.[1])
  let start = at
  while (start > 0 && (PERCENT.test(lines[start]!) ? HOLDER_LABEL : PERCENT).test(lines[start - 1]!)) start--
  return valid((PERCENT.test(lines[start]!) ? before : after)[1])
}

/**
 * The one browser window the desk controls. It only ever navigates and reads.
 * There is deliberately no code here that clicks, types or places an order.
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
  #queue: Promise<unknown> = Promise.resolve()
  #timer: NodeJS.Timeout | null = null
  #onChange: () => void
  constructor(onChange: () => void) { this.#onChange = onChange }
  get url() { return this.#page?.url() ?? null }
  #set(state: AxiomState, detail: string) {
    if (state === this.state && detail === this.detail) return
    this.state = state; this.detail = detail; this.#onChange()
  }

  /** Opens the chosen browser with a new, empty profile, so every launch needs a fresh sign-in. */
  async open(b: BrowserInfo) {
    await this.close()
    this.browserId = b.id
    this.#set('opening', `Opening ${b.name}.`)
    try {
      this.#profile = await mkdtemp(join(tmpdir(), 'trading-desk-'))
      this.#ownsBrowser = true
      const browser = await puppeteer.launch({ browser: b.engine === 'firefox' ? 'firefox' : 'chrome', executablePath: b.path, headless: false, userDataDir: this.#profile, defaultViewport: null, timeout: 45_000 })
      const page = (await browser.pages())[0] ?? (await browser.newPage())
      this.#adopt(browser, page)
      await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 45_000 })
      await this.#check()
    } catch (e) { await this.#fail(e) }
  }

  /** Takes over a browser the user already opened with remote control switched on. */
  async attach(b: BrowserInfo, port: number) {
    await this.close()
    this.browserId = b.id
    this.#set('opening', `Looking for ${b.name} on port ${port}.`)
    try {
      const browser = b.engine === 'firefox'
        ? await puppeteer.connect({ browserWSEndpoint: `ws://127.0.0.1:${port}/session`, protocol: 'webDriverBiDi', defaultViewport: null })
        : await puppeteer.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport: null })
      this.#ownsBrowser = false
      const page = (await browser.pages()).find((p) => isAxiom(p.url())) ?? (await browser.newPage())
      this.#adopt(browser, page)
      if (!isAxiom(page.url())) await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 45_000 })
      await this.#check()
    } catch (e) {
      await this.#fail(new Error(`Could not take over ${b.name}. Close it fully, open it again with the command shown, then try once more. (${(e as Error).message})`))
    }
  }

  #adopt(browser: Browser, page: Page) {
    this.#browser = browser
    this.#page = page
    this.#confirmed = false
    browser.once('disconnected', () => { if (this.#browser === browser) void this.close('The browser was closed.') })
    this.#timer = setInterval(() => void this.#check(), 2000)
  }
  async #fail(e: unknown) {
    const msg = (e as Error).message
    await this.close()
    this.#set('error', msg)
  }
  async #facts(): Promise<PageFacts | null> {
    try { return await this.#page!.evaluate(() => ({ title: document.title, text: document.body?.innerText ?? '', url: location.href })) } catch { return null }
  }
  async #check() {
    if (!this.#page) return
    // Sign-in may open a new tab or window; follow the newest Axiom tab if ours was closed.
    if (this.#page.isClosed()) {
      const next = (await this.#browser?.pages())?.findLast((p) => isAxiom(p.url()))
      if (!next) return void this.close('The Axiom tab was closed.')
      this.#page = next
    }
    const f = await this.#facts()
    if (!f) return
    if (!isAxiom(f.url)) return this.#set('waiting-for-sign-in', 'Finish signing in, then return to Axiom.')
    const r = readState(f)
    if (this.#confirmed && r.state !== 'signed-in' && !/human/.test(r.detail)) return this.#set('signed-in', 'You confirmed the sign-in. The desk is driving this window.')
    this.#set(r.state, r.detail)
  }
  /** For when Axiom changes its page and the sign-in is not recognised automatically. */
  confirmSignedIn() { if (this.#page) { this.#confirmed = true; void this.#check() } }

  /** Shows a coin in the user's window and reads its bundler share. null = could not read it. */
  showCoin(pairAddress: string): Promise<{ bundlerPct: number | null }> {
    const next = this.#queue.then(() => this.#readCoin(pairAddress))
    this.#queue = next
    return next
  }
  async #readCoin(pairAddress: string): Promise<{ bundlerPct: number | null }> {
    const page = this.#page
    if (!page || this.state !== 'signed-in' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pairAddress)) return { bundlerPct: null }
    try {
      await page.goto(`${HOME}meme/${pairAddress}`, { waitUntil: 'domcontentloaded', timeout: 12_000 })
      for (let i = 0; i < 12; i++) {
        await wait(500)
        const f = await this.#facts()
        const pct = f?.url.includes(pairAddress) ? parseBundlers(f.text) : null
        if (pct !== null) return { bundlerPct: pct }
      }
    } catch { /* a slow page is a missing number, not a crash */ }
    return { bundlerPct: null }
  }

  async close(detail = 'Not open.') {
    const browser = this.#browser
    const profile = this.#profile
    if (this.#timer) clearInterval(this.#timer)
    this.#browser = this.#page = this.#profile = this.#timer = null
    if (browser) await (this.#ownsBrowser ? browser.close() : browser.disconnect())?.catch?.(() => {})
    // Only ever deletes the temporary profile created in open().
    if (profile) await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {})
    this.#set('closed', detail)
  }
}

/** The command that opens a browser so the desk can take it over later. */
export function attachCommand(b: BrowserInfo, port: number): string {
  return b.engine === 'firefox'
    ? `"${b.path}" --remote-debugging-port ${port} https://axiom.trade/`
    : `"${b.path}" --remote-debugging-port=${port} --user-data-dir="%TEMP%\\trading-desk-${b.id}" https://axiom.trade/`
}

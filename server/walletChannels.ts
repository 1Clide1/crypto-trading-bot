import type { Settings } from '../shared/types.ts'
import type { Store } from './store.ts'

const MINUTE = 60_000
/** A free public page, so it is asked seldom. */
const EVERY_MS = 10 * MINUTE
/** Older messages are read once, a page at a time, to know more wallets from the start. */
const OLDER_PAGES = 15
const NEXT_PAGE_MS = 20_000
/** After each refusal it waits twice as long, up to this. */
const LONGEST_MS = 6 * 60 * MINUTE
const TIMEOUT_MS = 15_000
const LONGEST_NAME = 40

export interface NamedWallet {
  address: string
  label: string
}
export interface ChannelPage {
  wallets: NamedWallet[]
  /** The oldest message on the page, to ask for the ones before it. */
  oldest: number | null
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' }
const textOf = (html: string) =>
  html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:amp|lt|gt|quot);/g, (entity) => ENTITIES[entity] ?? entity)

/**
 * The wallets named in a public Telegram channel. Only an address behind "Wallet:" is taken, because
 * other addresses are coins. What the channel says about profit is not believed and not read.
 */
export function readChannel(html: string): ChannelPage {
  const messages = [...html.matchAll(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/g)]
  const found = new Map<string, string>()
  for (const [, message] of messages) {
    const text = textOf(message ?? '')
    const address = /\bWallet:\s*([1-9A-HJ-NP-Za-km-z]{32,44})\b/i.exec(text)?.[1]
    if (!address) continue
    const [start] = text.trim().split(/,|\n/)
    const label = (start ?? '')
      .replace(/[^\p{L}\p{N} _.-]/gu, '')
      .trim()
      .slice(0, LONGEST_NAME)
    if (!found.has(address)) found.set(address, label || 'no name')
  }
  const numbers = [...html.matchAll(/data-post="[^"/]+\/(\d+)"/g)].map(([, id]) => Number(id))
  return {
    wallets: [...found].map(([address, label]) => ({ address, label })),
    oldest: numbers.length ? Math.min(...numbers) : null,
  }
}

interface ChannelDeps {
  settings: () => Pick<Settings, 'walletChannels'>
  store: Pick<Store, 'hasReadHistory'>
  /** Adds the ones that are new, as wallets that still have to prove themselves. */
  add: (wallets: NamedWallet[], source: string) => void
  fetchPage?: (url: string) => Promise<string>
  now?: () => number
}
async function getPage(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok) throw new Error(`HTTP ${response.status} from t.me`)
  return response.text()
}

/** Reads public channels that name the wallets of traders. It sends nothing and signs in nowhere. */
export class WalletChannels {
  #deps: ChannelDeps
  #nextAt = 0
  #turn = 0
  /** For each channel: how many older pages were read, and where the next one begins. */
  #older = new Map<string, { pages: number; before: number | null }>()
  #isBusy = false
  #refusals = 0
  /** Why nothing can be read now, or null. */
  problem: string | null = null
  constructor(deps: ChannelDeps) {
    this.#deps = deps
  }

  async work(): Promise<void> {
    const now = (this.#deps.now ?? Date.now)()
    const { walletChannels: channels } = this.#deps.settings()
    // Without a channel there is nothing left to have a problem with.
    if (!channels.length) this.problem = null
    if (this.#isBusy || now < this.#nextAt || !channels.length || !this.#deps.store.hasReadHistory)
      return
    this.#isBusy = true
    const channel = channels[this.#turn++ % channels.length]!
    const past = this.#older.get(channel) ?? { pages: 0, before: null }
    const isOlder = past.before !== null && past.pages < OLDER_PAGES
    this.#nextAt = now + EVERY_MS
    try {
      const url = `https://t.me/s/${channel}${isOlder ? `?before=${past.before}` : ''}`
      const { wallets, oldest } = readChannel(await (this.#deps.fetchPage ?? getPage)(url))
      this.#deps.add(wallets, `telegram ${channel}`)
      const isFirst = past.before === null
      if (isFirst || isOlder) {
        const pages = past.pages + 1
        this.#older.set(channel, { pages, before: oldest ?? past.before })
        if (oldest !== null && pages < OLDER_PAGES) this.#nextAt = now + NEXT_PAGE_MS
      }
      this.#refusals = 0
      this.problem = null
    } catch (error) {
      this.#refusals++
      const waitMs = Math.min(LONGEST_MS, EVERY_MS * 2 ** this.#refusals)
      this.#nextAt = now + waitMs
      this.problem = `The channel ${channel} could not be read (${(error as Error).message}). The app tries again in ${Math.round(waitMs / MINUTE)} minutes.`
    } finally {
      this.#isBusy = false
    }
  }
}

import { walletProfit } from '../shared/walletProfit.ts'
import type { WalletProfit } from '../shared/walletProfit.ts'
import { interestIn, judgeWallet } from '../shared/wallets.ts'
import type { TrackedWallet, WalletInterest } from '../shared/wallets.ts'
import type { Candidate, Settings } from '../shared/types.ts'
import { BATCH, readMany, readSignatures, tradeIn } from './engine/walletTrades.ts'
import { inPlainWords } from './engine/http.ts'
import type { Store } from './store.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const LOOK_EVERY_MS = MINUTE
/** A few transactions a second, one after another, is what a free server can be asked for. */
const READ_EVERY_MS = 1_000
const AT_ONCE = 6
const MOST_TRIES = 5
/** The free server forgets what is older. */
const REMEMBERS_MS = 2 * DAY
const MOST_GAPS = 20
/** After a refusal the server is left alone for this long. */
const REFUSED_MS = MINUTE
const JUDGE_EVERY_MS = 5 * MINUTE
/** The most a server gives in one answer. */
const MOST_SIGNATURES = 1_000
/** Newer ones come first. What is left after this many is too old to matter. */
const MOST_WAITING = 20_000
/** A wallet that gets more than this in a day is sent coins by strangers all the time. */
const MOST_PER_DAY = 5_000
/** As many coins as the price source tells about at once. Prices need it more. */
const ONE_QUESTION = 90
/** Buys older than this say nothing about what is popular now. */
const POPULAR_MS = 6 * 60 * MINUTE

interface WatchDeps {
  store: Pick<
    Store,
    | 'reportIssue'
    | 'wallets'
    | 'saveWallet'
    | 'walletTrades'
    | 'saveWalletTrade'
    | 'health'
    | 'hasReadHistory'
  >
  settings: () => Pick<Settings, 'launchpads'>
  /** null: the price of SOL is not known, and then no trade has a value. */
  solUsd: () => number | null
  /** The launchpad of coins. null for a coin without one. */
  launchpadsOf: (mints: string[]) => Promise<Map<string, string | null>>
  read?: typeof readMany
  now?: () => number
}
interface Waiting {
  /** 0 for the newest of its wallet, 1 for the one before. */
  turn: number
  wallet: string
  signature: string
  at: number
  /** How often Solana did not answer about it. */
  tries: number
}

/**
 * Follows the wallets on the user's list. It reads what they sign on Solana, keeps the trades, and
 * says which coins several of them are in. That moves a coin up the feed and brings it in, and
 * every safety check still applies. It never causes a buy by itself.
 */
export class WalletWatch {
  #deps: WatchDeps
  #waiting: Waiting[] = []
  /** Read before, so nothing is read twice while the app runs. */
  #seen = new Set<string>()
  #launchpads = new Map<string, string | null>()
  #interest = new Map<string, WalletInterest>()
  /** What each wallet really made, worked out together with who counts. */
  profits = new Map<string, WalletProfit>()
  #lookedAt = 0
  /** When Solana last really answered about each wallet. */
  #answeredAt = new Map<string, number>()
  #readAt = 0
  #judgedAt = 0
  #isBusy = false
  #restsUntil = 0
  /** Why nothing can be read now, or null. */
  problem: string | null = null
  constructor(deps: WatchDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()
  #read = (questions: Parameters<typeof readMany>[0]) => (this.#deps.read ?? readMany)(questions)

  /** Coins people on the list bought lately. They join the feed when they pass its rules. */
  get popular(): string[] {
    const now = this.#now()
    return [...this.#interest]
      .filter(([, { lastBuyAt, holding }]) => holding > 0 && now - lastBuyAt < POPULAR_MS)
      .toSorted(([, left], [, right]) => right.bought - left.bought)
      .map(([mint]) => mint)
  }
  /** When Solana last answered about a wallet that is followed. null: not since the start. */
  get answeredAt(): number | null {
    const answers = [...this.#deps.store.wallets().values()].flatMap(({ address, status }) =>
      status === 'on' ? (this.#answeredAt.get(address) ?? []) : [],
    )
    return answers.length ? Math.max(...answers) : null
  }
  /** How many transactions still have to be read, about six a second. */
  get waiting(): number {
    return this.#waiting.length
  }
  fill(coins: Candidate[]): Candidate[] {
    return coins.map((coin) => {
      const wallets = this.#interest.get(coin.mint)
      return wallets ? { ...coin, wallets } : coin
    })
  }

  async work(): Promise<void> {
    const { store } = this.#deps
    const now = this.#now()
    if (this.#isBusy || !store.hasReadHistory || !store.wallets().size) return
    if (now < this.#restsUntil) return
    this.#isBusy = true
    try {
      if (now - this.#lookedAt >= LOOK_EVERY_MS) {
        this.#lookedAt = now
        await this.#look(now)
      } else if (this.#waiting.length && now - this.#readAt >= READ_EVERY_MS) {
        this.#readAt = now
        await this.#readNext(now)
      } else if (now - this.#judgedAt >= JUDGE_EVERY_MS) {
        this.#judgedAt = now
        await this.#judge(now)
      }
      this.problem = null
    } catch (error) {
      this.problem = inPlainWords((error as Error).message)
      this.#restsUntil = now + REFUSED_MS
    } finally {
      this.#isBusy = false
    }
  }

  /** What did the wallets sign since the last look? */
  async #look(now: number) {
    const { store } = this.#deps
    const wallets = [...store.wallets().values()].filter(
      ({ status }) => status === 'on' || status === 'candidate',
    )
    const groups = Array.from({ length: Math.ceil(wallets.length / BATCH) }, (_, index) =>
      wallets.slice(index * BATCH, (index + 1) * BATCH),
    )
    for (const group of groups) {
      const answers = await this.#read(
        group.map(({ address }) => ({
          method: 'getSignaturesForAddress',
          params: [address, { limit: MOST_SIGNATURES }],
        })),
      )
      group.forEach((wallet, index) => this.#queue(wallet, answers[index], now))
    }
    this.#waiting = this.#waiting
      // Every wallet gets its turn. Otherwise the few that strangers flood with coins come first.
      .toSorted((left, right) => left.turn - right.turn || right.at - left.at)
      .slice(0, MOST_WAITING)
    this.#refresh(now)
  }
  #queue(wallet: TrackedWallet, answer: unknown, now: number) {
    // No answer is not the same as nothing signed. The next look asks again.
    if (!Array.isArray(answer)) return
    this.#answeredAt.set(wallet.address, now)
    const signed = readSignatures(answer)
    const oldest = signed.at(-1)
    this.#noteGap(wallet, now, signed.length >= MOST_SIGNATURES ? (oldest?.at ?? now) : null)
    const perDay = oldest ? (signed.length / Math.max(now - oldest.at, 1)) * DAY : 0
    if (signed.length > MOST_SIGNATURES / 2 && perDay > MOST_PER_DAY)
      return this.#deps.store.saveWallet({
        ...{ ...wallet, status: 'dropped' },
        note: 'Gets thousands of transactions a day, too many to read for free',
      })
    const fresh = signed.filter(
      ({ signature, at }) =>
        at > wallet.readTo && !this.#seen.has(`${signature}:${wallet.address}`),
    )
    for (const [turn, { signature, at }] of fresh.entries()) {
      this.#seen.add(`${signature}:${wallet.address}`)
      this.#waiting.push({ wallet: wallet.address, signature, at, turn, tries: 0 })
    }
  }

  /** Sales while nobody watched are unknown, which is not the same as never sold. */
  #noteGap(wallet: TrackedWallet, now: number, seenBackTo: number | null) {
    const { readTo, gaps = [] } = wallet
    const isForgotten = now - readTo > REMEMBERS_MS
    const isTooMany = seenBackTo !== null && seenBackTo > readTo
    if (!readTo || !(isForgotten || isTooMany) || gaps.includes(readTo)) return
    this.#deps.store.saveWallet({ ...wallet, gaps: [...gaps, readTo].slice(-MOST_GAPS) })
  }

  async #readNext(now: number) {
    const solUsd = this.#deps.solUsd()
    if (solUsd === null) return
    for (const entry of this.#waiting.slice(0, AT_ONCE)) {
      const { wallet, signature, at } = entry
      const options = {
        ...{ encoding: 'jsonParsed', commitment: 'confirmed' },
        maxSupportedTransactionVersion: 1,
      }
      const [answer] = await this.#read([
        { method: 'getTransaction', params: [signature, options] },
      ])
      // Taken from the list only now, so a refusal loses nothing.
      this.#waiting.shift()
      if (answer === null) {
        // The server does not have it yet, or had a problem with just this one.
        const tries = entry.tries + 1
        if (tries < MOST_TRIES) this.#waiting.push({ ...entry, tries })
        else this.#deps.store.reportIssue('wallet trade', 'Solana never answered', { signature })
        continue
      }
      const trade = tradeIn(answer, wallet, solUsd)
      if (trade) this.#deps.store.saveWalletTrade({ signature, wallet, at, seenAt: now, ...trade })
    }
    this.#refresh(now)
  }
  #refresh(now: number) {
    const { store } = this.#deps
    this.#interest = interestIn(
      store.walletTrades(),
      store.wallets(),
      now,
      (wallet) => this.profits.get(wallet)?.verdict ?? 'unknown',
    )
  }

  /** Who counts is decided again and again, from what each wallet really did. */
  async #judge(now: number) {
    const { store, launchpadsOf, settings } = this.#deps
    const trades = store.walletTrades()
    const unknown = [...new Set(trades.map(({ mint }) => mint))].filter(
      (mint) => !this.#launchpads.has(mint),
    )
    for (const [mint, id] of unknown.length
      ? await launchpadsOf(unknown.slice(0, ONE_QUESTION))
      : [])
      this.#launchpads.set(mint, id)
    const { launchpads } = settings()
    const byWallet = Map.groupBy(trades, ({ wallet }) => wallet)
    const isOn = (id: string) => launchpads[id] === 'full'
    this.profits = new Map(
      [...byWallet].map(([address, own]) => [
        address,
        walletProfit(own, now, store.wallets().get(address)?.gaps),
      ]),
    )
    const stillWaiting = new Set(this.#waiting.map(({ wallet }) => wallet))
    for (const wallet of store.wallets().values()) {
      const own = byWallet.get(wallet.address) ?? []
      if (wallet.status === 'dropped' && !own.length) continue
      const judged = judgeWallet(wallet, own, this.#launchpads, isOn, now)
      // Until everything it signed was read, the next start of the app has to look at it again.
      const answeredAt = this.#answeredAt.get(wallet.address)
      const readTo =
        answeredAt === undefined || stillWaiting.has(wallet.address)
          ? wallet.readTo
          : answeredAt - MINUTE
      const next = { ...wallet, ...judged, readTo: Math.max(wallet.readTo, readTo) }
      if (JSON.stringify(next) !== JSON.stringify(wallet)) store.saveWallet(next)
    }
    this.#refresh(now)
  }
}

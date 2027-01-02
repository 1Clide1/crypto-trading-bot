import { randomUUID } from 'node:crypto'
import { MIN_MCAP_USD, whyNotShown } from '../shared/coinRules.ts'
import type { BundlerCheck, Candidate, Settings } from '../shared/types.ts'
import { liveRead, scanHoldings, scanLaunch } from './engine/bundlers.ts'
import type { Holdings } from './engine/bundlers.ts'
import type { Store } from './store.ts'

const MINUTE = 60_000
/** Holdings are read again after this long, and after twice as long they no longer count. */
export const REFRESH_MS = 10 * MINUTE
const OLD_MS = 2 * REFRESH_MS
/** Right before a buy, a scan this young is not repeated. */
const JUST_NOW_MS = MINUTE
/** One coin at a time, so prices and stops always have room on the free servers. */
const EVERY_MS = 8_000
const RETRY_MS = 5 * MINUTE
/** A coin is on screen if it was in a list this recently. */
const SEEN_MS = 2 * MINUTE
/** A smaller change than this is noise. */
const MOVED_PCT = 0.1

interface ScanDeps {
  store: Pick<Store, 'bundlerChecks' | 'saveBundlerCheck' | 'hasReadHistory'>
  settings: () => Pick<Settings, 'launchpads'>
  holdings?: (mint: string) => Promise<Holdings>
  launch?: (mint: string, launchpadId: string | null) => Promise<number>
  now?: () => number
}

function directionOf(heldPct: number, before: number | null | undefined) {
  if (before == null) return null
  return heldPct > before + MOVED_PCT
    ? 'buying'
    : heldPct < before - MOVED_PCT
      ? 'selling'
      : 'steady'
}

/**
 * Knows for every coin in the feed how much of it wallets hold that are probably run by one person.
 * What could not be measured, or is old, is unknown, and an unknown coin is never bought.
 */
export class BundlerScans {
  #deps: ScanDeps
  #seen = new Map<string, { coin: Candidate; at: number }>()
  #running = new Map<string, Promise<BundlerCheck>>()
  #failedAt = new Map<string, number>()
  #launchFailedAt = new Map<string, number>()
  #askedAt = 0
  #isBusy = false
  constructor(deps: ScanDeps) {
    this.#deps = deps
  }
  #now = () => (this.#deps.now ?? Date.now)()

  /** Fills in what is known, and remembers which coins are on screen. */
  fill(coins: Candidate[]): Candidate[] {
    const now = this.#now()
    const settings = this.#deps.settings()
    return coins.map((coin) => {
      if (whyNotShown(coin, settings) === null) this.#seen.set(coin.mint, { coin, at: now })
      return this.#with(coin, this.#deps.store.bundlerChecks().get(coin.mint))
    })
  }
  #with(coin: Candidate, check: BundlerCheck | undefined): Candidate {
    if (!check) return { ...coin, bundledPct: null }
    const isOld = this.#now() - check.at > OLD_MS
    return { ...coin, bundlers: check, bundledPct: isOld ? null : check.heldPct }
  }

  /** Measures now, for a coin that may be bought. */
  async measure(coin: Candidate): Promise<Candidate> {
    const last = this.#deps.store.bundlerChecks().get(coin.mint)
    const isRecent = last?.heldPct != null && this.#now() - last.at < JUST_NOW_MS
    return this.#with(coin, isRecent ? last : await this.#scan(coin))
  }

  /** Two that ask for the same coin at once share one scan. */
  #scan(coin: Candidate): Promise<BundlerCheck> {
    const running = this.#running.get(coin.mint)
    if (running) return running
    const scan = this.#scanNow(coin).finally(() => this.#running.delete(coin.mint))
    this.#running.set(coin.mint, scan)
    return scan
  }
  async #scanNow({ mint, symbol }: Candidate): Promise<BundlerCheck> {
    const found = await (this.#deps.holdings ?? scanHoldings)(mint).catch(
      (error: unknown) => error as Error,
    )
    // Read only now: the launch may have been measured in the meantime.
    const before = this.#deps.store.bundlerChecks().get(mint)
    const isKnown = !(found instanceof Error)
    if (isKnown) this.#failedAt.delete(mint)
    else this.#failedAt.set(mint, this.#now())
    const check: BundlerCheck = {
      id: randomUUID(),
      mint,
      symbol,
      at: this.#now(),
      wallets: isKnown ? found.groups.reduce((total, { wallets }) => total + wallets, 0) : null,
      groups: isKnown ? found.groups : null,
      heldPct: isKnown ? found.heldPct : null,
      launchBoughtPct: before?.launchBoughtPct ?? null,
      direction: isKnown ? directionOf(found.heldPct, before?.heldPct) : null,
      problem: isKnown ? null : found.message.slice(0, 200),
    }
    this.#deps.store.saveBundlerCheck(check)
    return check
  }
  async #scanLaunch({ mint, launchpadId }: Candidate) {
    try {
      const pct = await (this.#deps.launch ?? scanLaunch)(mint, launchpadId)
      // Holdings may have been read again while this took its time.
      const latest = this.#deps.store.bundlerChecks().get(mint)
      if (latest)
        this.#deps.store.saveBundlerCheck({ ...latest, id: randomUUID(), launchBoughtPct: pct })
    } catch {
      this.#launchFailedAt.set(mint, this.#now())
    }
  }

  /** Scans the coin that has waited longest, when it is time for the next. */
  async work(): Promise<void> {
    const now = this.#now()
    if (this.#isBusy || now - this.#askedAt < EVERY_MS || !this.#deps.store.hasReadHistory) return
    for (const [mint, { at }] of this.#seen) if (now - at > SEEN_MS) this.#seen.delete(mint)
    const known = this.#deps.store.bundlerChecks()
    const checkedAt = (mint: string) => known.get(mint)?.at ?? 0
    const coins = [...this.#seen.values()]
      .map(({ coin }) => coin)
      .sort(
        (left, right) =>
          Number(right.mcapUsd >= MIN_MCAP_USD) - Number(left.mcapUsd >= MIN_MCAP_USD),
      )
    const [due] = coins
      .filter(
        ({ mint }) =>
          now - checkedAt(mint) >= REFRESH_MS && now - (this.#failedAt.get(mint) ?? 0) >= RETRY_MS,
      )
      .toSorted(
        (left, right) =>
          Number(right.mcapUsd >= MIN_MCAP_USD) - Number(left.mcapUsd >= MIN_MCAP_USD) ||
          checkedAt(left.mint) - checkedAt(right.mint),
      )
    // How it was bought at launch never changes, so that waits until nothing else is due.
    const launch = coins.find(
      ({ mint }) =>
        known.get(mint)?.launchBoughtPct === null &&
        now - (this.#launchFailedAt.get(mint) ?? 0) >= 24 * 60 * MINUTE,
    )
    if (!due && !launch) return
    this.#isBusy = true
    this.#askedAt = now
    try {
      if (launch && launch.mcapUsd >= MIN_MCAP_USD && due && due.mcapUsd < MIN_MCAP_USD)
        await this.#scanLaunch(launch)
      else if (due) await this.#scan(due)
      else if (launch) await this.#scanLaunch(launch)
    } finally {
      this.#isBusy = false
    }
  }
}

/** For places that need one number and no memory, such as a test with real coins. */
export const measureNow = (mint: string) => scanHoldings(mint, liveRead)

import type { WalletProfit } from './walletProfit.ts'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR

/** candidate: still being checked. on: its trades count. off: the user's choice. dropped: a bot, or silent. */
export type WalletStatus = 'candidate' | 'on' | 'off' | 'dropped'
export interface TrackedWallet {
  address: string
  /** The name the user gave it. */
  label: string
  /** Which list it came from. */
  sources: string[]
  status: WalletStatus
  /** Why it has that status, in words. */
  note: string
  trades30d: number
  /** Confirmed trades by the launchpad of the coin, in percent. */
  split: Record<string, number>
  addedAt: number
  /** Up to when all its transactions were read. */
  readTo: number
  /** When the app stopped watching for longer than the server remembers. */
  gaps?: number[]
}
/** Signed by the wallet itself, with money against it. Gifts and transfers never count. */
export interface WalletTrade {
  signature: string
  wallet: string
  mint: string
  side: 'buy' | 'sell'
  at: number
  /** When this app saw it. Nobody could have copied it sooner. */
  seenAt: number
  tokens: number
  priceUsd: number
  amountUsd: number
}
export interface WalletRow extends Pick<
  TrackedWallet,
  'address' | 'label' | 'status' | 'note' | 'trades30d' | 'split'
> {
  lastTradeAt: number | null
  /** Different coins it bought whose next hours are known, and how many gained 10% first. */
  graded: number
  up: number
  profit: WalletProfit
  sources: string[]
}

export const WALLET_RULES = {
  days: 30,
  leastTrades: 20,
  /** In coins from launchpads that are on. */
  leastSharePct: 80,
  /** More than this is a program, which nobody can follow. */
  mostTradesPerDay: 400,
  /** Before this many known results, every wallet counts the same. */
  enoughGraded: 20,
} as const

/** Words that say which of somebody's wallets it is, not who it is. */
const NOT_A_NAME = new Set(['new', 'wallet', 'side', 'main', 'fomo', 'pump', 'multi', 'the', 'eth'])
/**
 * "sun 1", "sun 3" and "SunMain" are one person by the names the user gave them, so they count once.
 * Only these names are compared: nothing is looked up about who owns a wallet.
 */
export function personOf({ label, address }: Pick<TrackedWallet, 'label' | 'address'>): string {
  const words = label
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .split(/[^a-z]+/)
    .map((word) => word.replace(/(?<=.{3})(?:main|side)$/, ''))
    .filter((word) => word && !NOT_A_NAME.has(word))
  return words.join('') || address
}

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
/**
 * Reads a pasted list: an export of a wallet tracker, or lines with an address and a name. Whatever
 * is no Solana address is counted and left out.
 */
export function parseWallets(text: string): {
  wallets: Pick<TrackedWallet, 'address' | 'label'>[]
  skipped: number
} {
  const found = new Map<string, string>()
  const skipped = { count: 0 }
  const add = (address: string, label: string) => {
    if (!ADDRESS.test(address)) skipped.count++
    else if (!found.has(address)) found.set(address, label.trim().slice(0, 60) || 'no name')
  }
  // The programs that export such lists write the name before or after the address.
  const entries = /\{[^{}]*\}/g
  for (const [entry] of text.matchAll(entries)) {
    const address = /"(?:trackedWalletAddress|address)"\s*:\s*"([^"]+)"/.exec(entry)?.[1]
    if (address) add(address, /"(?:name|label)"\s*:\s*"([^"]*)"/.exec(entry)?.[1] ?? '')
  }
  for (const line of text.replace(entries, '').split('\n')) {
    const [address, ...name] = line.trim().split(/[\s,;]+/)
    if (address && (ADDRESS.test(address) || /^0x[0-9a-f]{40}$/i.test(address)))
      add(address, name.join(' '))
  }
  return {
    wallets: [...found].map(([address, label]) => ({ address, label })),
    skipped: skipped.count,
  }
}

/** What tracked wallets do with one coin. A clue about what is popular, never a reason to buy. */
export interface WalletInterest {
  /** Of those who hold it, how many were found to really make money. */
  confirmed: number
  /** Different people who bought in the last day. */
  bought: number
  holding: number
  /** Who sold in the last hour. */
  selling: number
  lastBuyAt: number
}
const RECENT_MS = DAY
const SELLING_MS = HOUR
/** Less than this part left counts as sold. */
const DUST = 0.05

/** Which coins the wallets that count are in, by coin. */
export function interestIn(
  trades: WalletTrade[],
  wallets: ReadonlyMap<string, TrackedWallet>,
  now: number,
  /** What is known about each wallet's own results. */
  verdictOf: (wallet: string) => WalletProfit['verdict'] = () => 'unknown',
): Map<string, WalletInterest> {
  const counted = trades.filter(
    ({ wallet, at }) =>
      wallets.get(wallet)?.status === 'on' &&
      now - at < RECENT_MS &&
      // Following someone who loses money is worse than following nobody.
      verdictOf(wallet) !== 'losing',
  )
  return new Map(
    [...Map.groupBy(counted, ({ mint }) => mint)].flatMap(([mint, own]) => {
      const buys = own.filter(({ side }) => side === 'buy')
      if (!buys.length) return []
      const people = Map.groupBy(own, ({ wallet }) => personOf(wallets.get(wallet)!))
      const total = (list: WalletTrade[], side: WalletTrade['side']) =>
        list.filter((trade) => trade.side === side).reduce((sum, { tokens }) => sum + tokens, 0)
      const buyers = [...people.values()].filter((list) => total(list, 'buy') > 0)
      const holders = buyers.filter((list) => total(list, 'sell') < total(list, 'buy') * (1 - DUST))
      const interest: WalletInterest = {
        bought: buyers.length,
        holding: holders.length,
        confirmed: holders.filter((list) =>
          list.some(({ wallet }) => verdictOf(wallet) === 'confirmed'),
        ).length,
        selling: [...people.values()].filter((list) =>
          list.some(({ side, at }) => side === 'sell' && now - at < SELLING_MS),
        ).length,
        lastBuyAt: Math.max(...buys.map(({ at }) => at)),
      }
      return [[mint, interest] as const]
    }),
  )
}

const share = (count: number, of: number) => (of ? (count / of) * 100 : 0)
/** Whether a wallet's trades count, from what it really did. The user's own "off" always stays. */
export function judgeWallet(
  wallet: Pick<TrackedWallet, 'status'>,
  trades: WalletTrade[],
  /** The launchpad of each coin. Missing: not known. */
  launchpadOf: ReadonlyMap<string, string | null>,
  isOn: (launchpadId: string) => boolean,
  now: number,
): Pick<TrackedWallet, 'status' | 'note' | 'trades30d' | 'split'> {
  const { days, leastTrades, leastSharePct, mostTradesPerDay } = WALLET_RULES
  const recent = trades.filter(({ at }) => now - at < days * DAY)
  const launchpads = recent.map(({ mint }) => launchpadOf.get(mint) ?? 'unknown')
  const split = Object.fromEntries(
    [...Map.groupBy(launchpads, (id) => id)].map(([id, own]) => [
      id,
      Math.round(share(own.length, launchpads.length)),
    ]),
  )
  const fits = share(launchpads.filter(isOn).length, launchpads.length)
  const span = Math.max(1, (now - Math.min(now, ...recent.map(({ at }) => at))) / DAY)
  const known = { trades30d: recent.length, split }
  if (wallet.status === 'off') return { ...known, status: 'off', note: 'You switched it off' }
  if (recent.length / span > mostTradesPerDay)
    return { ...known, status: 'dropped', note: 'Trades so often that it must be a program' }
  if (recent.length < leastTrades)
    return {
      ...known,
      status: 'candidate',
      note: `${recent.length} of the ${leastTrades} trades it needs in ${days} days`,
    }
  if (fits < leastSharePct)
    return {
      ...known,
      status: 'candidate',
      note: `Only ${Math.round(fits)}% of its trades are in coins from your launchpads`,
    }
  return { ...known, status: 'on', note: `${recent.length} trades in ${days} days` }
}

import { address, getAddressEncoder, getProgramDerivedAddress } from '@solana/kit'
import type { Address } from '@solana/kit'
import { rpc, rpcResult } from '../live/rpc.ts'
import type { LinkedGroup } from '../../shared/types.ts'
import { asRecord, fetchJson, num, str } from './http.ts'

const TOKEN_ACCOUNTS = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const PUMP = address('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P')
const PER_REQUEST = 100
/** More would use up what Solana's public server allows, so such coins stay unknown. */
const MOST_WALLETS = 3_000
/** Where a token account keeps its balance: eight bytes, 64 bytes in. */
const BALANCE = { offset: 64, length: 8 }
const PER_PAGE = 1_000
/** A quick coin fills its curve with tens of thousands of trades. */
const MOST_PAGES = 45
/** Buyers this many slots after the coin was made, about a second, came together. */
const TOGETHER_SLOTS = 2
const MOST_LAUNCH_TRADES = 60
/** Launchpad programs and pools that touch every coin, so they link nobody. */
const LEAVE_OUT = new Set<string>([
  PUMP,
  'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj',
  'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN',
  'BAGSB9TpGrZxQbEsrEznv5jXXdwyP6AXerN8aVRiAmcv',
  '5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG',
  '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1',
  'MoonCVVNZFSYkqNXP6bxHLPL6QQJiMagDL3qcqUQTrG',
])

/** Where the scan reads from. Every answer is checked, because all of it comes from outside. */
export interface BundlerRead {
  graph: (mint: string) => Promise<unknown>
  mintInfo: (mint: string) => Promise<unknown>
  balances: (accounts: string[]) => Promise<unknown>
  /** Newest first. */
  signatures: (account: string, before: string | null) => Promise<unknown>
  transaction: (signature: string) => Promise<unknown>
  /** Lets prices and stops go first between two questions. */
  rest: () => Promise<void>
}
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const PATIENCE_MS = 25_000
export const liveRead: BundlerRead = {
  graph: (mint) =>
    fetchJson(`https://api.rugcheck.xyz/v1/tokens/${mint}/insiders/graph`, { minIntervalMs: 250 }),
  mintInfo: (mint) => rpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }]),
  balances: (accounts) =>
    rpc('getMultipleAccounts', [accounts, { encoding: 'base64', dataSlice: BALANCE }]),
  signatures: (account, before) =>
    rpcResult(
      'getSignaturesForAddress',
      [account, { limit: PER_PAGE, ...(before ? { before } : {}) }],
      { timeoutMs: PATIENCE_MS },
    ),
  transaction: (signature) =>
    rpcResult(
      'getTransaction',
      [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }],
      { timeoutMs: PATIENCE_MS },
    ),
  rest: () => pause(350),
}

/** What linked wallets hold now. Throws when any part could not be read: a part is not a result. */
export interface Holdings {
  heldPct: number
  groups: LinkedGroup[]
}

/** The groups of wallets that RugCheck saw sending the coin to each other. */
export function groupsIn(graph: unknown): string[][] {
  if (graph === null) return []
  const unreadable = () => new Error('RugCheck did not say which wallets are linked.')
  if (!Array.isArray(graph)) throw unreadable()
  return graph.flatMap((network) => {
    const nodes = asRecord(network)?.nodes
    // Skipping what cannot be read would make a coin look safer than it is.
    if (!Array.isArray(nodes)) throw unreadable()
    const wallets = nodes.map((node) => {
      const id = str(asRecord(node)?.id)
      if (!id) throw unreadable()
      return id
    })
    const own = [...new Set(wallets)].filter((wallet) => !LEAVE_OUT.has(wallet))
    return own.length >= 2 ? [own] : []
  })
}

const chunks = <Item>(items: Item[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, index * size + size),
  )

function balanceOf(account: unknown): bigint {
  // Solana answers null for a wallet that never held the coin or closed its account.
  if (account === null) return 0n
  const data = asRecord(account)?.data
  const encoded = Array.isArray(data) ? data[0] : null
  if (typeof encoded !== 'string')
    throw new Error('The balance of a linked wallet is not readable.')
  return Buffer.from(encoded, 'base64').readBigUInt64LE()
}

const shareOf = (part: bigint, supply: bigint) =>
  Math.min(100, (Number(part) / Number(supply)) * 100)

async function supplyOf(mint: string, read: BundlerRead) {
  const account = asRecord(await read.mintInfo(mint))
  const info = asRecord(asRecord(asRecord(account?.data)?.parsed)?.info)
  const [supply, program] = [str(info?.supply), str(account?.owner)]
  if (!supply || !program || !(BigInt(supply) > 0n))
    throw new Error('Solana did not say how much of the coin exists.')
  return { supply: BigInt(supply), program }
}

export async function scanHoldings(mint: string, read: BundlerRead = liveRead): Promise<Holdings> {
  const groups = groupsIn(await read.graph(mint))
  const wallets = [...new Set(groups.flat())]
  if (!wallets.length) return { heldPct: 0, groups: [] }
  if (wallets.length > MOST_WALLETS) throw new Error('Too many linked wallets to measure.')
  const { supply, program } = await supplyOf(mint, read)
  const encoder = getAddressEncoder()
  const accounts = await Promise.all(
    wallets.map(async (wallet) => {
      const seeds = [wallet, program, mint].map((part) => encoder.encode(address(part)))
      return (await getProgramDerivedAddress({ programAddress: TOKEN_ACCOUNTS, seeds }))[0]
    }),
  )
  const held = new Map<string, bigint>()
  for (const [index, batch] of chunks(accounts, PER_REQUEST).entries()) {
    if (index) await read.rest()
    const answer = await read.balances(batch)
    if (!Array.isArray(answer) || answer.length !== batch.length)
      throw new Error('Solana did not give every balance.')
    for (const [place, account] of answer.entries())
      held.set(wallets[index * PER_REQUEST + place]!, balanceOf(account))
  }
  const sum = (some: string[]) => some.reduce((total, wallet) => total + held.get(wallet)!, 0n)
  return {
    heldPct: shareOf(sum(wallets), supply),
    groups: groups
      .map((own) => ({ wallets: own.length, heldPct: shareOf(sum(own), supply) }))
      .toSorted((left, right) => right.heldPct - left.heldPct),
  }
}

interface Trade {
  signature: string
  slot: number
}
const tradesIn = (rows: unknown[]): Trade[] =>
  rows.flatMap((row) => {
    const trade = asRecord(row)
    const [signature, slot] = [str(trade?.signature), num(trade?.slot)]
    return signature && slot !== null ? [{ signature, slot }] : []
  })

/** Goes back page by page to the moment the coin was made. */
async function firstTrades(account: string, read: BundlerRead): Promise<Trade[]> {
  const back = async (before: string | null, newer: Trade[], page: number): Promise<Trade[]> => {
    const rows = await read.signatures(account, before)
    if (!Array.isArray(rows)) throw new Error('Solana did not list the first trades.')
    const readable = tradesIn(rows)
    const known = [...newer, ...readable].slice(-PER_PAGE)
    // The page itself says whether there is more, not how much of it could be read.
    if (rows.length < PER_PAGE) {
      // The one that is missing may have been the very first.
      if (readable.length < rows.length) throw new Error('A first trade could not be read.')
      return known
    }
    if (page >= MOST_PAGES) throw new Error('Too many trades to find the first ones.')
    const oldest = str(asRecord(rows.at(-1))?.signature)
    if (!oldest) throw new Error('Solana did not say where the next page begins.')
    await read.rest()
    return back(oldest, known, page + 1)
  }
  return back(null, [], 1)
}

/** Who got more of the coin in a trade, and how much. */
function boughtIn(trade: unknown, mint: string): [wallet: string, amount: bigint][] {
  const meta = asRecord(asRecord(trade)?.meta)
  if (!meta) throw new Error('One of the first trades could not be read.')
  if (meta.err) return []
  const balances = (rows: unknown) =>
    (Array.isArray(rows) ? rows : []).flatMap((row): [string, bigint][] => {
      const entry = asRecord(row)
      const [owner, amount] = [str(entry?.owner), str(asRecord(entry?.uiTokenAmount)?.amount)]
      return str(entry?.mint) === mint && owner && amount ? [[owner, BigInt(amount)]] : []
    })
  const before = new Map(balances(meta.preTokenBalances))
  return balances(meta.postTokenBalances).flatMap(([owner, amount]): [string, bigint][] => {
    const gained = amount - (before.get(owner) ?? 0n)
    return gained > 0n && !LEAVE_OUT.has(owner) ? [[owner, gained]] : []
  })
}

async function curveOf(mint: Address): Promise<string> {
  const seeds = [Buffer.from('bonding-curve'), getAddressEncoder().encode(mint)]
  return (await getProgramDerivedAddress({ programAddress: PUMP, seeds }))[0]
}

/**
 * The share of a coin that was bought in the moment it was made. That never changes, so it is read
 * once. Throws when it could not be measured.
 */
export async function scanLaunch(
  mint: string,
  launchpadId: string | null,
  read: BundlerRead = liveRead,
): Promise<number> {
  const curve = launchpadId === 'pump-fun' ? await curveOf(address(mint)) : null
  // A curve is only used until it is full, so its first trade is found much sooner.
  const trades = await firstTrades(curve ?? mint, read)
  const first = trades.at(-1)
  if (!first) throw new Error('The coin has no trades yet.')
  const together = trades.filter(({ slot }) => slot <= first.slot + TOGETHER_SLOTS)
  if (together.length > MOST_LAUNCH_TRADES)
    throw new Error('Too many trades in the first second to measure.')
  const { supply } = await supplyOf(mint, read)
  const bought = new Map<string, bigint>()
  for (const { signature } of together) {
    await read.rest()
    for (const [wallet, amount] of boughtIn(await read.transaction(signature), mint))
      if (wallet !== curve) bought.set(wallet, (bought.get(wallet) ?? 0n) + amount)
  }
  // Only where the address of the curve is not known: whoever got most of the supply is the curve.
  const amounts = [...bought.values()].filter((amount) => curve !== null || amount * 2n <= supply)
  return shareOf(
    amounts.reduce((total, amount) => total + amount, 0n),
    supply,
  )
}

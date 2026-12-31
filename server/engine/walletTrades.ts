import type { WalletTrade } from '../../shared/wallets.ts'
import { asRecord, num, str } from './http.ts'

/**
 * Free and needs no key. It knows about the last two days. It answers many questions about what a
 * wallet signed in one go, but only one about a transaction.
 */
const RPC = 'https://solana-rpc.publicnode.com'
export const BATCH = 20
const TIMEOUT_MS = 15_000

const SOL = 'So11111111111111111111111111111111111111112'
const DOLLARS = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
])
const LAMPORTS = 1e9
/** A smaller sum is a fee or the deposit for an account, not the price of something. */
const LEAST_USD = 1

/** One answer for each question, in order. null: that one was not answered. */
export async function readMany(
  questions: { method: string; params: unknown[] }[],
  ask: typeof fetch = fetch,
): Promise<unknown[]> {
  const response = await ask(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(questions.map((question, id) => ({ jsonrpc: '2.0', id, ...question }))),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`Solana answered with HTTP ${response.status}.`)
  const answers: unknown = await response.json()
  const byId = new Map(
    (Array.isArray(answers) ? answers : []).map((answer) => {
      const record = asRecord(answer)
      return [num(record?.['id']), record?.['result'] ?? null]
    }),
  )
  return questions.map((_question, id) => byId.get(id) ?? null)
}

export interface Signed {
  signature: string
  at: number
}
/** Transactions that worked, newest first. */
export function readSignatures(answer: unknown): Signed[] {
  return (Array.isArray(answer) ? answer : []).flatMap((entry) => {
    const record = asRecord(entry)
    const [signature, seconds] = [str(record?.['signature']), num(record?.['blockTime'])]
    return signature && seconds !== null && record?.['err'] === null
      ? [{ signature, at: seconds * 1000 }]
      : []
  })
}

/** What the wallet holds of each coin in one of the two lists of a transaction. */
function balancesOf(list: unknown, wallet: string): Map<string, number> {
  const balances = new Map<string, number>()
  for (const entry of Array.isArray(list) ? list : []) {
    const record = asRecord(entry)
    const mint = str(record?.['mint'])
    const amount = Number(str(asRecord(record?.['uiTokenAmount'])?.['uiAmountString']) ?? NaN)
    if (record?.['owner'] === wallet && mint && Number.isFinite(amount))
      balances.set(mint, (balances.get(mint) ?? 0) + amount)
  }
  return balances
}

/**
 * The trade in a transaction, or null when it is none. The wallet has to have signed it, exactly
 * one coin went one way and money went the other. Strangers send worthless coins to well-known
 * wallets all day, and none of that may look like a buy.
 */
export function tradeIn(
  transaction: unknown,
  wallet: string,
  solUsd: number,
): Pick<WalletTrade, 'mint' | 'side' | 'tokens' | 'priceUsd' | 'amountUsd'> | null {
  const record = asRecord(transaction)
  const meta = asRecord(record?.['meta'])
  const keys = asRecord(asRecord(record?.['transaction'])?.['message'])?.['accountKeys']
  if (!meta || meta['err'] !== null || !Array.isArray(keys)) return null
  const accounts = keys.map(asRecord)
  const place = accounts.findIndex((key) => key?.['pubkey'] === wallet)
  if (place < 0 || accounts[place]?.['signer'] !== true) return null

  const [before, after] = [
    balancesOf(meta['preTokenBalances'], wallet),
    balancesOf(meta['postTokenBalances'], wallet),
  ]
  const changes = [...new Set([...before.keys(), ...after.keys()])].map(
    (mint) => [mint, (after.get(mint) ?? 0) - (before.get(mint) ?? 0)] as const,
  )
  const lamports = (field: string) => {
    const list = meta[field]
    return Array.isArray(list) ? (num(list[place]) ?? 0) : 0
  }
  // The first to sign pays the network, which is not part of the price.
  const fee = place === 0 ? (num(meta['fee']) ?? 0) : 0
  const sol =
    (lamports('postBalances') - lamports('preBalances') + fee) / LAMPORTS +
    (changes.find(([mint]) => mint === SOL)?.[1] ?? 0)
  const dollars = changes
    .filter(([mint]) => DOLLARS.has(mint))
    .reduce((total, [, change]) => total + change, 0)
  const receivedUsd = sol * solUsd + dollars

  const coins = changes.filter(
    ([mint, change]) => mint !== SOL && !DOLLARS.has(mint) && change !== 0,
  )
  const [coin] = coins
  if (!coin || coins.length > 1 || Math.abs(receivedUsd) < LEAST_USD) return null
  const [mint, change] = coin
  if (change > 0 === receivedUsd > 0) return null
  const [tokens, amountUsd] = [Math.abs(change), Math.abs(receivedUsd)]
  return {
    ...{ mint, side: change > 0 ? 'buy' : 'sell', tokens, amountUsd },
    priceUsd: amountUsd / tokens,
  }
}

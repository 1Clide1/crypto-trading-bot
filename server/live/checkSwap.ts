import {
  getAddressEncoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  getTransactionDecoder,
} from '@solana/kit'
import type { Address } from '@solana/kit'
import { asRecord, num, str } from '../engine/http.ts'
import { SOL } from './jupiter.ts'
import { TOKEN_PROGRAMS, rpc } from './rpc.ts'

/** The one exchange a swap is allowed to make. */
export interface Expected {
  from: string
  to: string
  amount: bigint
  /** The least that has to arrive. */
  atLeast: bigint
}

const SYSTEM_PROGRAM = '11111111111111111111111111111111'
const ASSOCIATED_TOKEN_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
/** Everything Jupiter's own swaps call. A transaction that calls anything else is refused. */
const ALLOWED_PROGRAMS = new Set([
  SYSTEM_PROGRAM,
  ASSOCIATED_TOKEN_PROGRAM,
  ...TOKEN_PROGRAMS,
  'ComputeBudget111111111111111111111111111111',
  'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
  'DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH',
  '61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH',
])
/** Room for network fees and the deposit for one new coin account, in lamports. */
export const FEE_ROOM = 6_000_000n

interface TokenAccount {
  mint: string
  owner: string
  amount: bigint
  delegated: boolean
}
interface Account {
  owner: string
  lamports: bigint
  token: TokenAccount | null
}

function readAccount(raw: unknown): Account | null {
  const account = asRecord(raw)
  if (!account) return null
  const info = asRecord(asRecord(asRecord(account['data'])?.['parsed'])?.['info'])
  const mint = str(info?.['mint'])
  return {
    owner: str(account['owner']) ?? '',
    lamports: BigInt(num(account['lamports']) ?? 0),
    token: mint
      ? {
          mint,
          owner: str(info?.['owner']) ?? '',
          amount: BigInt(str(asRecord(info?.['tokenAmount'])?.['amount']) ?? '0'),
          delegated: Boolean(info?.['delegate'] ?? info?.['closeAuthority']),
        }
      : null,
  }
}

/**
 * The wallet's coin accounts by address: all of them, or those of one coin.
 * Solana's free server allows 10 of these reads in 10 seconds, so one coin takes only one.
 */
export async function tokenAccounts(
  wallet: string,
  mint?: string,
): Promise<Map<string, TokenAccount>> {
  const filters = mint ? [{ mint }] : TOKEN_PROGRAMS.map((programId) => ({ programId }))
  const lists = await Promise.all(
    filters.map((filter) =>
      rpc('getTokenAccountsByOwner', [
        wallet,
        filter,
        { encoding: 'jsonParsed', commitment: 'confirmed' },
      ]),
    ),
  )
  if (!lists.every(Array.isArray)) throw new Error('Could not read the wallet from Solana.')
  return new Map(
    (lists.flat() as unknown[]).flatMap((entry) => {
      const address = str(asRecord(entry)?.['pubkey'])
      const token = readAccount(asRecord(entry)?.['account'])?.token
      return address && token ? [[address, token] as const] : []
    }),
  )
}

/** Where a coin would arrive, under either token program. */
const homesFor = (wallet: string, mint: string) =>
  Promise.all(
    TOKEN_PROGRAMS.map(async (program) => {
      const [home] = await getProgramDerivedAddress({
        programAddress: ASSOCIATED_TOKEN_PROGRAM as Address,
        seeds: [wallet, program, mint].map((part) => getAddressEncoder().encode(part as Address)),
      })
      return home as string
    }),
  )

/** Refuses unknown programs, and returns how many accounts the transaction touches. */
function countAccounts(transaction: string): number {
  const { messageBytes } = getTransactionDecoder().decode(getBase64Encoder().encode(transaction))
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes)
  if (!('instructions' in message)) throw new Error('The swap has an unknown format.')
  const isKnown = message.instructions.every(({ programAddressIndex }) =>
    ALLOWED_PROGRAMS.has(message.staticAccounts[programAddressIndex] ?? ''),
  )
  if (!isKnown) throw new Error('The swap uses an unknown program, so it was refused.')
  const lookups = 'addressTableLookups' in message ? (message.addressTableLookups ?? []) : []
  return lookups.reduce(
    (total, table) => total + table.readonlyIndexes.length + table.writableIndexes.length,
    message.staticAccounts.length,
  )
}

/** Runs the swap without sending it, and reports how the watched accounts would look after. */
async function simulate(transaction: string, addresses: string[]) {
  const outcome = asRecord(
    await rpc('simulateTransaction', [
      transaction,
      {
        encoding: 'base64',
        commitment: 'confirmed',
        sigVerify: false,
        replaceRecentBlockhash: true,
        accounts: { encoding: 'jsonParsed', addresses },
      },
    ]),
  )
  const accounts = outcome?.['accounts']
  if (!outcome || outcome['err'])
    throw new Error('A trial run of the swap failed, so it was refused.')
  if (!Array.isArray(accounts) || accounts.length !== addresses.length)
    throw new Error('The trial run could not be checked, so the swap was refused.')
  return addresses.map((address, index) => [address, readAccount(accounts[index])] as const)
}

/** Refuses a swap that would do anything to the wallet beyond the expected exchange. */
export async function checkSwap(wallet: string, transaction: string, expected: Expected) {
  const { from, to, amount, atLeast } = expected
  const perRun = countAccounts(transaction)
  const [before, balance, homes] = await Promise.all([
    tokenAccounts(wallet),
    rpc('getBalance', [wallet, { commitment: 'confirmed' }]),
    homesFor(wallet, to),
  ])
  const held = [...before].filter(([, token]) => token.amount > 0n)
  const watched = [...new Set([wallet, ...homes, ...held.map(([address]) => address)])]
  // Solana reports on no more accounts per trial run than the transaction itself has.
  const runs = Array.from({ length: Math.ceil(watched.length / perRun) }, (_, run) =>
    watched.slice(run * perRun, (run + 1) * perRun),
  )
  const after = new Map(
    (await Promise.all(runs.map((addresses) => simulate(transaction, addresses)))).flat(),
  )

  // Handing control of a coin account to someone else counts as losing what is in it.
  const mine = [...after].flatMap(([address, account]) => {
    const token = account?.token
    const isKept = !token?.delegated || before.get(address)?.delegated
    return token?.owner === wallet && isKept ? [token] : []
  })
  const sumOf = (mint: string, tokens: TokenAccount[]) =>
    tokens.reduce((total, token) => total + (token.mint === mint ? token.amount : 0n), 0n)
  const heldTokens = held.map(([, token]) => token)

  const main = after.get(wallet)
  const lamports = num(balance)
  if (lamports === null)
    throw new Error('The SOL in the wallet could not be read, so it was refused.')
  const solBefore = BigInt(lamports) + sumOf(SOL, heldTokens)
  const solAfter = (main?.lamports ?? 0n) + sumOf(SOL, mine)
  const mayLeave = (from === SOL ? amount : 0n) + FEE_ROOM
  if (main?.owner !== SYSTEM_PROGRAM || solAfter < solBefore - mayLeave)
    throw new Error('The swap would take more SOL than agreed, so it was refused.')

  const isRobbed = [...new Set(heldTokens.map((token) => token.mint))].some(
    (mint) =>
      mint !== SOL && sumOf(mint, mine) < sumOf(mint, heldTokens) - (mint === from ? amount : 0n),
  )
  if (isRobbed)
    throw new Error('The swap would touch other coins in the wallet, so it was refused.')

  const arrived =
    to === SOL ? solAfter - solBefore + FEE_ROOM : sumOf(to, mine) - sumOf(to, heldTokens)
  if (arrived < atLeast)
    throw new Error('The swap would bring back less than agreed, so it was refused.')
}

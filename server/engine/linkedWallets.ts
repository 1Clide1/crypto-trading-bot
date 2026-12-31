import { address, getAddressEncoder, getProgramDerivedAddress } from '@solana/kit'
import { rpc } from '../live/rpc.ts'
import { asRecord, fetchJson, num, str } from './http.ts'

const TOKEN_ACCOUNTS = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const PER_REQUEST = 100
/** More would use up what Solana's public server allows, so such coins stay unknown. */
const MOST_WALLETS = 3_000
const FRESH_MS = 10 * 60_000
/** Where a token account keeps its balance: eight bytes, 64 bytes in. */
const BALANCE = { offset: 64, length: 8 }

const known = new Map<string, { at: number; share: Promise<number | null> }>()

/** Every wallet that shares a transfer network, as RugCheck maps them. */
export function walletsIn(networks: unknown): string[] {
  const found = (Array.isArray(networks) ? networks : []).flatMap((network) => {
    const nodes = asRecord(network)?.nodes
    return Array.isArray(nodes) ? nodes.flatMap((node) => str(asRecord(node)?.id) ?? []) : []
  })
  return [...new Set(found)]
}

const chunks = <Item>(items: Item[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, index * size + size),
  )

function balanceOf(account: unknown): bigint {
  const data = asRecord(account)?.data
  const encoded: unknown = Array.isArray(data) ? data[0] : null
  return typeof encoded === 'string' ? Buffer.from(encoded, 'base64').readBigUInt64LE() : 0n
}

async function measure(mint: string, report: unknown): Promise<number | null> {
  const program = str(asRecord(report)?.tokenProgram)
  const supply = num(asRecord(asRecord(report)?.token)?.supply)
  if (!program || !supply) return null
  const networks = await fetchJson(`https://api.rugcheck.xyz/v1/tokens/${mint}/insiders/graph`, {
    minIntervalMs: 250,
  })
  // RugCheck answers null when it found no networks. Anything else unreadable stays unknown.
  if (networks !== null && !Array.isArray(networks)) return null
  const wallets = walletsIn(networks)
  if (!wallets.length) return 0
  if (wallets.length > MOST_WALLETS) return null
  const encoder = getAddressEncoder()
  const accounts = await Promise.all(
    wallets.map(async (wallet) => {
      const seeds = [wallet, program, mint].map((part) => encoder.encode(address(part)))
      return (await getProgramDerivedAddress({ programAddress: TOKEN_ACCOUNTS, seeds }))[0]
    }),
  )
  const answers = await Promise.all(
    chunks(accounts, PER_REQUEST).map((batch) =>
      rpc('getMultipleAccounts', [batch, { encoding: 'base64', dataSlice: BALANCE }]),
    ),
  )
  // Part of an answer would look like a safer coin than it is.
  if (!answers.every(Array.isArray)) return null
  const held = answers.flat().reduce((total: bigint, account) => total + balanceOf(account), 0n)
  return Math.min(100, (Number(held) / supply) * 100)
}

/**
 * The share of a coin that wallets linked by transfers hold right now, in percent. RugCheck says
 * which wallets are linked; the balances come from Solana, because RugCheck's own are out of date.
 * null when it could not be measured.
 */
export function linkedSharePct(mint: string, report: unknown): Promise<number | null> {
  const last = known.get(mint)
  if (last && Date.now() - last.at < FRESH_MS) return last.share
  const share = measure(mint, report).catch(() => null)
  known.set(mint, { at: Date.now(), share })
  void share.then((value) => value === null && known.delete(mint))
  return share
}

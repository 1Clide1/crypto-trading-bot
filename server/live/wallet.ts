import {
  createKeyPairSignerFromBytes,
  getBase58Encoder,
  getBase64Decoder,
  getBase64Encoder,
  getTransactionDecoder,
  getTransactionEncoder,
  partiallySignTransaction,
} from '@solana/kit'
import { asRecord, num } from '../engine/http.ts'
import { checkSwap, tokenAccounts } from './checkSwap.ts'
import type { Expected } from './checkSwap.ts'
import { rpc } from './rpc.ts'

export interface TradingWallet {
  address: string
  /** Signs only after a trial run shows the swap does what was agreed and nothing else. */
  sign: (transaction: string, expected: Expected) => Promise<string>
  lamports: () => Promise<bigint>
  tokens: (mint: string) => Promise<bigint>
  /** Into how many decimal places one coin can be split. */
  decimals: (mint: string) => Promise<number>
}

/** Accepts the formats wallets export: a base58 text, or a list of 64 numbers. */
function secretBytes(secret: string): Uint8Array {
  const text = secret.trim()
  const bytes = /^\[[\d,\s]+\]$/.test(text)
    ? Uint8Array.from(JSON.parse(text) as number[])
    : /^[1-9A-HJ-NP-Za-km-z]+$/.test(text)
      ? new Uint8Array(getBase58Encoder().encode(text))
      : new Uint8Array()
  if (bytes.length === 64) return bytes
  throw new Error(
    /\s/.test(text)
      ? 'That looks like a recovery phrase. Never enter it anywhere. Use the private key of this one account.'
      : 'That is not a Solana private key. In FOMO, export the Solana key, not the EVM one.',
  )
}

/** Holds the key in memory for this session only. Nothing here writes it down or returns it. */
export async function openWallet(secret: string): Promise<TradingWallet> {
  const bytes = secretBytes(secret)
  const signer = await createKeyPairSignerFromBytes(bytes).catch(() => {
    throw new Error('That private key is damaged or incomplete.')
  })
  const { address, keyPair } = signer
  return {
    address,
    async sign(transaction, expected) {
      const decoded = getTransactionDecoder().decode(getBase64Encoder().encode(transaction))
      if (!(address in decoded.signatures))
        throw new Error('The swap was not made for this wallet, so it was not signed.')
      await checkSwap(address, transaction, expected)
      const signed = await partiallySignTransaction([keyPair], decoded)
      return getBase64Decoder().decode(getTransactionEncoder().encode(signed))
    },
    async lamports() {
      const balance = num(await rpc('getBalance', [address, { commitment: 'confirmed' }]))
      if (balance === null) throw new Error('Could not read the wallet from Solana.')
      return BigInt(balance)
    },
    async tokens(mint) {
      const accounts = await tokenAccounts(address, mint)
      return [...accounts.values()].reduce(
        (total, token) => total + (token.mint === mint ? token.amount : 0n),
        0n,
      )
    },
    async decimals(mint) {
      const places = num(asRecord(await rpc('getTokenSupply', [mint]))?.['decimals'])
      if (places === null) throw new Error('Could not read the coin from Solana.')
      return places
    },
  }
}

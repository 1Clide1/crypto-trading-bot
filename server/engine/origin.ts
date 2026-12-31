import {
  address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
} from '@solana/kit'
import { rpc, rpcResult } from '../live/rpc.ts'
import { asRecord, str } from './http.ts'

export type OriginRead = (method: string, params: unknown[]) => Promise<unknown>

export type CoinOrigin = {
  launchpadId: string | null
  status: 'confirmed' | 'unknown'
  evidence: string
  /** Basis points. 0 means the mint was read and has no transfer fee. null means unknown. */
  transferFeeBps: number | null
}

const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P'
const MOONSHOT = 'MoonCVVNZFSYkqNXP6bxHLPL6QQJiMagDL3qcqUQTrG'
const BOOP = 'boop8hVGQGqehUK2iVEMEnMrL5RbjywRzHKBmBE7ry4'
const LAUNCHLAB = 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj'
const METEORA = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN'
const CLMM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK'
const STONK_LAUNCHER = '5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG'

const LETSBONK_PLATFORMS = new Set(['FfYek5vEz23cMkWsdJwG2oa6EphsvXSHrGpdALN4g6W1'])
const STONK_PLATFORMS = new Set([
  '4E876qZTE9FJMrBzgVtBrSrzz2TLivB5Y5QXPjB4gZL7',
  '6BwHHDg3u1854jC8PDLXvR4spTcLNaoBxLJNGC4nTESt',
  '66CwTvzppcUfUhs7XXyMFw9jAovokjxJQq9vm64P89BX',
  '5SNwWxf9orfhfEiMdpUdkyUNdpk2N7WSZcG8yPbiriYH',
])
/** Quote coins seen on StonkFun pools. A mint in this set is never confirmed as the launched coin. */
const KNOWN_QUOTES = new Set([
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W',
  'Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8',
  'GbbesPbaYh5uiAZSYNXTc7w9jty1rpg3P9L4JeN4LkKc',
  'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
  'VVV4UdRywr7SLafPHzqXwRCw7myXkmgCtitXUvj8g8c',
  'A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS',
  'EusZu64TcWGwygABNZf5aCvmJD63iY69JsDWvEspkcsa',
])
const BAGS_LEFTOVER = 'BAGSB9TpGrZxQbEsrEznv5jXXdwyP6AXerN8aVRiAmcv'
const BELIEVE_FEE_CLAIMER = '9supzj2Nbnjut3r9UFfWE2RiuAenQMoYaNtZXmmtm5oC'
const STUDIO_FEE_CLAIMERS = new Set(['8rE9CtCjwhSmbwL5fbJBtRFsS3ohfMcDFeTTC7t4ciUA'])

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const LAUNCHLAB_PLATFORM_AT = 173
const LAUNCHLAB_BASE_AT = 205
const LAUNCHLAB_QUOTE_AT = 237
const CLMM_OWNER_AT = 41
const CLMM_MINT0_AT = 73
const CLMM_MINT1_AT = 105
const CONFIG_FEE_CLAIMER_AT = 40
const CONFIG_LEFTOVER_AT = 72

const unknown = (evidence: string, transferFeeBps: number | null = null): CoinOrigin => ({
  launchpadId: null,
  status: 'unknown',
  evidence,
  transferFeeBps,
})

const confirmed = (
  launchpadId: string,
  evidence: string,
  transferFeeBps: number | null = null,
): CoinOrigin => ({
  launchpadId,
  status: 'confirmed',
  evidence,
  transferFeeBps,
})

async function pda(program: string, seeds: Uint8Array[]): Promise<string> {
  return (await getProgramDerivedAddress({ programAddress: address(program), seeds }))[0]
}

function bytesOf(value: string): Uint8Array {
  return Uint8Array.from(getAddressEncoder().encode(address(value)))
}

function accountBytes(raw: unknown): { owner: string; data: Buffer } | null {
  const account = asRecord(raw)
  const owner = str(account?.owner)
  const data = account?.data
  if (!owner || !Array.isArray(data) || typeof data[0] !== 'string') return null
  return { owner, data: Buffer.from(data[0], 'base64') }
}

function keyAt(data: Buffer, offset: number): string | null {
  if (data.length < offset + 32) return null
  return getAddressDecoder().decode(data.subarray(offset, offset + 32))
}

async function readAccount(
  read: OriginRead,
  key: string,
): Promise<{ owner: string; data: Buffer } | null> {
  const value = await read('getAccountInfo', [key, { encoding: 'base64' }])
  if (value === null) return null
  return accountBytes(value)
}

async function ownedCurve(
  read: OriginRead,
  program: string,
  seeds: Uint8Array[],
): Promise<string | null> {
  const key = await pda(program, seeds)
  const account = await readAccount(read, key)
  return account?.owner === program ? key : null
}

function brandFromPlatform(platform: string, quote: string, feeBps: number | null): CoinOrigin {
  if (LETSBONK_PLATFORMS.has(platform))
    return confirmed(
      'letsbonk',
      `LaunchLab pool platform config ${platform} is letsbonk.fun.`,
      feeBps,
    )
  if (STONK_PLATFORMS.has(platform))
    return confirmed(
      'stonkfun',
      `LaunchLab pool platform config ${platform} is StonkFun, quote ${quote}.`,
      feeBps,
    )
  return unknown(
    `LaunchLab pool found, but platform config ${platform} is not a known Bonk or StonkFun brand.`,
    feeBps,
  )
}

function feeBpsOf(raw: unknown): number | null {
  const bps = asRecord(raw)?.transferFeeBasisPoints
  return typeof bps === 'number' && Number.isFinite(bps) ? bps : null
}

/** 0 means the mint was read and has no transfer-fee extension. null means the mint could not be read. */
export async function transferFeeBps(read: OriginRead, mint: string): Promise<number | null> {
  return feeOfMint(await read('getAccountInfo', [mint, { encoding: 'jsonParsed' }]))
}
/** As many as Solana gives in one answer. */
export const MOST_FEES = 100
/** The same for many coins with one question. */
export async function transferFeesBps(
  mints: string[],
  read: OriginRead = rpc,
): Promise<Map<string, number | null>> {
  const accounts = await read('getMultipleAccounts', [mints, { encoding: 'jsonParsed' }])
  if (!Array.isArray(accounts) || accounts.length !== mints.length)
    throw new Error('Solana did not answer for every coin.')
  return new Map(mints.map((mint, index) => [mint, feeOfMint(accounts[index])]))
}
function feeOfMint(account: unknown): number | null {
  const value = asRecord(account)
  const info = asRecord(asRecord(asRecord(value?.data)?.parsed)?.info)
  if (!info) return null
  const extensions = info.extensions
  if (extensions === undefined) return 0
  if (!Array.isArray(extensions)) return null
  const fee = extensions
    .map((item) => asRecord(item))
    .find((item) => item?.extension === 'transferFeeConfig')
  if (!fee) return 0
  const state = asRecord(fee.state)
  const older = feeBpsOf(state?.olderTransferFee)
  const newer = feeBpsOf(state?.newerTransferFee)
  if (older === null || newer === null) return null
  return Math.max(older, newer)
}

function programRows(raw: unknown): { data: Buffer }[] | null {
  if (!Array.isArray(raw)) return null
  return raw.flatMap((row) => {
    const account = accountBytes(asRecord(row)?.account)
    return account ? [{ data: account.data }] : []
  })
}

async function launchLabOrigin(
  mint: string,
  read: OriginRead,
  scan: OriginRead,
): Promise<CoinOrigin | null> {
  const rows = programRows(
    await scan('getProgramAccounts', [
      LAUNCHLAB,
      { encoding: 'base64', filters: [{ memcmp: { offset: LAUNCHLAB_BASE_AT, bytes: mint } }] },
    ]),
  )
  if (rows === null) return unknown('LaunchLab pools could not be listed.')
  const pool = rows.find((row) => keyAt(row.data, LAUNCHLAB_BASE_AT) === mint)
  if (!pool && rows.length > 0)
    return unknown('LaunchLab pool account was too short to read its platform.')
  if (!pool) return null
  const platform = keyAt(pool.data, LAUNCHLAB_PLATFORM_AT)
  const quote = keyAt(pool.data, LAUNCHLAB_QUOTE_AT)
  if (!platform || !quote)
    return unknown('LaunchLab pool account was too short to read its platform.')
  const feeBps = await transferFeeBps(read, mint)
  return brandFromPlatform(platform, quote, feeBps)
}

async function clmmOrigin(
  mint: string,
  read: OriginRead,
  scan: OriginRead,
): Promise<CoinOrigin | null> {
  if (KNOWN_QUOTES.has(mint)) return null
  const scans = await Promise.all(
    [CLMM_MINT0_AT, CLMM_MINT1_AT].map((offset) =>
      scan('getProgramAccounts', [
        CLMM,
        { encoding: 'base64', filters: [{ memcmp: { offset, bytes: mint } }] },
      ]),
    ),
  )
  const rows = scans.flatMap((raw) => programRows(raw) ?? [])
  if (scans.some((raw) => programRows(raw) === null))
    return unknown('Raydium CLMM pools could not be listed.')
  const held = rows.filter((row) => {
    const mint0 = keyAt(row.data, CLMM_MINT0_AT)
    const mint1 = keyAt(row.data, CLMM_MINT1_AT)
    return mint0 === mint || mint1 === mint
  })
  if (held.length === 0) return null
  const launched = held.filter((row) => keyAt(row.data, CLMM_OWNER_AT) === STONK_LAUNCHER)
  if (launched.length === 0)
    return unknown(
      'A Raydium CLMM pool holds this mint, but its creator is not the StonkFun launcher.',
    )
  const quotes = launched.flatMap((row) => {
    const mint0 = keyAt(row.data, CLMM_MINT0_AT)
    const mint1 = keyAt(row.data, CLMM_MINT1_AT)
    const quote = mint0 === mint ? mint1 : mint0
    return quote && KNOWN_QUOTES.has(quote) ? [quote] : []
  })
  if (quotes.length === 0)
    return unknown(
      'A StonkFun launcher pool holds this mint, but the other side is not a known quote coin.',
    )
  const feeBps = await transferFeeBps(read, mint)
  return confirmed(
    'stonkfun',
    `Raydium CLMM pool creator is the StonkFun launcher, quote ${quotes.join(', ')}.`,
    feeBps,
  )
}

function brandFromMeteora(feeClaimer: string, leftover: string, feeBps: number | null): CoinOrigin {
  if (leftover === BAGS_LEFTOVER)
    return confirmed(
      'bags',
      `Meteora config leftover receiver is the Bags authority ${BAGS_LEFTOVER}.`,
      feeBps,
    )
  if (feeClaimer === BELIEVE_FEE_CLAIMER)
    return confirmed('believe', `Meteora config fee claimer ${feeClaimer} is Believe.`, feeBps)
  if (STUDIO_FEE_CLAIMERS.has(feeClaimer))
    return confirmed(
      'jup-studio',
      `Meteora config fee claimer ${feeClaimer} is Jupiter Studio.`,
      feeBps,
    )
  return unknown(
    `Meteora config found, but fee claimer ${feeClaimer} and leftover receiver ${leftover} do not name Bags, Believe or Jupiter Studio.`,
    feeBps,
  )
}

/**
 * Confirms which launchpad created a coin. A mint ending in "pump" is ignored.
 * partnerConfig is only a hint: the config account itself must name the brand.
 * Throws when Solana does not answer, because that says nothing about the coin.
 */
export async function confirmOrigin(
  mint: string,
  partnerConfig: string | null = null,
  read: OriginRead = rpc,
  scan: OriginRead = rpcResult,
): Promise<CoinOrigin> {
  if (!MINT.test(mint)) return unknown('The mint address could not be read.')
  try {
    address(mint)
  } catch {
    return unknown('The mint address could not be read.')
  }
  const mintBytes = bytesOf(mint)
  const feeBps = await transferFeeBps(read, mint)
  const pump = await ownedCurve(read, PUMP, [Buffer.from('bonding-curve'), mintBytes])
  if (pump)
    return confirmed(
      'pump-fun',
      `pump.fun bonding curve ${pump} is owned by the pump program.`,
      feeBps,
    )

  const moon = await ownedCurve(read, MOONSHOT, [Buffer.from('token'), mintBytes])
  if (moon)
    return confirmed('moonshot', `Moonshot curve ${moon} is owned by the Moonshot program.`, feeBps)

  const boop = await ownedCurve(read, BOOP, [Buffer.from('bonding_curve'), mintBytes])
  if (boop)
    return confirmed('boop', `Boop bonding curve ${boop} is owned by the Boop program.`, feeBps)

  const launchLab = await launchLabOrigin(mint, read, scan)
  if (launchLab) return launchLab
  const clmm = await clmmOrigin(mint, read, scan)
  if (clmm) return clmm

  if (partnerConfig && MINT.test(partnerConfig)) {
    const config = await readAccount(read, partnerConfig)
    if (config?.owner === LAUNCHLAB)
      return unknown(
        'The partner account is a LaunchLab platform, but no LaunchLab pool named this coin.',
        feeBps,
      )
    if (config?.owner !== METEORA)
      return unknown('The partner config account is missing or not owned by Meteora.', feeBps)
    const feeClaimer = keyAt(config.data, CONFIG_FEE_CLAIMER_AT)
    const leftover = keyAt(config.data, CONFIG_LEFTOVER_AT)
    if (!feeClaimer || !leftover)
      return unknown('The Meteora config account was too short to read.', feeBps)
    return brandFromMeteora(feeClaimer, leftover, feeBps)
  }

  return unknown(
    'No pump, Moonshot, Boop or LaunchLab curve account matched, and no Meteora config was confirmed.',
    feeBps,
  )
}

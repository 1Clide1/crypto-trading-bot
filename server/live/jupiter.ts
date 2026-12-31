import { asRecord, fetchJson, num, str } from '../engine/http.ts'

const API = 'https://api.jup.ag/swap/v2'
export const SOL = 'So11111111111111111111111111111111111111112'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const USDC_UNITS = 1e6

export interface Order {
  inAmount: bigint
  outAmount: bigint
  requestId: string
  /** Unsigned, base64. null for a price check, or when the swap cannot be made. */
  transaction: string | null
  problem: string | null
}
export interface SwapResult {
  spent: bigint
  received: bigint
  signature: string
}

/** What the live broker needs from a trading service. */
export interface SwapService {
  /** With a taker the answer can be signed. Without one it is only a price. */
  order: (
    from: string,
    to: string,
    amount: bigint,
    taker?: string,
    isUrgent?: boolean,
    /** The most the swap may bring less than its quote. Missing: Jupiter chooses. */
    maxSlippagePct?: number,
  ) => Promise<Order>
  execute: (signedTransaction: string, requestId: string) => Promise<SwapResult>
}

const amountOf = (value: unknown) =>
  typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) : null

async function order(
  from: string,
  to: string,
  amount: bigint,
  taker?: string,
  isUrgent = false,
  maxSlippagePct?: number,
): Promise<Order> {
  const query = new URLSearchParams({
    inputMint: from,
    outputMint: to,
    amount: String(amount),
    // Its program is not on the list that checkSwap allows.
    excludeRouters: 'okx',
    ...(taker ? { taker } : {}),
    // Measured on 2026-12-31 with 10 to 300: the least it may bring is the quote less exactly this.
    ...(maxSlippagePct === undefined
      ? {}
      : { slippageBps: String(Math.floor(maxSlippagePct * 100)) }),
  })
  const reply = asRecord(
    await fetchJson(`${API}/order?${query.toString()}`, {
      timeoutMs: 8_000,
      minIntervalMs: 500,
      // Real trades never queue behind price checks.
      priority: taker || isUrgent ? 'high' : 'normal',
    }),
  )
  const inAmount = amountOf(reply?.['inAmount'])
  const outAmount = amountOf(reply?.['outAmount'])
  if (inAmount === null || outAmount === null || outAmount === 0n)
    throw new Error('Jupiter gave no price for this swap.')
  return {
    inAmount,
    outAmount,
    requestId: str(reply?.['requestId']) ?? '',
    transaction: str(reply?.['transaction']),
    problem: str(reply?.['errorMessage']),
  }
}

/** Sent once and never repeated blindly: a swap that looks failed may still have landed. */
async function execute(signedTransaction: string, requestId: string): Promise<SwapResult> {
  const response = await fetch(`${API}/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ signedTransaction, requestId }),
    signal: AbortSignal.timeout(60_000),
  })
  const reply = asRecord(await response.json().catch(() => null))
  const signature = str(reply?.['signature']) ?? ''
  const spent = amountOf(reply?.['totalInputAmount'])
  const received = amountOf(reply?.['totalOutputAmount'])
  if (str(reply?.['status']) !== 'Success' || spent === null || received === null)
    throw new Error(
      `The swap did not go through (${str(reply?.['error']) ?? `code ${num(reply?.['code']) ?? response.status}`}).`,
    )
  return { spent, received, signature }
}

export const jupiter: SwapService = { order, execute }

/** SOL's price in dollars, from a real quote. */
export async function solPriceUsd(service: SwapService = jupiter): Promise<number> {
  const { outAmount } = await service.order(SOL, USDC, 100_000_000n)
  return (Number(outAmount) / USDC_UNITS) * 10
}

/** What buying and straight away selling would lose, in percent. null when it cannot be priced. */
export async function roundTripCostPct(
  mint: string,
  usd: number,
  service: SwapService = jupiter,
): Promise<number | null> {
  try {
    const spend = BigInt(Math.round(usd * USDC_UNITS))
    const buy = await service.order(USDC, mint, spend)
    const sell = await service.order(mint, USDC, buy.outAmount)
    return Math.max(0, (1 - Number(sell.outAmount) / Number(spend)) * 100)
  } catch {
    return null
  }
}

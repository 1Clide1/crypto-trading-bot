import { asRecord, str } from '../engine/http.ts'

const RPC = 'https://api.mainnet-beta.solana.com'
export const TOKEN_PROGRAMS = [
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
]
const BUSY = 429

/** Reads from Solana. Nothing sent here is ever signed. Returns the whole result. */
export async function rpcResult(
  method: string,
  params: unknown[],
  { tries = 3, timeoutMs = 10_000 }: { tries?: number; timeoutMs?: number } = {},
): Promise<unknown> {
  const response = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (response.status === BUSY && tries > 1) {
    const waitSeconds = Number(response.headers.get('retry-after') ?? 2)
    await new Promise((resolve) => setTimeout(resolve, Math.min(waitSeconds, 12) * 1000))
    return rpcResult(method, params, { tries: tries - 1, timeoutMs })
  }
  const reply = asRecord(await response.json().catch(() => null))
  if (!reply || reply['error']) {
    const reason = str(asRecord(reply?.['error'])?.['message']) ?? `code ${response.status}`
    throw new Error(`Could not read the wallet from Solana (${reason}).`)
  }
  return reply['result']
}

/** Same read as rpcResult(), but returns only result.value. */
export async function rpc(method: string, params: unknown[]): Promise<unknown> {
  return asRecord(await rpcResult(method, params))?.['value']
}

import { generateKeyPairSigner } from '@solana/kit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetHttpForTests } from '../../server/engine/http.ts'
import { linkedSharePct, walletsIn } from '../../server/engine/linkedWallets.ts'
import { TOKEN_PROGRAMS } from '../../server/live/rpc.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  resetHttpForTests()
})
const account = (tokens: bigint) => {
  const bytes = Buffer.alloc(8)
  bytes.writeBigUInt64LE(tokens)
  return { data: [bytes.toString('base64'), 'base64'] }
}
const newAddress = async () => (await generateKeyPairSigner()).address

async function coinWith(accounts: unknown[], status = 200) {
  const wallets = await Promise.all(accounts.map(newAddress))
  const networks = [
    { nodes: wallets.map((id) => ({ id })) },
    { nodes: [{ id: wallets[0] }] }, // The same wallet in two networks counts once.
  ]
  const fetched = vi.fn(async (url: string) =>
    url.includes('rugcheck')
      ? Response.json(accounts.length ? networks : null)
      : Response.json({ result: { value: accounts } }, { status }),
  )
  vi.stubGlobal('fetch', fetched)
  return { mint: await newAddress(), fetched }
}
const REPORT = { tokenProgram: TOKEN_PROGRAMS[0], token: { supply: 1000 } }

describe('linkedSharePct', () => {
  it('adds up what linked wallets hold on Solana now, counting empty ones as zero', async () => {
    const { mint, fetched } = await coinWith([account(300n), null, account(41n)])
    expect(await linkedSharePct(mint, REPORT)).toBeCloseTo(34.1)
    const calls = fetched.mock.calls.length
    await linkedSharePct(mint, REPORT)
    expect(fetched).toHaveBeenCalledTimes(calls)
  })
  it('is zero when no wallets are linked', async () => {
    const { mint } = await coinWith([])
    expect(await linkedSharePct(mint, REPORT)).toBe(0)
  })
  it('is unknown, not zero, when something could not be read', async () => {
    const { mint } = await coinWith([account(300n)], 500)
    expect(await linkedSharePct(await newAddress(), {})).toBeNull()
    vi.stubGlobal('fetch', async (url: string) =>
      url.includes('rugcheck')
        ? Response.json([{ nodes: [{ id: mint }] }])
        : Response.json({ error: { message: 'busy' } }),
    )
    expect(await linkedSharePct(mint, REPORT)).toBeNull()
  })
  it('ignores a graph it does not understand', () => {
    expect(walletsIn({ error: 'none' })).toEqual([])
    expect(walletsIn([{ nodes: null }, null, { nodes: [{ id: 5 }] }])).toEqual([])
  })
})

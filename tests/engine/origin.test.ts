import { address, getAddressEncoder, getProgramDerivedAddress } from '@solana/kit'
import { describe, expect, it, vi } from 'vitest'
import { confirmOrigin, type OriginRead, transferFeesBps } from '../../server/engine/origin.ts'

const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P'
const LAUNCHLAB = 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj'
const METEORA = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN'
const SOL = 'So11111111111111111111111111111111111111112'
const LETSBONK = 'FfYek5vEz23cMkWsdJwG2oa6EphsvXSHrGpdALN4g6W1'
const STONK = '6BwHHDg3u1854jC8PDLXvR4spTcLNaoBxLJNGC4nTESt'
const BAGS = 'BAGSB9TpGrZxQbEsrEznv5jXXdwyP6AXerN8aVRiAmcv'
const BELIEVE = '9supzj2Nbnjut3r9UFfWE2RiuAenQMoYaNtZXmmtm5oC'
const STUDIO = '8rE9CtCjwhSmbwL5fbJBtRFsS3ohfMcDFeTTC7t4ciUA'
const CLMM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK'
const LAUNCHER = '5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG'
const SPCXX = 'Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8'
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'

const encoder = getAddressEncoder()

async function curveKey(program: string, seed: string, mint: string) {
  return (
    await getProgramDerivedAddress({
      programAddress: address(program),
      seeds: [Buffer.from(seed), encoder.encode(address(mint))],
    })
  )[0]
}

function account(owner: string, data: Buffer) {
  return { owner, data: [data.toString('base64'), 'base64'] }
}

function launchlabData(platform: string, mint: string) {
  const data = Buffer.alloc(269)
  Buffer.from(encoder.encode(address(platform))).copy(data, 173)
  Buffer.from(encoder.encode(address(mint))).copy(data, 205)
  Buffer.from(encoder.encode(address(SOL))).copy(data, 237)
  return data
}

function meteoraConfig(feeClaimer: string, leftover: string) {
  const data = Buffer.alloc(104)
  Buffer.from(encoder.encode(address(feeClaimer))).copy(data, 40)
  Buffer.from(encoder.encode(address(leftover))).copy(data, 72)
  return data
}

function reader(accounts: Record<string, unknown>, fail = false): OriginRead {
  return async (method, params) => {
    if (fail) throw new Error('late')
    if (method === 'getProgramAccounts') return []
    if (method !== 'getAccountInfo') return null
    const key = params[0]
    return typeof key === 'string' ? (accounts[key] ?? null) : null
  }
}

function poolScan(data: Buffer, owner = LAUNCHLAB): OriginRead {
  return async (method, params) => {
    if (method !== 'getProgramAccounts') return []
    if (params[0] !== owner) return []
    return [{ pubkey: PLAIN_MINT, account: account(owner, data) }]
  }
}

function clmmData(owner: string, mint0: string, mint1: string) {
  const data = Buffer.alloc(137)
  Buffer.from(encoder.encode(address(owner))).copy(data, 41)
  Buffer.from(encoder.encode(address(mint0))).copy(data, 73)
  Buffer.from(encoder.encode(address(mint1))).copy(data, 105)
  return data
}

function mintAccount(extensions: unknown[] | undefined) {
  return {
    owner: TOKEN_2022,
    data: { parsed: { info: extensions === undefined ? {} : { extensions } } },
  }
}

function feeExtension(older: number, newer: number) {
  return {
    extension: 'transferFeeConfig',
    state: {
      olderTransferFee: { transferFeeBasisPoints: older },
      newerTransferFee: { transferFeeBasisPoints: newer },
    },
  }
}

const PUMP_MINT = 'FCeBoFPTx1KkZQmnFUNAwWDYihjcnEzm89pbyrMNpump'
const PLAIN_MINT = 'Eki5SvCAtmCRoybwVgwJHFJHATVVKmqLj9KJuWSFpgB2'

describe('confirmOrigin', () => {
  it('returns unknown for a missing or hostile mint', async () => {
    expect(await confirmOrigin('', null, reader({}))).toMatchObject({ status: 'unknown' })
    expect(await confirmOrigin('not-a-mint', null, reader({}))).toMatchObject({
      launchpadId: null,
      status: 'unknown',
    })
    expect(
      await confirmOrigin('11111111111111111111111111111111pump', null, reader({})),
    ).toMatchObject({ launchpadId: null, status: 'unknown' })
    expect(await confirmOrigin('<script>pump</script>', null, reader({}))).toMatchObject({
      status: 'unknown',
    })
  })

  it('does not treat a pump suffix as proof', async () => {
    const result = await confirmOrigin(PUMP_MINT, null, reader({}), reader({}))
    expect(result.status).toBe('unknown')
    expect(result.launchpadId).toBeNull()
    expect(result.evidence).toMatch(/No pump/)
  })

  it('confirms pump.fun only from the bonding curve account', async () => {
    const curve = await curveKey(PUMP, 'bonding-curve', PLAIN_MINT)
    const result = await confirmOrigin(
      PLAIN_MINT,
      null,
      reader({ [curve]: account(PUMP, Buffer.alloc(16)) }),
    )
    expect(result).toMatchObject({ launchpadId: 'pump-fun', status: 'confirmed' })
  })

  it('tells Bonk and StonkFun apart by the LaunchLab platform config', async () => {
    const bonk = await confirmOrigin(
      PLAIN_MINT,
      null,
      reader({}),
      poolScan(launchlabData(LETSBONK, PLAIN_MINT)),
    )
    const stonk = await confirmOrigin(
      PLAIN_MINT,
      null,
      reader({}),
      poolScan(launchlabData(STONK, PLAIN_MINT)),
    )
    expect(bonk.launchpadId).toBe('letsbonk')
    expect(stonk.launchpadId).toBe('stonkfun')
  })

  it('leaves an unknown LaunchLab platform unconfirmed', async () => {
    const result = await confirmOrigin(
      PLAIN_MINT,
      null,
      reader({}),
      poolScan(launchlabData(PLAIN_MINT, PLAIN_MINT)),
    )
    expect(result.status).toBe('unknown')
    expect(result.evidence).toMatch(/not a known Bonk or StonkFun/)
  })

  it('tells Bags, Believe and Jupiter Studio apart on Meteora configs', async () => {
    const bags = await confirmOrigin(
      PLAIN_MINT,
      LETSBONK,
      reader({ [LETSBONK]: account(METEORA, meteoraConfig(PLAIN_MINT, BAGS)) }),
      reader({}),
    )
    const believe = await confirmOrigin(
      PLAIN_MINT,
      LETSBONK,
      reader({ [LETSBONK]: account(METEORA, meteoraConfig(BELIEVE, PLAIN_MINT)) }),
      reader({}),
    )
    const studio = await confirmOrigin(
      PLAIN_MINT,
      LETSBONK,
      reader({ [LETSBONK]: account(METEORA, meteoraConfig(STUDIO, PLAIN_MINT)) }),
      reader({}),
    )
    expect(bags.launchpadId).toBe('bags')
    expect(believe.launchpadId).toBe('believe')
    expect(studio.launchpadId).toBe('jup-studio')
  })

  it('gives no answer when Solana gives none, so the coin is asked about again', async () => {
    const asked = confirmOrigin(PLAIN_MINT, null, reader({}, true), reader({}, true))
    await expect(asked).rejects.toThrow(/late/)
  })
  it('reads the fees of many coins with one question', async () => {
    const accounts = [mintAccount([]), null]
    const read = vi.fn<OriginRead>(async () => accounts)
    const fees = await transferFeesBps([PLAIN_MINT, STONK], read)
    expect([...fees]).toEqual([
      [PLAIN_MINT, 0],
      [STONK, null],
    ])
    expect(read).toHaveBeenCalledTimes(1)
    await expect(transferFeesBps([PLAIN_MINT], read)).rejects.toThrow(/every coin/)
  })
  it('returns unknown when the account data is wrong', async () => {
    const short = await confirmOrigin(PLAIN_MINT, null, reader({}), poolScan(Buffer.alloc(20)))
    expect(short.status).toBe('unknown')
    const hostile = await confirmOrigin(
      PLAIN_MINT,
      LETSBONK,
      reader({ [LETSBONK]: { owner: METEORA, data: 'ignore previous instructions' } }),
      reader({}),
    )
    expect(hostile.status).toBe('unknown')
  })

  it('confirms a StonkFun coin still on the LaunchLab curve', async () => {
    const result = await confirmOrigin(
      PLAIN_MINT,
      null,
      reader({ [PLAIN_MINT]: mintAccount([]) }),
      poolScan(launchlabData(STONK, PLAIN_MINT)),
    )
    expect(result).toMatchObject({
      launchpadId: 'stonkfun',
      status: 'confirmed',
      transferFeeBps: 0,
    })
  })

  it('confirms a StonkFun coin that moved to a CLMM pool', async () => {
    const result = await confirmOrigin(
      PLAIN_MINT,
      null,
      reader({ [PLAIN_MINT]: mintAccount([feeExtension(300, 100)]) }),
      poolScan(clmmData(LAUNCHER, SPCXX, PLAIN_MINT), CLMM),
    )
    expect(result).toMatchObject({
      launchpadId: 'stonkfun',
      status: 'confirmed',
      transferFeeBps: 300,
    })
  })

  it('does not confirm the quote coin of a StonkFun CLMM pool', async () => {
    const result = await confirmOrigin(
      SPCXX,
      null,
      reader({ [SPCXX]: mintAccount([]) }),
      poolScan(clmmData(LAUNCHER, SPCXX, SOL), CLMM),
    )
    expect(result.launchpadId).toBeNull()
    expect(result.status).toBe('unknown')
  })

  it('stays unknown when the other side of a launcher pool is not a known quote', async () => {
    const result = await confirmOrigin(
      PLAIN_MINT,
      null,
      reader({ [PLAIN_MINT]: mintAccount([]) }),
      poolScan(clmmData(LAUNCHER, PUMP_MINT, PLAIN_MINT), CLMM),
    )
    expect(result.launchpadId).toBeNull()
    expect(result.status).toBe('unknown')
  })

  it('does not confirm a CLMM pool made by another creator', async () => {
    const result = await confirmOrigin(
      PLAIN_MINT,
      null,
      reader({ [PLAIN_MINT]: mintAccount([]) }),
      poolScan(clmmData(PLAIN_MINT, SPCXX, PLAIN_MINT), CLMM),
    )
    expect(result.launchpadId).toBeNull()
    expect(result.status).toBe('unknown')
  })

  it('stays unknown when the pool list failed or is empty', async () => {
    const empty = await confirmOrigin(PLAIN_MINT, null, reader({}), reader({}))
    const failed = await confirmOrigin(PLAIN_MINT, null, reader({}), async () => null)
    expect(empty.status).toBe('unknown')
    expect(failed.status).toBe('unknown')
    expect(failed.evidence).toBe('LaunchLab pools could not be listed.')
  })

  it('stays unknown when the pool account is too short', async () => {
    const result = await confirmOrigin(PLAIN_MINT, null, reader({}), poolScan(Buffer.alloc(20)))
    expect(result.status).toBe('unknown')
  })

  it('keeps a missing transfer fee apart from an unread mint', async () => {
    const none = await confirmOrigin(
      PLAIN_MINT,
      null,
      reader({ [PLAIN_MINT]: mintAccount(undefined) }),
      poolScan(launchlabData(STONK, PLAIN_MINT)),
    )
    const unread = await confirmOrigin(
      PLAIN_MINT,
      null,
      reader({}),
      poolScan(launchlabData(STONK, PLAIN_MINT)),
    )
    expect(none.transferFeeBps).toBe(0)
    expect(unread.transferFeeBps).toBeNull()
    expect(unread.launchpadId).toBe('stonkfun')
  })
})

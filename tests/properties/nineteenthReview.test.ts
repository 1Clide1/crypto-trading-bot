import type { SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatGptSignedIn } from '../../server/agents/chatgpt.ts'
import { surelyBetterBy } from '../../server/engine/improve.ts'
import { randomFrom, replay } from '../../server/engine/lab.ts'
import type { LabStrategy, Series } from '../../server/engine/lab.ts'
import { Store } from '../../server/store.ts'
import type { ProviderId } from '../../shared/types.ts'
import { DeskWorld, answer } from './deskWorld.ts'

const started = vi.hoisted((): { env: NodeJS.ProcessEnv }[] => [])
vi.mock('node:child_process', async (original) => ({
  ...(await original<object>()),
  spawn: (_program: string, _args: string[], { env = process.env }: SpawnOptions) => {
    started.push({ env: { ...env } })
    const stdout = new PassThrough()
    const child = Object.assign(new EventEmitter(), {
      ...{ stdout, stderr: new PassThrough(), stdin: new PassThrough(), kill: () => true },
    })
    setImmediate(() => {
      stdout.write('Logged in using ChatGPT')
      setImmediate(() => child.emit('close', 0))
    })
    return child
  },
}))

describe('a coin with real money in it', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] }))
  afterEach(() => void vi.useRealTimers())
  /** Claude and Grok bought it under a proven strategy. Then one model warns about it, late. */
  async function openAfterWarningBy(provider: ProviderId) {
    const world = new DeskWorld()
    await world.offerOne([answer('claude'), answer('grok')], true)
    expect(world.desk.positions).toHaveLength(1)
    expect(world.desk.positions[0]!.isPractice).toBeUndefined()
    await world.secondOpinion([answer(provider, 0.5, 0.95)])
    return world.desk.positions.length
  }
  it('is sold early on the word of Grok, and not of a local model', async () => {
    expect(await openAfterWarningBy('grok')).toBe(0)
    expect(await openAfterWarningBy('local')).toBe(1)
  })
  it('is not sold early on the word of ChatGPT alone', async () => {
    expect(await openAfterWarningBy('openai')).toBe(1)
  })
  it('nor when Grok sees no danger and only ChatGPT does', async () => {
    const world = new DeskWorld()
    await world.offerOne([answer('claude'), answer('grok')], true)
    await world.secondOpinion([answer('grok', 0.5, 0.05), answer('openai', 0.5, 0.95)])
    expect(world.desk.positions).toHaveLength(1)
  })
})

describe('ChatGPT', () => {
  it('never gets an API key from the computer, which Codex would use before the plan', async () => {
    vi.stubEnv('CODEX_API_KEY', 'made-up')
    expect(await chatGptSignedIn()).toEqual({ ok: true, error: null })
    vi.unstubAllEnvs()
    expect(started).toHaveLength(1)
    expect(started[0]!.env['CODEX_API_KEY']).toBeUndefined()
  })
})

describe('calls', () => {
  it('that failed in the same millisecond are still two', () => {
    const failed = {
      at: Date.now(),
      provider: 'local' as const,
      tokens: 0,
      latencyMs: 45_000,
      ok: false,
    }
    const call = { ...failed, model: 'Qwen', job: 'pick', tokensIn: null, tokensOut: null }
    const store = new Store(':memory:')
    for (const costUsd of [null, null]) store.addCall({ ...call, costUsd })
    expect(store.calls(0)).toHaveLength(2)
  })
})

describe('trying another way of selling', () => {
  const STEP = 5 * 60_000
  /** Many tiny steps up or down by chance in each candle, so no way of selling is really better. */
  function pureChance(random: () => number): Series[] {
    const [steps, size] = [40, 0.05 / Math.sqrt(12 * 40)]
    return Array.from({ length: 40 }, (_coin, coin) => {
      const now = { price: 1 }
      const bars = Array.from({ length: 200 }, (_bar, index) => {
        const path = Array.from({ length: steps }, () => {
          now.price *= random() < 0.5 ? 1 + size : 1 - size
          return now.price
        })
        return { path, index }
      }).map(({ path, index }, _place, all) => {
        const open = all[index - 1]?.path.at(-1) ?? 1
        const [high, low] = [Math.max(open, ...path), Math.min(open, ...path)]
        // On different days, because one day of the market proves nothing.
        return {
          t: (coin % 12) * 86_400_000 + index * STEP,
          o: open,
          h: high,
          l: low,
          c: path.at(-1)!,
          v: 1,
        }
      })
      return { mint: `Coin${coin}`, bars }
    })
  }
  const selling = (trailPct: number, targetPct = 12): LabStrategy => ({
    name: 'By chance',
    wants: (bars, index) => index > 3 && Math.round(bars[index]!.c * 1e6) % 23 === 0,
    exit: {
      ...{ stopPct: 8, takeProfits: [{ atPct: targetPct, sellFraction: 1 }], maxHoldMinutes: 90 },
      trail: { armPct: 5, trailPct },
    },
  })
  const random = randomFrom(19)
  const markets = Array.from({ length: 60 }, () => pureChance(random))
  const costs = { costPct: 2.4, isOnce: false }
  /** In how many markets the second one is called surely better. By luck: about 3 of 60. */
  const wins = (now: LabStrategy, next: LabStrategy) =>
    markets.filter(
      (series) => surelyBetterBy(replay(next, series, costs), replay(now, series, costs))! > 0,
    ).length
  it('calls another target better about as often as luck allows', () => {
    expect(wins(selling(4), selling(4, 16.8))).toBeLessThanOrEqual(8)
  })
  // Still so in the replay, which is why the loop never changes the trailing distance.
  it.fails('does not call a wider trailing stop better when prices only move by chance', () => {
    expect(wins(selling(4), selling(5.6))).toBeLessThanOrEqual(8)
  })
})

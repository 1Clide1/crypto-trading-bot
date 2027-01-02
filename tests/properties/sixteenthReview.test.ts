import { expect, it, vi } from 'vitest'
import { Judges } from '../../server/agents/judges.ts'
import type { AskFn } from '../../server/agents/judges.ts'
import { UsageTracker } from '../../server/agents/usage.ts'
import { engine } from '../../server/engine/index.ts'
import { Store } from '../../server/store.ts'
import { Tryouts } from '../../server/tryouts.ts'
import { randomFrom } from '../../server/engine/lab.ts'
import { capacityOf } from '../../shared/capacity.ts'
import { pickBar } from '../../shared/pickBar.ts'
import { USUAL_QUESTION } from '../../shared/tradeQuestion.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { Candidate, PickInfo, ProviderId, RankedCoin } from '../../shared/types.ts'
import { candidate } from '../engine/helpers.ts'

const NOON = Date.UTC(2026, 11, 31, 12)
const MINUTE = 60_000
const coinsFor = (provider: ProviderId) =>
  Array.from({ length: capacityOf(provider, null).coins }, (_, index) =>
    candidate({ mint: `M${index}` }),
  )
const settings = {
  ...DEFAULT_SETTINGS,
  localModel: 'local',
  providers: { claude: true, grok: true, openai: false, gemini: false, local: true },
}

/** Whether the only model there is may still trade after it failed to compare coins. */
async function mayTradeAfter(provider: ProviderId, turns: number) {
  const usage = new UsageTracker(new Store(':memory:'))
  usage.setConfigured(provider, true)
  const ask = vi.fn<AskFn>(() => Promise.reject(new Error('no answer within 45s')))
  const judges = new Judges(usage, { [provider]: ask })
  const askAgain = async (left: number): Promise<void> => {
    if (!left) return
    expect(await judges.pick(coinsFor(provider), USUAL_QUESTION, settings)).toBeNull()
    await askAgain(left - 1)
  }
  await askAgain(turns)
  return {
    isActive: usage.routing(settings).active.includes(provider),
    asked: ask.mock.calls.length,
  }
}

it('a model that fails to compare coins once may still trade', async () => {
  expect((await mayTradeAfter('claude', 1)).isActive).toBe(true)
  const local = await mayTradeAfter('local', 1)
  // Three groups of five coins, each asked twice.
  expect(local.asked).toBe(6)
  expect(local.isActive).toBe(true)
})
it('a cloud model that is too slow to compare coins may still trade', async () => {
  expect((await mayTradeAfter('claude', 3)).isActive).toBe(true)
})

const pick: PickInfo = { provider: 'claude', model: 'haiku', priority: 40, among: 80 }
const deep: Partial<Candidate> = { liquidityUsd: 5e5 }
const wanted = (mint: string): RankedCoin => ({
  ...{ coin: candidate({ mint, symbol: mint, ...deep }), status: 'ready', wantedBy: ['scalp'] },
  ...{ isTest: false, fitPct: 100, priority: 80, why: '' },
})
function following() {
  const clock = { now: NOON }
  const tryouts = new Tryouts({
    ...{ engine, store: new Store(':memory:'), settings: () => settings },
    ...{ bundledPct: async () => null, now: () => clock.now },
  })
  return { clock, tryouts }
}
it('coins that models pick leave room for the coins that the rules want', () => {
  const alone = following()
  alone.tryouts.note([wanted('RULE')])
  expect(alone.tryouts.all).toHaveLength(1)

  const { clock, tryouts } = following()
  const turns = Array.from({ length: 6 * 20 }, (_, index) => index)
  // A quiet market under the strategy that holds for hours: a pick every 3 minutes.
  for (const turn of turns) {
    clock.now += 3 * MINUTE
    tryouts.followPick(candidate({ mint: `P${turn}`, ...deep }), 'runner', pick)
    tryouts.onPrices(
      tryouts.mints.map((mint) => ({ mint, priceUsd: 1, liquidityUsd: null, at: clock.now })),
    )
  }
  tryouts.note([wanted('RULE')])
  expect(tryouts.all).toHaveLength(1)
})
it('the bar for picks rises by luck alone in at most 1 of 20 cases', () => {
  const random = randomFrom(16)
  // Every priority wins 4 in 10 times, so no bar is ever right.
  const table = () =>
    Array.from({ length: 200 }, () => ({
      ...{ priority: 10 + 50 * random(), resultPct: random() < 0.4 ? 12 : -8 },
    }))
  const raised = Array.from({ length: 1_000 }, () => pickBar(table())).filter((bar) => bar > 0)
  expect(raised.length).toBeLessThanOrEqual(70)
})

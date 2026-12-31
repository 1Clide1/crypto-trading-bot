import * as fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import {
  ENOUGH_BRIEFED,
  LONGEST_BRIEFING,
  briefingOf,
  isBriefingWorse,
  ownScore,
} from '../server/agents/briefing.ts'
import type { BriefingFacts } from '../server/agents/briefing.ts'
import { Judges } from '../server/agents/judges.ts'
import type { AskFn } from '../server/agents/judges.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { Store } from '../server/store.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { GroupRecord, StrategyRecord, TrialScore } from '../shared/types.ts'
import { candidate } from './engine/helpers.ts'
import { between, holds } from './properties/check.ts'

const group = (measured: number, avgPct: number | null = -3.3): GroupRecord => ({
  ...{ label: 'pump.fun', measured, following: 0, avgPct, wonPct: avgPct === null ? null : 30 },
})
const facts = (over: Partial<BriefingFacts> = {}): BriefingFacts => ({
  pool: { strategy: 'pullback', failedPct: 66.7, trades: 6, limitPct: 64 },
  strategies: [{ ...group(30, -1.2), strategy: 'scalp' } as unknown as StrategyRecord],
  groups: [{ name: 'Coins from pump.fun', record: group(33) }],
  looks: [{ name: 'Bought by tracked traders', result: undefined }],
  own: { graded: 40, error: 0.231 },
  ...over,
})

describe('what a model reads before a question', () => {
  it('says what was measured, and on how many results it rests', () => {
    const text = briefingOf(facts())
    expect(text).toContain('Coins from pump.fun: -3.3% on average after costs, 30% won, 33 coins.')
    expect(text).toContain('67% of its last 6 trades failed, over 64% it is replaced')
    expect(text).toContain('Your own answers: error 0.23 on 40 coins')
    expect(text).toContain('Bought by tracked traders: not enough data yet (0 of 20)')
  })
  it('never tells a result that rests on too few coins, and stays short', async () => {
    const seen = { few: 0, enough: 0, long: 0 }
    await holds(
      fc.record({
        count: fc.nat(60),
        avgPct: between(-90, 90),
        many: fc.nat(40),
      }),
      ({ count, avgPct, many }) => {
        const groups = Array.from({ length: many + 1 }, (_, index) => ({
          name: `Group ${index}`,
          record: group(count, avgPct),
        }))
        const text = briefingOf(facts({ groups }))
        const [line] = text.split('\n').filter((row) => row.startsWith('Group 0:'))
        expect(text.length).toBeLessThanOrEqual(LONGEST_BRIEFING)
        expect(line!.includes('on average')).toBe(count >= 20)
        if (count >= 20) seen.enough++
        else seen.few++
        if (many > 25) seen.long++
      },
    )
    expect(Math.min(seen.few, seen.enough, seen.long)).toBeGreaterThan(10)
  })
  it('tells a model how its newest version did, not an older one', () => {
    const names = [
      ...['claude-sonnet-5-10', 'claude-sonnet-4-9', 'claude-sonnet-5-6', 'claude-haiku-9-9'],
    ]
    const scores = names.map((model) => ({ model })) as TrialScore[]
    expect(ownScore(scores, 'sonnet')!.model).toBe('claude-sonnet-5-10')
    expect(ownScore(scores, 'claude-sonnet-4-9')!.model).toBe('claude-sonnet-4-9')
    expect(ownScore(scores, 'opus')).toBeUndefined()
  })
  it('stops only when enough answers show that it makes a model worse', () => {
    const score = (graded: number, withError: number | null, withoutError: number | null) =>
      isBriefingWorse({ graded, withError, withoutError })
    expect(isBriefingWorse(null)).toBe(false)
    expect(score(0, null, null)).toBe(false)
    expect(score(ENOUGH_BRIEFED - 1, 0.4, 0.2)).toBe(false)
    expect(score(ENOUGH_BRIEFED, 0.4, 0.2)).toBe(true)
    expect(score(ENOUGH_BRIEFED, 0.2, 0.2)).toBe(false)
  })
})

describe('asking with and without it', () => {
  const value = {
    ...{ p_up_first: 0.7, p_move_already_spent: 0, p_manipulated: 0 },
    ...{ best_strategy: 'none', note: '' },
  }
  const setup = () => {
    const usage = new UsageTracker(new Store(':memory:'))
    usage.setConfigured('claude', true)
    usage.reportWindows('claude', [
      { label: 'weekly limit', usedPct: 10, resetsAt: Date.now() + 1_000_000 },
    ])
    const claude = vi.fn<AskFn>(async ({ model }) => ({ value, model, tokens: 1 }))
    return { claude, judges: new Judges(usage, { claude }) }
  }
  const background = {
    ...{ wantedBy: [], record: [] },
    briefing: (provider: string, model: string) => `measured for ${provider} ${model}`,
  }
  it('puts it before the question that decides', async () => {
    const { claude, judges } = setup()
    const settings = { ...DEFAULT_SETTINGS, agentsPerProvider: 1 }
    const { answers } = await judges.judge(candidate(), settings, background)
    // Kept with the answer, so it can be read later why a model said what it said.
    expect(answers[0]!.briefing).toBe('measured for claude sonnet')
    expect(claude.mock.calls[0]![0].prompt).toMatch(/^measured for claude sonnet\n\nJudge this/)
    await judges.judge(candidate(), settings)
    expect(claude.mock.calls[1]![0].prompt).toMatch(/^Judge this/)
  })
  it('the question holds the target, stop and time, and the odds measured for them', async () => {
    const { claude, judges } = setup()
    const settings = { ...DEFAULT_SETTINGS, agentsPerProvider: 1 }
    const question = { targetPct: 50, stopPct: 10, minutes: 360 }
    const record = [{ strategy: 'runner', startingOdds: 0.5, targetOdds: 0.21 } as StrategyRecord]
    const asked = async (more: object) => {
      await judges.judge(candidate(), settings, { wantedBy: [], record, ...more })
      const { prompt } = claude.mock.calls.at(-1)![0]
      return JSON.parse(prompt.slice(prompt.indexOf('{'))) as Record<string, unknown>
    }
    expect(await asked({ question, strategy: 'runner' })).toMatchObject({
      ...{ target_pct: 50, stop_pct: 10, within_minutes: 360, starting_odds: 0.21 },
    })
    // Nothing measured for it: pure chance, not one half.
    expect(await asked({ question, strategy: 'scalp' })).toMatchObject({ starting_odds: 0.17 })
    const usual = await asked({})
    expect(usual).toMatchObject({ starting_odds: 0.5 })
    expect(usual).not.toHaveProperty('target_pct')
    // The same instructions every time, so a model that is ready stays ready.
    expect(new Set(claude.mock.calls.map(([{ system }]) => system)).size).toBe(1)
  })
  it('asks the deciding model a second time with it, every other time, and keeps the plain question', async () => {
    const { claude, judges } = setup()
    const asked = vi.fn<(prompt: string) => void>()
    const askTimes = async (left: number): Promise<void> => {
      if (!left) return
      await judges.compare(candidate(), DEFAULT_SETTINGS, background, asked)
      await askTimes(left - 1)
    }
    await askTimes(4)
    const briefed = claude.mock.calls.filter(([{ prompt }]) => prompt.startsWith('measured'))
    expect(briefed.map(([{ model }]) => model)).toEqual(['sonnet', 'sonnet'])
    for (const [prompt] of asked.mock.calls) expect(prompt).toMatch(/^Judge this/)
    const answers = await judges.compare(candidate(), DEFAULT_SETTINGS, background)
    expect(answers.map(({ model }) => model)).not.toContain('sonnet with briefing')
    const next = await judges.compare(candidate(), DEFAULT_SETTINGS, background)
    expect(next.map(({ model }) => model)).toContain('sonnet with briefing')
  })
})

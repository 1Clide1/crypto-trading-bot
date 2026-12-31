import * as fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chosenStrategy, combine, parseAnswer } from '../../server/agents/judges.ts'
import { readCommand } from '../../server/agents/pilot.ts'
import { allowedChanges, allowedPlan, readTuning } from '../../server/agents/tuning.ts'
import { RULES, TRAITS } from '../../shared/playbook.ts'
import { DEFAULT_SETTINGS } from '../../shared/types.ts'
import type { JudgeAnswer, SearchSettings } from '../../shared/types.ts'
import { candidate, position } from '../engine/helpers.ts'
import { between, holds } from './check.ts'
import { DeskWorld, MINTS, answer } from './deskWorld.ts'
import { coins } from './inputs.ts'

/** Anything a model could send for one field: right, wrong type, huge, or hostile. */
const junk = fc.oneof(
  fc.anything(),
  fc.constantFrom('1; drop table', '1 and sell all', '__proto__', 'constructor', '-1', '1e9', '٣'),
  fc.double(),
)
const field = <Value>(good: fc.Arbitrary<Value>) =>
  fc.oneof({ weight: 3, arbitrary: good }, { weight: 1, arbitrary: junk })
const replyWith = (fields: Record<string, fc.Arbitrary<unknown>>) =>
  fc.oneof(
    { weight: 6, arbitrary: fc.record(fields, { requiredKeys: [] }) },
    { weight: 1, arbitrary: fc.anything() },
  )

const FILTERS: (keyof SearchSettings)[] = [
  'minMcapUsd',
  'maxMcapUsd',
  'minLiquidityUsd',
  'maxTopHoldersPct',
  'maxBundledPct',
  'minScore',
  'scanSeconds',
]
const amounts = fc.oneof(between(-1e12, 1e12), between(0, 100), fc.double())
const tunings = replyWith({
  ...Object.fromEntries(FILTERS.map((name) => [name, field(amounts)])),
  look_for: field(fc.constantFrom('any', 'scalp', 'runner')),
  prefer: field(fc.array(fc.oneof(fc.constantFrom('rising', 'safety', 'size'), junk))),
  launchpad: field(fc.constantFrom('pump.fun', 'any')),
  reason: junk,
})
/** Whole numbers, as the Settings page suggests them. Fractions are an open finding. */
const users = fc
  .record({
    minMcapUsd: fc.integer({ min: 50_000, max: 5e7 }),
    maxMcapUsd: fc.integer({ min: 1e8, max: 1e12 }),
    minLiquidityUsd: fc.integer({ min: 10_000, max: 1e9 }),
    maxTopHoldersPct: fc.integer({ min: 5, max: 100 }),
    maxBundledPct: fc.integer({ min: 1, max: 100 }),
    minScore: fc.integer({ min: 0, max: 100 }),
  })
  .map((changes) => ({ ...DEFAULT_SETTINGS, ...changes }))

const probability = between(0, 1)
const judgements = fc.array(
  fc
    .record({
      provider: fc.constantFrom('claude' as const, 'grok' as const),
      pUpFirst: probability,
      pMoveAlreadySpent: probability,
      pManipulated: probability,
    })
    .map((given): JudgeAnswer => ({ ...answer(given.provider), ...given })),
  { maxLength: 6 },
)

describe('agents', () => {
  it('never loosen a safety filter, whatever they answer', () =>
    holds(fc.tuple(users, tunings), ([user, reply]) => {
      const now = { ...user, ...allowedChanges(user, reply) }
      expect(now.minMcapUsd).toBeGreaterThanOrEqual(user.minMcapUsd)
      expect(now.maxMcapUsd).toBeLessThanOrEqual(user.maxMcapUsd)
      expect(now.minLiquidityUsd).toBeGreaterThanOrEqual(user.minLiquidityUsd)
      expect(now.maxTopHoldersPct).toBeLessThanOrEqual(user.maxTopHoldersPct)
      expect(now.maxBundledPct).toBeLessThanOrEqual(user.maxBundledPct)
      expect(now.maxMcapUsd).toBeGreaterThanOrEqual(now.minMcapUsd * 2)
      expect(Object.keys(allowedChanges(user, reply)).filter((key) => !isFilter(key))).toEqual([])
    }))
  it('can only ask for known traits, strategies and launchpads', () =>
    holds(tunings, (reply) => {
      const { style, prefer, launchpad } = allowedPlan(reply, ['pump.fun'])
      expect(['any', 'scalp', 'pullback', 'runner', 'rebound']).toContain(style)
      expect(prefer.length).toBeLessThanOrEqual(3)
      expect(prefer.every((trait) => Object.hasOwn(TRAITS, trait))).toBe(true)
      expect(['pump.fun', null]).toContain(launchpad)
      expect(readTuning(DEFAULT_SETTINGS, reply, []).reason.length).toBeLessThanOrEqual(240)
    }))
  it('can only give a known command on something they can see', () => {
    const seen = {
      view: { page: 'feed' as const, coins: MINTS.map((mint) => ({ mint, text: mint })) },
      positions: [position({ id: 'one' }), position({ id: 'two' })],
    }
    return holds(
      replyWith({
        action: field(
          fc.constantFrom('open_coin', 'sell', 'consider_buying', 'scroll' as string, 'wait'),
        ),
        target: field(fc.constantFrom('1', '2', '3', '0', 'up', '')),
      }),
      (reply) => {
        const command = readCommand(reply, seen)
        if (typeof command === 'string') return
        expect(command.action).not.toBe('consider_buying')
        if (command.action === 'open_coin') expect(MINTS).toContain(command.mint)
        if (command.action === 'sell') expect(['one', 'two']).toContain(command.positionId)
      },
    )
  })
  it('an answer is read exactly or refused', () =>
    holds(
      replyWith({
        p_up_first: field(probability),
        p_move_already_spent: field(probability),
        p_manipulated: field(probability),
        best_strategy: field(fc.constantFrom('scalp', 'none')),
        note: junk,
      }),
      (reply) => {
        const read = (() => {
          try {
            return parseAnswer(reply)
          } catch {
            return null
          }
        })()
        if (!read) return
        const given = reply as Record<string, unknown>
        expect(read.pUpFirst).toBe(given['p_up_first'])
        expect(read.pManipulated).toBe(given['p_manipulated'])
        for (const share of [read.pUpFirst, read.pMoveAlreadySpent, read.pManipulated]) {
          expect(share).toBeGreaterThanOrEqual(0)
          expect(share).toBeLessThanOrEqual(1)
        }
        expect(['scalp', 'pullback', 'runner', 'rebound', 'none']).toContain(read.bestStrategy)
        expect(read.note.length).toBeLessThanOrEqual(200)
      },
    ))
  it('a coin is approved only when the lead is sure and nobody sees manipulation', () =>
    holds(fc.tuple(judgements, between(0.5, 0.95)), ([answers, minConfidence]) => {
      const { ok, confidence } = combine(answers, [], minConfidence)
      if (!ok) return
      const lead = answers.some(({ provider }) => provider === 'claude') ? 'claude' : 'grok'
      const own = answers.filter(({ provider }) => provider === lead)
      expect(own.length).toBeGreaterThan(0)
      expect(confidence).toBeGreaterThanOrEqual(minConfidence)
      expect(Math.max(...own.map(({ pUpFirst }) => pUpFirst))).toBeGreaterThanOrEqual(minConfidence)
      for (const provider of ['claude', 'grok']) {
        const risks = answers
          .filter((entry) => entry.provider === provider)
          .map(({ pManipulated }) => pManipulated)
        if (risks.length) expect(Math.min(...risks)).toBeLessThanOrEqual(RULES.maxManipulated)
      }
      expect(chosenStrategy(answers)).toBeNull()
    }))
})
const isFilter = (key: string) => (FILTERS as string[]).includes(key)

describe('no coin on the wrong side of a rule is bought', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] }))
  afterEach(() => void vi.useRealTimers())

  it('by a scan or by an agent on a coin page, even when every judge approves', async () => {
    const seen = { bought: 0 }
    const keys = fc.subarray([
      'mcapUsd',
      'liquidityUsd',
      'topHoldersPct',
      'bundledPct',
      'mintAuthorityDisabled',
      'freezeAuthorityDisabled',
      'rugRisks',
    ] as const)
    /** A good coin with some of its facts replaced by anything. */
    const facts = fc
      .tuple(coins, keys)
      .map(([coin, some]) => Object.fromEntries(some.map((key) => [key, coin[key]])))
    await holds(
      fc.record({ facts, byAgent: fc.boolean() }),
      async ({ facts, byAgent }) => {
        const world = new DeskWorld()
        world.facts = facts
        world.command = { action: 'consider_buying', target: '', reason: '' }
        world.openPage = byAgent ? 'CoinA' : null
        world.desk.start()
        if (byAgent) {
          world.now += 60_000
          void world.desk.pilotTurn()
          await new Promise<void>((resolve) => setImmediate(resolve))
        } else await world.scan()
        const approve = { ...answer('claude', 0.9), bestStrategy: 'scalp' as const }
        while (world.asked.length) await world.reply([approve, answer('grok', 0.9)])
        const { settings, positions } = world.desk
        const coin = candidate(facts)
        const isAllowed =
          coin.mcapUsd >= settings.minMcapUsd &&
          coin.mcapUsd <= settings.maxMcapUsd &&
          coin.liquidityUsd >= settings.minLiquidityUsd &&
          (coin.topHoldersPct ?? 0) <= settings.maxTopHoldersPct &&
          (coin.bundledPct ?? 0) <= settings.maxBundledPct &&
          coin.mintAuthorityDisabled === true &&
          coin.freezeAuthorityDisabled === true &&
          coin.rugRisks !== null &&
          !coin.rugRisks.some((name) => name !== 'Low liquidity')
        if (!isAllowed) expect(positions).toHaveLength(0)
        seen.bought += positions.length
        await world.store.close()
      },
      300,
    )
    if (!process.env['REPLAY']) expect(seen.bought).toBeGreaterThan(50)
  })
})

import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Store } from '../server/store.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { ProviderUsage, Settings } from '../shared/types.ts'
import { STRATEGIES } from '../server/engine/strategies.ts'
import { guideSteps, readyModels } from '../web/src/guideSteps.ts'
import { pool } from './engine/helpers.ts'

const model = (over: Partial<ProviderUsage> = {}) =>
  ({ provider: 'claude', enabled: true, configured: true, level: 'ok', ...over }) as ProviderUsage
type Facts = Parameters<typeof guideSteps>[0]
const facts = (usage: ProviderUsage[], over: Partial<Facts> = {}): Facts => ({
  ...{ usage, strategies: STRATEGIES, settings: DEFAULT_SETTINGS, strategyRecord: [] },
  pool: { ...pool(), strategy: 'scalp' } as unknown as Facts['pool'],
  ...over,
})
const saidBy = (own: Facts) => guideSteps(own).map(({ text }) => text)

describe('the tour of the first start', () => {
  it('points only at things that are on the page', () => {
    const page = readdirSync('web/src')
      .filter((file) => file.endsWith('.tsx'))
      .map((file) => readFileSync(`web/src/${file}`, 'utf8'))
      .join('\n')
    const targets = guideSteps(facts([])).flatMap(({ target }) => target ?? [])
    expect(targets.length).toBeGreaterThan(5)
    for (const target of targets) expect(page).toMatch(new RegExp(`['"]${target}['"]`))
  })
  it('says who can start, and what is still missing', () => {
    expect(readyModels({ usage: [model(), model({ level: 'stop' })] })).toBe(1)
    expect(readyModels({ usage: [model({ configured: false }), model({ enabled: false })] })).toBe(
      0,
    )
    expect(saidBy(facts([model()])).at(-1)).toContain('Scalp goes first')
    expect(saidBy(facts([])).at(-1)).toContain('nobody trades')
  })
  it('praises a strategy only when it was measured on enough coins and made money', () => {
    const last = (measured: number, avgPct: number) =>
      saidBy(
        facts([model()], {
          strategyRecord: [{ strategy: 'scalp', measured, avgPct }] as Facts['strategyRecord'],
        }),
      ).at(-1)
    expect(last(20, 1)).toContain('made the most')
    expect(last(19, 9)).not.toContain('made the most')
    expect(last(60, -1)).not.toContain('made the most')
  })
  it('never offers to turn on real money, and never asks for a key', () => {
    const real = guideSteps(facts([model()])).find(({ id }) => id === 'real-money')!
    expect(real.text).toMatch(/Only you can ever turn it on/)
    expect(real.text).toMatch(/No agent can .*see your wallet key or ask you for it/)
    const guide = readFileSync('web/src/Guide.tsx', 'utf8')
    expect(guide).not.toMatch(/live\/|<input|secret/i)
  })
})

describe('who sees it', () => {
  const seen = (settings?: Partial<Settings>) => {
    const store = new Store(':memory:')
    if (settings) store.saveSettings(settings as Settings)
    return store.settings().hasSeenGuide
  }
  it('is a new user, and nobody who used the app before there was a tour', () => {
    expect(seen()).toBe(false)
    const { hasSeenGuide, ...before } = DEFAULT_SETTINGS
    expect(hasSeenGuide).toBe(false)
    expect(seen(before)).toBe(true)
    expect(seen({ ...before, hasSeenGuide: false })).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import { limitName } from '../server/agents/grok.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { Store } from '../server/store.ts'
import { headsUps } from '../shared/headsUp.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'

const NOW = Date.UTC(2026, 11, 31, 12)
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const setup = () => {
  const usage = new UsageTracker(new Store(':memory:'))
  usage.setConfigured('claude', true)
  usage.setConfigured('grok', true)
  return { usage, look: (at = NOW) => usage.usage('claude', DEFAULT_SETTINGS, at) }
}
const claudeAt = (usedPct: number) => {
  const { usage, look } = setup()
  usage.reportWindows('claude', [{ label: 'weekly limit', usedPct, resetsAt: NOW + DAY }], NOW)
  return look()
}

describe('how much of a model is used', () => {
  it.each([
    [94.9, 'ok'],
    [95, 'warn'],
    [97.9, 'warn'],
    [98, 'stop'],
    [100, 'stop'],
  ])('at %d%% the level is %s', (usedPct, level) => {
    expect(claudeAt(usedPct).level).toBe(level)
  })

  it('shows a used-up plan as 100% with its own reset, next to the other limits', () => {
    const { usage } = setup()
    usage.reportBlocked('grok', NOW + 6 * DAY, 'usage limit reached', 'weekly limit')
    const grok = usage.usage('grok', DEFAULT_SETTINGS, NOW)
    expect(grok).toMatchObject({ level: 'stop', usedPct: 100, windowLabel: 'weekly limit' })
    expect(grok.windows).toMatchObject([
      { label: 'weekly limit', usedPct: 100, resetsAt: NOW + 6 * DAY },
      { label: 'your daily budget', usedPct: 0 },
    ])
    expect(usage.routing(DEFAULT_SETTINGS, NOW).detail).toContain('100% of weekly limit used')
    const after = usage.usage('grok', DEFAULT_SETTINGS, NOW + 6 * DAY)
    expect(after).toMatchObject({ level: 'ok', usedPct: 0 })
  })

  it('says how old the figures are', () => {
    const { usage, look } = setup()
    expect(look().toldAt).toBeNull()
    usage.reportWindows('claude', [{ label: 'x', usedPct: 5, resetsAt: NOW + HOUR }], NOW - 60_000)
    expect(look().toldAt).toBe(NOW - 60_000)
  })

  it('fills the limit that ran out, and leaves the other as it is', () => {
    const { usage, look } = setup()
    usage.reportWindows('claude', [
      { label: '5-hour limit', usedPct: 96, resetsAt: NOW + HOUR },
      { label: 'weekly limit', usedPct: 50, resetsAt: NOW + DAY },
    ])
    usage.reportBlocked('claude', NOW + HOUR, 'usage limit reached')
    expect(look().windows.map(({ usedPct }) => usedPct)).toEqual([100, 50])
  })

  it('never calls a limit used up when the model only failed', () => {
    const { usage, look } = setup()
    for (const latencyMs of [1, 2, 3])
      usage.record('claude', { latencyMs, tokens: 0, error: 'no answer' }, NOW)
    expect(look()).toMatchObject({ level: 'stop', usedPct: null, windows: [] })
    expect(look().windowLabel).toContain('failed 3 times')
  })

  it('reads which limit it is from the words of the provider', () => {
    expect(limitName('You hit your weekly usage limit. Resets in 6 days')).toBe('weekly limit')
    expect(limitName('Usage limit reached. Resets in 3 hours')).toBe('plan limit')
  })
})

describe('a heads-up', () => {
  const told = (usedPct: number, resetsAt = NOW + HOUR) => {
    const { usage } = setup()
    usage.reportWindows('claude', [{ label: '5-hour limit', usedPct, resetsAt }], NOW)
    return headsUps(usage.usage('claude', DEFAULT_SETTINGS, NOW)).map(({ key }) => key)
  }
  it('comes at 80%, at 90% and when it runs out, once each, and again after a reset', () => {
    expect(told(79.9)).toEqual([])
    expect(told(80)).toHaveLength(1)
    expect(told(89)).toEqual(told(80))
    expect(told(90)).not.toEqual(told(80))
    expect(told(97)).toEqual(told(90))
    expect(told(98)).not.toEqual(told(90))
    expect(told(80, NOW + 6 * HOUR)).not.toEqual(told(80))
  })
  it('also comes for a model that is off here, because other threads use the same plan', () => {
    const { usage } = setup()
    usage.reportWindows('claude', [{ label: 'x', usedPct: 95, resetsAt: NOW + HOUR }], NOW)
    const settings = {
      ...DEFAULT_SETTINGS,
      providers: { claude: false, grok: false, openai: false, gemini: false, local: true },
    }
    expect(usage.all(settings, NOW).flatMap(headsUps)).toMatchObject([{ label: 'x', usedPct: 95 }])
    // Who is not signed in, or has no limit at all, has nothing to warn about.
    usage.setConfigured('claude', false)
    usage.setConfigured('local', true)
    expect(usage.all(settings, NOW).flatMap(headsUps)).toEqual([])
  })
})

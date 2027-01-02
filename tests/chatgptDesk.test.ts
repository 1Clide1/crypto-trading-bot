import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { AgentActivity, ProviderId } from '../shared/types.ts'
import { ModelIcon } from '../web/src/ModelIcon.tsx'
import { MODEL, TINT } from '../web/src/lib.tsx'
import { placesAround, visibleTeam } from '../web/src/Agents.tsx'
import { verdictProviders } from '../web/src/Desk.tsx'

const providers: ProviderId[] = ['claude', 'grok', 'openai', 'local']
it('keeps ChatGPT off until enabled and labels the provider and its models consistently', () => {
  expect(DEFAULT_SETTINGS.providers.openai).toBe(false)
  expect(MODEL.openai).toBe('ChatGPT')
  expect(new Set(providers.map((provider) => TINT[provider])).size).toBe(4)
  const icon = (model: string) => renderToStaticMarkup(createElement(ModelIcon, { model }))
  expect(icon('openai')).toBe(icon('gpt-6.3-astra'))
  expect(icon('openai')).toContain('<path')
  expect(icon('openai')).not.toBe(icon('grok'))
})

it('shows every enabled team once per seat across all sixteen switch combinations', () => {
  const all = providers.flatMap((provider) =>
    ['Momentum', 'Safety', 'Skeptic'].map((seat): AgentActivity => ({
      provider,
      seat,
      thinkingAbout: [],
      said: null,
      problem: null,
    })),
  )
  for (const mask of Array.from({ length: 16 }, (_, index) => index)) {
    const enabled = {
      claude: !!(mask & 1),
      grok: !!(mask & 2),
      openai: !!(mask & 4),
      gemini: false,
      local: !!(mask & 8),
    }
    const team = visibleTeam(all, enabled, 3)
    const expected = providers.filter((provider) => enabled[provider])
    expect(team.map((row) => row.provider)).toEqual([...expected, ...expected, ...expected])
  }
  const full = placesAround(12).filter((place) => place.column.includes('span'))
  expect(full.map((place) => place.column)).toEqual([
    '2 / span 3',
    '5 / span 3',
    '8 / span 3',
    '11 / span 3',
  ])
  expect(
    visibleTeam(all, { ...DEFAULT_SETTINGS.providers, local: true }, 1).filter(
      (row) => row.provider === 'local',
    ),
  ).toHaveLength(1)
})
it('keeps a past answer or failure visible after a provider is switched off', () => {
  const usage = providers.map((provider) => ({ provider, enabled: provider === 'local' }))
  expect(verdictProviders(usage, [], [])).toEqual(['local'])
  expect(
    verdictProviders(
      usage,
      [{ provider: 'openai' }, { provider: 'openai' }],
      [{ provider: 'grok' }],
    ),
  ).toEqual(['grok', 'openai', 'local'])
})

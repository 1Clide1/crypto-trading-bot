import { describe, expect, it, vi } from 'vitest'
import { SignIns } from '../server/agents/signIn.ts'
import type { SignInMethod } from '../server/agents/signIn.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { Store } from '../server/store.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'

function setup(open: SignInMethod['open'] = async () => undefined) {
  const usage = new UsageTracker(new Store(':memory:'))
  const signedIn = { claude: true, grok: false }
  const method = (provider: 'claude' | 'grok'): SignInMethod => ({
    isSignedIn: async () => ({
      ok: signedIn[provider],
      error: signedIn[provider] ? null : 'Not connected yet.',
    }),
    open,
  })
  const sayHello = vi.fn(async () => ({ ok: true, detail: 'Answered.' }))
  const announce = vi.fn()
  const signIns = new SignIns({
    usage,
    judges: { sayHello },
    settings: () => DEFAULT_SETTINGS,
    onChange: vi.fn(),
    announce,
    methods: { claude: method('claude'), grok: method('grok') },
  })
  return { usage, signedIn, sayHello, announce, signIns }
}

describe('SignIns', () => {
  it('notices a sign-in by itself, tests it once, and uses the model straight away', async () => {
    const { usage, signedIn, sayHello, signIns } = setup()
    await signIns.refresh()
    expect(usage.routing(DEFAULT_SETTINGS).active).toEqual(['claude'])
    signedIn.grok = true
    await signIns.refresh()
    await signIns.refresh()
    expect(usage.routing(DEFAULT_SETTINGS).active).toEqual(['claude', 'grok'])
    expect(sayHello).toHaveBeenCalledTimes(2)
    expect(signIns.state.grok.check).toEqual({ ok: true, detail: 'Answered.' })
  })
  it('stops using a model that was signed out', async () => {
    const { usage, signedIn, announce, signIns } = setup()
    await signIns.refresh()
    signedIn.claude = false
    await signIns.refresh()
    expect(usage.routing(DEFAULT_SETTINGS).active).toEqual([])
    expect(announce).toHaveBeenLastCalledWith('claude', false, expect.stringMatching(/signed out/))
  })
  it('shows the sign-in page, then connects when the user approves', async () => {
    const approve = Promise.withResolvers<undefined>()
    const { signedIn, signIns } = setup(async (onUrl) => {
      onUrl('https://example.com/sign-in')
      await approve.promise
    })
    signIns.start('grok')
    expect(signIns.state.grok).toMatchObject({ waiting: true, url: 'https://example.com/sign-in' })
    signedIn.grok = true
    approve.resolve(undefined)
    await vi.waitFor(() => expect(signIns.state.grok.check).toMatchObject({ ok: true }))
    expect(signIns.state.grok).toMatchObject({ waiting: false, url: null })
  })
  it('explains a sign-in that was cancelled', async () => {
    const { signIns } = setup(async () => Promise.reject(new Error('Login was cancelled.')))
    signIns.start('grok')
    await vi.waitFor(() => expect(signIns.state.grok.error).toBe('Login was cancelled.'))
  })
})

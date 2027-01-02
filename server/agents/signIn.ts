import { spawn } from 'node:child_process'
import type { ProviderId, Settings, SignIn } from '../../shared/types.ts'
import { claudeSignedIn } from './claude.ts'
import { chatGptSignIn, chatGptSignedIn, reportLimits } from './chatgpt.ts'
import { geminiConfigured } from './gemini.ts'
import { grokSignedIn, grokSignIn } from './grok.ts'
import type { Judges } from './judges.ts'
import type { UsageTracker } from './usage.ts'

const GIVE_UP_MS = 15 * 60_000
const PROVIDERS: ProviderId[] = ['claude', 'grok', 'openai', 'gemini', 'local']
const NAME: Record<ProviderId, string> = {
  ...{ claude: 'Claude', grok: 'Grok', openai: 'ChatGPT', gemini: 'Gemini', local: 'Local AI' },
}

export interface SignInMethod {
  isSignedIn: () => Promise<{ ok: boolean; error: string | null }>
  /** Opens the provider's own sign-in page and resolves when the user has finished. */
  open: (onUrl: (url: string) => void, signal: AbortSignal) => Promise<void>
  /** Reads how much of the plan is used without asking the model anything. */
  readUsage?: (usage: UsageTracker) => Promise<void>
}

/** Claude Code runs its own sign-in: it opens the page and stores the result itself. */
function claudeSignIn(onUrl: (url: string) => void, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const login = spawn('claude', ['auth', 'login'], { windowsHide: true, signal })
    const look = (chunk: string) => {
      const url = /https:\/\/\S+/.exec(chunk)?.[0]
      if (url) onUrl(url)
    }
    login.stdout.setEncoding('utf8').on('data', look)
    login.stderr.setEncoding('utf8').on('data', look)
    login.on('error', reject)
    login.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error('Claude sign-in was not finished.')),
    )
  })
}

const METHODS: Record<Exclude<ProviderId, 'local'>, SignInMethod> = {
  claude: { isSignedIn: claudeSignedIn, open: claudeSignIn },
  grok: { isSignedIn: grokSignedIn, open: grokSignIn },
  openai: { isSignedIn: chatGptSignedIn, open: chatGptSignIn, readUsage: reportLimits },
  gemini: {
    isSignedIn: geminiConfigured,
    open: () => Promise.reject(new Error('Enter a free-tier Gemini API key in Cloud models.')),
  },
}

interface SignInDeps {
  usage: UsageTracker
  judges: Pick<Judges, 'sayHello'>
  settings: () => Settings
  onChange: () => void
  announce: (provider: ProviderId, good: boolean, text: string) => void
  /** Whether a model on this computer can work now. */
  local?: SignInMethod['isSignedIn']
  methods?: Partial<Record<ProviderId, SignInMethod>>
}

/** Notices when a model is signed in, wherever that happened, and checks that it really answers. */
export class SignIns {
  state: Record<ProviderId, SignIn> = {
    claude: { waiting: false, url: null, error: null, check: null },
    grok: { waiting: false, url: null, error: null, check: null },
    openai: { waiting: false, url: null, error: null, check: null },
    gemini: { waiting: false, url: null, error: null, check: null },
    local: { waiting: false, url: null, error: null, check: null },
  }
  #deps: SignInDeps
  #methods: Record<ProviderId, SignInMethod>
  #timer: NodeJS.Timeout | null = null
  constructor(deps: SignInDeps) {
    this.#deps = deps
    const local: SignInMethod = {
      isSignedIn: deps.local ?? (() => Promise.resolve({ ok: false, error: null })),
      open: () => Promise.reject(new Error('A local model needs no sign-in.')),
    }
    this.#methods = { ...METHODS, local, ...deps.methods }
  }

  #update(provider: ProviderId, change: Partial<SignIn>) {
    this.state = { ...this.state, [provider]: { ...this.state[provider], ...change } }
    this.#deps.onChange()
  }

  watch() {
    this.#timer = setInterval(() => void this.refresh(), 10_000)
    return this.refresh()
  }
  stop() {
    if (this.#timer) clearInterval(this.#timer)
  }

  async refresh() {
    await Promise.all(PROVIDERS.map((provider) => this.#refreshOne(provider)))
  }

  async #refreshOne(provider: ProviderId) {
    const { usage, announce } = this.#deps
    const before = usage.isConfigured(provider)
    const { ok, error } = await this.#methods[provider].isSignedIn()
    usage.setConfigured(provider, ok, error)
    // Other work on the same plan uses it up as well, so this counts while the desk does not ask.
    if (ok) void this.#methods[provider].readUsage?.(usage).catch(() => {})
    if (ok !== before) {
      this.#deps.onChange()
      if (!ok) {
        this.#update(provider, { check: null })
        return announce(
          provider,
          false,
          provider === 'local' ? `Stopped. ${error ?? ''}` : `${NAME[provider]} was signed out.`,
        )
      }
      announce(
        provider,
        true,
        provider === 'local' ? 'Ready on this computer.' : `${NAME[provider]} is signed in.`,
      )
    }
    // A model that is switched off is not asked anything, until it is switched on.
    const isOn = this.#deps.settings().providers[provider]
    if (ok && isOn && this.state[provider].check === null) await this.test(provider)
  }

  /** Being signed in is not proof that it works, so ask it something. */
  async test(provider: ProviderId) {
    this.#update(provider, { check: 'testing' })
    const reply = await this.#deps.judges.sayHello(provider, this.#deps.settings())
    this.#update(provider, { check: reply })
    if (!reply.ok) this.#deps.announce(provider, false, `Test question failed: ${reply.detail}`)
  }

  start(provider: ProviderId) {
    if (this.state[provider].waiting) return
    this.#update(provider, { waiting: true, url: null, error: null })
    void this.#methods[provider]
      .open((url) => this.#update(provider, { url }), AbortSignal.timeout(GIVE_UP_MS))
      .then(
        () => this.#update(provider, { waiting: false, url: null }),
        (error: unknown) =>
          this.#update(provider, { waiting: false, url: null, error: (error as Error).message }),
      )
      .then(() => this.#refreshOne(provider))
  }
}

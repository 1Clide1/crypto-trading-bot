import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { askChatGpt, readStatus, reportLimits, windowsOf } from '../server/agents/chatgpt.ts'
import type { StartCodex } from '../server/agents/chatgpt.ts'
import { ANSWER_SCHEMA, leadOf } from '../server/agents/judges.ts'
import { UsageTracker } from '../server/agents/usage.ts'
import { Store } from '../server/store.ts'
import { modelTitle } from '../shared/modelNames.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import type { Settings } from '../shared/types.ts'

const SOON = Math.floor(Date.now() / 1000) + 3_600
const limitsAt = (usedPercent: number) => ({
  rateLimits: {
    primary: { usedPercent, windowDurationMins: 300, resetsAt: SOON },
    secondary: { usedPercent: 12, windowDurationMins: 10_080, resetsAt: SOON + 86_400 },
  },
})

/** A made-up Codex. Nothing here reaches OpenAI. */
function fakeCodex(lines: object[], usedPercent = 40) {
  const started: { args: string[]; prompt: string; isKilled: boolean }[] = []
  const start: StartCodex = (args) => {
    const own = { args, prompt: '', isKilled: false }
    started.push(own)
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()]
    const child = Object.assign(new EventEmitter(), {
      ...{ stdin, stdout, stderr },
      kill: () => {
        own.isKilled = true
        return true
      },
    })
    const say = (message: object) => stdout.write(`${JSON.stringify(message)}\n`)
    if (args[0] === 'app-server')
      stdin.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString().trim().split('\n')) {
          const { id } = JSON.parse(line) as { id?: number }
          if (id === 1) say({ id, result: {} })
          if (id === 2) say({ id, result: limitsAt(usedPercent) })
        }
      })
    else {
      stdin.on('data', (chunk: Buffer) => (own.prompt += chunk.toString()))
      stdin.on('end', () => {
        for (const line of lines) say(line)
        if (lines.length) setImmediate(() => child.emit('close', 0))
      })
    }
    return child as unknown as ChildProcessWithoutNullStreams
  }
  return { start, started }
}
const usageOf = () => {
  const usage = new UsageTracker(new Store(':memory:'))
  usage.setConfigured('openai', true)
  return usage
}
const on: Settings = {
  ...DEFAULT_SETTINGS,
  providers: { claude: false, grok: false, openai: true, gemini: false, local: false },
}
const request = {
  ...{
    schema: ANSWER_SCHEMA,
    system: 'Judge tokens.',
    prompt: 'This one.',
    model: 'gpt-6.3-astra',
  },
  timeoutMs: 1_000,
}
const ANSWERED = [
  { type: 'thread.started', thread_id: 'x' },
  { type: 'item.completed', item: { type: 'agent_message', text: '{"p_up_first":0.6}' } },
  { type: 'turn.completed', usage: { input_tokens: 90, output_tokens: 10 } },
]

describe('ChatGPT', () => {
  it('gets the question and nothing it could act with', async () => {
    const { start, started } = fakeCodex(ANSWERED)
    const reply = await askChatGpt(request, usageOf(), start)
    expect(reply).toMatchObject({ value: { p_up_first: 0.6 }, tokens: 100, tokensIn: 90 })
    const [{ args, prompt }] = started as [(typeof started)[number]]
    expect(prompt).toContain('This one.')
    // The question is never on the command line, where other programs can read it.
    expect(args.join(' ')).not.toContain('This one.')
    for (const flag of ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--no-subagents'])
      expect(args).toContain(flag)
    expect(args[args.indexOf('--sandbox') + 1]).toBe('read-only')
    expect(args[args.indexOf('--web-search') + 1]).toBe('disabled')
    const off = args.flatMap((flag, index) => (flag === '--disable' ? [args[index + 1]] : []))
    for (const tool of ['shell_tool', 'unified_exec', 'browser_use', 'computer_use', 'plugins'])
      expect(off).toContain(tool)
  })
  it('says why there is no answer, and gives up in time', async () => {
    const failed = fakeCodex([{ type: 'turn.failed', error: { message: 'The model is gone.' } }])
    await expect(askChatGpt(request, usageOf(), failed.start)).rejects.toThrow('The model is gone.')
    const silent = fakeCodex([])
    await expect(
      askChatGpt({ ...request, timeoutMs: 20 }, usageOf(), silent.start),
    ).rejects.toThrow('no answer within 0.02s')
    expect(silent.started[0]!.isKilled).toBe(true)
  })
  it('rests until the reset when the plan is used up, and says which limit it is', async () => {
    const usage = usageOf()
    const message = "You've hit your usage limit."
    const { start } = fakeCodex([{ type: 'turn.failed', error: { message } }], 100)
    await expect(askChatGpt(request, usage, start)).rejects.toThrow('usage limit')
    expect(usage.usage('openai', on)).toMatchObject({
      ...{ level: 'stop', trouble: null, windowLabel: '5-hour limit', resetsAt: SOON * 1000 },
    })
    expect(usage.routing(on).active).toEqual([])
  })
  it('shows both limits with their resets, and leaves out what it does not know', () => {
    expect(windowsOf(limitsAt(40))).toEqual([
      { label: '5-hour limit', usedPct: 40, resetsAt: SOON * 1000 },
      { label: 'weekly limit', usedPct: 12, resetsAt: (SOON + 86_400) * 1000 },
    ])
    expect(windowsOf({ rateLimits: { primary: null, secondary: null } })).toEqual([])
    expect(windowsOf('nonsense')).toEqual([])
  })
  it('knows what is used without asking a question, because other work uses the same plan', async () => {
    const usage = usageOf()
    const { start, started } = fakeCodex([], 85)
    await reportLimits(usage, start, false, 0)
    expect(started.map(({ args }) => args[0])).toEqual(['app-server'])
    expect(usage.usage('openai', on)).toMatchObject({ usedPct: 85, windowLabel: '5-hour limit' })
  })
  it('never uses an API key, because each question would cost money', () => {
    expect(readStatus('Logged in using ChatGPT').ok).toBe(true)
    expect(readStatus('Logged in using an API key - sk-proj-***')).toMatchObject({ ok: false })
    expect(readStatus('Logged in using an API key').error).toContain('costs money')
    expect(readStatus('Not logged in').ok).toBe(false)
  })
  it('is off until the user turns it on, and then steps in after Claude and Grok', () => {
    expect(DEFAULT_SETTINGS.providers.openai).toBe(false)
    // Settings from before there was a fourth model know nothing of it.
    const store = new Store(':memory:')
    const { claude, grok, local } = DEFAULT_SETTINGS.providers
    store.saveSettings({ ...DEFAULT_SETTINGS, providers: { claude, grok, local } as never })
    expect(store.settings().providers.openai).toBe(false)
    expect(leadOf(['openai', 'grok', 'claude'])).toBe('claude')
    expect(leadOf(['openai', 'grok'])).toBe('grok')
    expect(leadOf(['local', 'openai'])).toBe('openai')
  })
  it('has a readable name', () => {
    expect(modelTitle('gpt-6.3-astra')).toBe('GPT 6.3 Astra')
  })
})

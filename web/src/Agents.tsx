import { useState } from 'react'
import type { CSSProperties } from 'react'
import type { AgentActivity, DeskSnapshot, ProviderId } from '../../shared/types.ts'
import { Button, MODEL, Problem, post, useAction } from './lib.tsx'

/** Each kind of work has its own colour, whichever model does it. */
const CATCH = { name: 'Looks for the catch', color: 'var(--pink)' }
const JOB: Record<ProviderId, Record<string, { name: string; color: string }>> = {
  claude: {
    Momentum: { name: 'Buys and sells', color: 'var(--mint)' },
    Skeptic: CATCH,
    Safety: { name: 'Checks who holds it', color: 'var(--sky)' },
  },
  grok: {
    Momentum: { name: 'Runs the feed', color: 'var(--violet)' },
    Skeptic: CATCH,
    Safety: { name: 'Checks for tricks', color: 'var(--sky)' },
  },
}
const jobOf = ({ provider, seat }: AgentActivity) => JOB[provider][seat] ?? CATCH
/** What an agent says while nobody needs it. */
const IDLE: Record<string, string> = {
  'claude Momentum': 'Waiting for a coin worth a look.',
  'grok Momentum': 'Watching what works, to sort the feed.',
  'grok Skeptic': 'Resting. I join when you choose more agents.',
  'grok Safety': 'Waiting for a coin to check.',
}
const FRESH_MS = 10 * 60_000

type Mood = 'asleep' | 'resting' | 'thinking' | 'keen' | 'doubtful' | 'worried'

function moodOf(agent: AgentActivity, connected: boolean): Mood {
  if (!connected) return 'asleep'
  if (agent.thinkingAbout.length) return 'thinking'
  if (agent.problem) return 'worried'
  if (!agent.said || Date.now() - agent.said.at > FRESH_MS) return 'resting'
  return agent.said.pUpFirst >= 0.6 ? 'keen' : 'doubtful'
}

const MOUTH: Record<Mood, string> = {
  asleep: 'M42 66 Q50 69 58 66',
  resting: 'M41 64 Q50 70 59 64',
  thinking: 'M45 67 Q50 64 55 67',
  keen: 'M37 62 Q50 77 63 62',
  doubtful: 'M41 69 Q50 63 59 68',
  worried: 'M40 70 Q50 61 60 70',
}

/** Each job carries its own prop, so the three can be told apart without reading. */
function Prop({ seat }: { seat: string }) {
  if (seat === 'Momentum')
    return (
      <g
        className="fill-none stroke-ink"
        strokeWidth="3.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M50 13 V3" />
        <path d="M44 8 L50 2 L56 8" />
      </g>
    )
  if (seat === 'Skeptic')
    return (
      <g className="fill-none stroke-ink" strokeWidth="3">
        <circle cx="63" cy="46" r="11.5" />
        <path d="M71.5 54 L80 66" strokeLinecap="round" />
        <path d="M30 30 L43 34" strokeLinecap="round" />
      </g>
    )
  return (
    <path
      d="M50 80 L61 84 V91 Q61 98 50 102 Q39 98 39 91 V84 Z"
      className="fill-ink stroke-panel"
      strokeWidth="2"
    />
  )
}

/** Little bubbles that rise around a character: left, size and delay. */
const FIZZ = [
  [14, 9, 0],
  [80, 13, 1.7],
  [66, 7, 3.1],
  [26, 6, 4.2],
] as const

function Character({ agent, mood }: { agent: AgentActivity; mood: Mood }) {
  const { color } = jobOf(agent)
  const id = `${agent.provider}-${agent.seat}`
  const isAsleep = mood === 'asleep'
  const glance = mood === 'thinking' ? -3 : 0
  return (
    <div
      className={`relative mt-3 size-30 shrink-0 ${isAsleep ? 'opacity-60 saturate-50' : ''}`}
      style={{ '--job': color } as CSSProperties}
    >
      <span className={`aura ${mood === 'thinking' || mood === 'keen' ? 'aura-bright' : ''}`} />
      {!isAsleep &&
        FIZZ.map(([left, size, delay]) => (
          <span
            key={left}
            className="fizz"
            style={{ left: `${left}%`, width: size, height: size, animationDelay: `${delay}s` }}
          />
        ))}
      <svg
        viewBox="-4 -2 108 108"
        role="img"
        aria-label={`${MODEL[agent.provider]}, ${agent.seat}, ${mood}`}
        className="bubble relative size-full"
        style={{ animationDelay: `${(id.length % 7) * -0.9}s` }}
      >
        <defs>
          <radialGradient id={id} cx="0.38" cy="0.3" r="0.78">
            <stop offset="0" stopColor="white" />
            <stop offset="0.3" stopColor={`color-mix(in srgb, ${color} 45%, white)`} />
            <stop offset="0.78" stopColor={color} />
            <stop offset="1" stopColor={`color-mix(in srgb, ${color} 70%, white)`} />
          </radialGradient>
          <linearGradient id={`${id}-rim`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="white" />
            <stop offset="0.35" stopColor="var(--pink)" />
            <stop offset="0.65" stopColor="var(--sky)" />
            <stop offset="1" stopColor="var(--mint)" />
          </linearGradient>
        </defs>
        <circle cx="50" cy="52" r="41" fill={`url(#${id})`} />
        <circle
          cx="50"
          cy="52"
          r="40"
          fill="none"
          stroke={`url(#${id}-rim)`}
          strokeOpacity="0.8"
          strokeWidth="2"
        />
        <g fill="white">
          <ellipse cx="32" cy="27" rx="13" ry="6.5" opacity="0.9" transform="rotate(-34 32 27)" />
          <circle cx="19.5" cy="42" r="3" opacity="0.8" />
          <path
            d="M66 84 Q80 77 84 62"
            fill="none"
            stroke="white"
            strokeWidth="4"
            strokeLinecap="round"
            opacity="0.5"
          />
        </g>
        <g fill="var(--pink)" opacity="0.38">
          <ellipse cx="27" cy="60" rx="6.5" ry="4" />
          <ellipse cx="73" cy="60" rx="6.5" ry="4" />
        </g>
        {isAsleep ? (
          <path
            d="M31 47 Q37 51 43 47 M57 47 Q63 51 69 47"
            fill="none"
            stroke="#14181b"
            strokeWidth="3.5"
            strokeLinecap="round"
          />
        ) : (
          <g className="eyes" fill="#14181b">
            <ellipse cx="37" cy={47 + glance} rx="5.4" ry="7.4" />
            <ellipse cx="63" cy={47 + glance} rx="5.4" ry="7.4" />
            <circle cx="39" cy={44 + glance} r="2.2" fill="white" />
            <circle cx="65" cy={44 + glance} r="2.2" fill="white" />
            <circle cx="35.4" cy={50 + glance} r="1.1" fill="white" />
            <circle cx="61.4" cy={50 + glance} r="1.1" fill="white" />
          </g>
        )}
        <path
          d={MOUTH[mood]}
          fill="none"
          stroke="#14181b"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <Prop seat={agent.seat} />
      </svg>
    </div>
  )
}

function speech(agent: AgentActivity, mood: Mood, desk: DeskSnapshot): string {
  if (mood === 'asleep')
    return desk.signIns[agent.provider].waiting
      ? 'Approve me in your browser and I will wake up.'
      : 'Zzz. Sign me in and I will wake up.'
  if (mood === 'thinking') return `Looking at ${agent.thinkingAbout.join(' and ')}`
  if (mood === 'worried') return `Something went wrong: ${agent.problem}`
  if (agent.said && mood !== 'resting') return agent.said.text
  if (desk.control === 'user') return 'You have the controls. I will wait.'
  if (!desk.running) return 'Ready when you are.'
  return IDLE[`${agent.provider} ${agent.seat}`] ?? 'On call. I join when a decision is close.'
}

interface Words {
  text: string
  symbol: string | null
  odds: number | null
  isThinking: boolean
}

function Bubble({ words, isLeaving }: { words: Words; isLeaving: boolean }) {
  const { text, symbol, odds, isThinking } = words
  return (
    <div
      aria-hidden={isLeaving}
      className={`speech glass w-full rounded-3xl px-3.5 py-2.5 text-[13px] leading-snug ${isLeaving ? 'speech-out' : 'speech-in'}`}
    >
      {symbol !== null && odds !== null && (
        <p className="flex items-baseline justify-between gap-2">
          <b className="truncate">{symbol}</b>
          <b className={`text-lg leading-none ${odds >= 0.6 ? 'text-up' : 'text-down'}`}>
            {Math.round(odds * 100)}%
          </b>
        </p>
      )}
      <p className="line-clamp-4">
        {text}
        {isThinking && (
          <span className="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        )}
      </p>
    </div>
  )
}

const keyOf = ({ text, symbol, odds }: Words) => `${symbol}|${odds}|${text}`

/** The last thing said falls away into the character while the next one drops in. */
function Speech({ words }: { words: Words }) {
  const [said, setSaid] = useState<{ now: Words; before: Words | null }>({
    now: words,
    before: null,
  })
  if (keyOf(said.now) !== keyOf(words)) setSaid({ now: words, before: said.now })
  const { now, before } = said
  return (
    <div className="relative z-1 flex min-h-26 w-full items-end">
      {before && <Bubble key={keyOf(before)} words={before} isLeaving />}
      <Bubble key={keyOf(now)} words={now} isLeaving={false} />
    </div>
  )
}

function Agent({ agent, desk }: { agent: AgentActivity; desk: DeskSnapshot }) {
  const usage = desk.usage.find((entry) => entry.provider === agent.provider)
  const mood = moodOf(agent, usage?.configured === true)
  const said = mood === 'keen' || mood === 'doubtful' ? agent.said : null
  const { name, color } = jobOf(agent)
  return (
    <li className="flex min-w-0 flex-col items-center">
      <Speech
        words={{
          text: speech(agent, mood, desk),
          symbol: said?.symbol ?? null,
          odds: said?.pUpFirst ?? null,
          isThinking: mood === 'thinking',
        }}
      />
      <Character agent={agent} mood={mood} />
      <p className="mt-0.5 text-center text-[13px] leading-tight">
        <b className="block">{MODEL[agent.provider]}</b>
        <span
          className="mt-1 inline-block rounded-full px-2.5 py-0.5 font-medium text-on-fill"
          style={{ background: color }}
        >
          {name}
        </span>
      </p>
    </li>
  )
}

/** One model's agents, hovering beside the trading screen. */
export function AgentTeam({ provider, desk }: { provider: ProviderId; desk: DeskSnapshot }) {
  const { error, busy, run } = useAction()
  const connected = desk.usage.some((usage) => usage.provider === provider && usage.configured)
  const { waiting } = desk.signIns[provider]
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {!connected && (
        <Button
          look="main"
          disabled={busy || waiting}
          onClick={() => void run(() => post('models/sign-in', { provider }))}
        >
          {waiting ? 'Waiting for approval' : `Sign in to ${MODEL[provider]}`}
        </Button>
      )}
      <Problem>{error ?? desk.signIns[provider].error}</Problem>
      <ul
        aria-label={`${MODEL[provider]} agents`}
        className="grid flex-1 grid-cols-3 content-around gap-3 xl:grid-cols-1"
      >
        {desk.agents
          .filter((agent) => agent.provider === provider)
          .map((agent) => (
            <Agent key={agent.seat} agent={agent} desk={desk} />
          ))}
      </ul>
    </div>
  )
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { AgentActivity, DeskSnapshot, ProviderId, ProviderUsage } from '../../shared/types.ts'
import { currentStep, isNews } from './activity.ts'
import { nameOf, when, STRATEGY, useNow } from './lib.tsx'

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
  openai: {
    Momentum: { name: 'Judges coins', color: 'var(--apricot)' },
    Skeptic: CATCH,
    Safety: { name: 'Checks risks', color: 'var(--apricot)' },
  },
  gemini: {
    Momentum: { name: 'Judges coins', color: 'var(--gemini-fill)' },
    Skeptic: CATCH,
    Safety: { name: 'Checks risks', color: 'var(--gemini-fill)' },
  },
  local: {
    Momentum: { name: 'Runs the screen', color: 'var(--mint)' },
    Skeptic: CATCH,
    Safety: { name: 'Second opinion', color: 'var(--sky)' },
  },
}
const jobOf = ({ provider, seat }: AgentActivity) => JOB[provider][seat] ?? CATCH
/** What an agent says while nobody needs it. */
const IDLE: Record<string, string> = {
  'claude Momentum': 'Waiting for a coin worth a look.',
  'grok Momentum': 'Watching what works, to sort the feed.',
  'grok Skeptic': 'Resting. I join when you choose more agents.',
  'grok Safety': 'Waiting for a coin to check.',
  'openai Momentum': 'Waiting for a coin to judge.',
  'openai Skeptic': 'Ready to look for a catch.',
  'openai Safety': 'Waiting for a coin to check.',
  'gemini Momentum': 'Waiting for a coin to judge.',
  'gemini Skeptic': 'Ready to look for a catch.',
  'gemini Safety': 'Waiting for a coin to check.',
  'local Momentum': 'Working on this computer.',
  'local Safety': 'Waiting for a coin to check.',
}
const FRESH_MS = 10 * 60_000

type Mood = 'asleep' | 'spent' | 'resting' | 'thinking' | 'keen' | 'doubtful' | 'worried' | 'loss'

function moodOf(agent: AgentActivity, usage: ProviderUsage | undefined): Mood {
  if (!usage?.configured) return 'asleep'
  if (usage.level === 'stop') return 'spent'
  if (agent.thinkingAbout.length) return 'thinking'
  if (agent.problem) return 'worried'
  if (!agent.said || Date.now() - agent.said.at > FRESH_MS) return 'resting'
  return agent.said.pUpFirst >= agent.said.needed ? 'keen' : 'doubtful'
}

const MOUTH: Record<Mood, string> = {
  asleep: 'M42 66 Q50 69 58 66',
  spent: 'M42 67 Q50 69 58 67',
  resting: 'M41 64 Q50 70 59 64',
  thinking: 'M43 64 Q50 71 58 62',
  keen: 'M37 62 Q50 77 63 62',
  doubtful: 'M42 66 L58 65',
  loss: 'M40 70 Q50 61 60 70',
  worried: 'M45 66 a5 4 0 1 0 10 0 a5 4 0 1 0 -10 0',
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

export function TraderBadge({
  trader,
  mine,
}: {
  trader: DeskSnapshot['settings']['trader']
  mine: boolean
}) {
  if (mine) return <b className="text-sm">You have control</b>
  if (trader === 'ai') return <b className="text-sm">AI decides</b>
  return (
    <div className="flex items-center gap-2 text-sm font-semibold">
      <svg viewBox="0 0 60 60" className="size-11 shrink-0" aria-hidden="true">
        <defs>
          <radialGradient id="bot-shell" cx=".36" cy=".26" r=".8">
            <stop stopColor="white" />
            <stop offset=".65" stopColor="var(--mint)" />
            <stop offset="1" stopColor="var(--sky)" />
          </radialGradient>
        </defs>
        <path d="M30 15V7" stroke="currentColor" strokeWidth="3" />
        <circle cx="30" cy="6" r="4" fill="var(--accent)" />
        <rect x="1" y="28" width="58" height="14" rx="6" fill="var(--sky)" />
        <rect x="6" y="12" width="48" height="44" rx="20" fill="url(#bot-shell)" />
        <rect x="12" y="22" width="36" height="25" rx="12" fill="var(--on-fill)" />
        <path d="M22 30v4m16-4v4" stroke="var(--mint)" strokeWidth="4" strokeLinecap="round" />
        <path d="M26 38q4 5 8 0" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" />
      </svg>
      The bot trades what the AI chose
    </div>
  )
}

export function Character({
  agent,
  mood,
  model,
}: {
  agent: AgentActivity
  mood: Mood
  model: string
}) {
  const { color } = jobOf(agent)
  const id = `${agent.provider}-${agent.seat}`
  const isAsleep = mood === 'asleep' || mood === 'spent'
  const glance = mood === 'thinking' ? -3 : 0
  return (
    <div
      className={`agent-face relative mt-3 size-30 shrink-0 ${mood === 'asleep' ? 'opacity-60 saturate-50' : ''}`}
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
        aria-label={`${model}, ${agent.seat}, ${mood}`}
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
  if (mood === 'asleep' && agent.provider === 'local')
    return desk.local.problem?.startsWith('Another program')
      ? 'Waiting until the graphics card is free.'
      : 'Choose a model for me in Settings.'
  if (mood === 'asleep' && agent.provider === 'gemini')
    return 'Enter a free-tier Gemini API key in Settings to wake me up.'
  if (mood === 'asleep')
    return desk.signIns[agent.provider].waiting
      ? 'Approve me in your browser and I will wake up.'
      : 'Zzz. Sign me in and I will wake up.'
  const own = desk.usage.find(({ provider }) => provider === agent.provider)
  if (mood === 'spent') {
    const until = own?.resetsAt
    if ((own?.usedPct ?? 0) < desk.settings.usageWarnPct)
      return `I had trouble answering.${until ? ` I try again ${when(until)}.` : ''}`
    return `I am tired and went to bed. Good night.${until ? ` Back ${when(until)}.` : ''}`
  }
  if (own?.level === 'warn' && mood !== 'thinking')
    return `I am getting tired: ${Math.floor(own.usedPct ?? 0)}% of my ${own.windowLabel} is used. Better switch me off soon.`
  if (mood === 'thinking') {
    return jobOf(agent).name === CATCH.name
      ? 'What could go wrong?'
      : agent.seat === 'Safety'
        ? 'Checking for risks.'
        : agent.provider === 'grok'
          ? 'Sorting the feed.'
          : 'Weighing the evidence.'
  }
  if (mood === 'worried') return `Something went wrong: ${agent.problem}`
  if (agent.said && mood !== 'resting') return agent.said.text
  if (desk.control === 'user') return 'You have the controls. I will wait.'
  if (!desk.running) return 'Ready when you are.'
  if (desk.settings.trader === 'bot')
    return agent.seat === 'Skeptic'
      ? 'I test what works on new prices.'
      : agent.seat === 'Safety'
        ? 'I check coins for risks.'
        : agent.provider === 'grok'
          ? 'I look for coins that fit the strategy.'
          : 'I help choose the strategy for the bot.'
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
      title={text}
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

const keyOf = ({ text, symbol, odds, isThinking }: Words) =>
  `${symbol}|${odds}|${text}|${isThinking}`

/** Long enough to read a few words, and for one bubble to be gone before the next one goes. */
const SHOWN_MS = 1_800

/** The last thing said is swallowed by the character while the next one drops in. */
function Speech({ words }: { words: Words }) {
  const [said, setSaid] = useState<{ now: Words; before: Words | null; at: number }>(() => ({
    ...{ now: words, before: null, at: 0 },
  }))
  const isNew = keyOf(said.now) !== keyOf(words)
  useEffect(() => {
    if (!isNew) return
    const next = () => setSaid({ now: words, before: said.now, at: Date.now() })
    const timer = setTimeout(next, Math.max(0, said.at + SHOWN_MS - Date.now()))
    return () => clearTimeout(timer)
  }, [isNew, words, said])
  const { now, before } = said
  return (
    <div className="agent-speech relative z-1 flex min-h-26 w-full items-end">
      {before && <Bubble key={keyOf(before)} words={before} isLeaving />}
      <Bubble key={keyOf(now)} words={now} isLeaving={false} />
    </div>
  )
}

function Agent({ agent, desk }: { agent: AgentActivity; desk: DeskSnapshot }) {
  const usage = desk.usage.find((entry) => entry.provider === agent.provider)
  const mood = moodOf(agent, usage)
  const now = useNow()
  const [latest] = desk.switches
  const change =
    latest?.from && isNews(latest, now) && mood === 'resting' && usage?.level === 'ok'
      ? `${STRATEGY[latest.from]} to ${STRATEGY[latest.to]}. ${latest.reason}`
      : null
  const said =
    mood === 'keen' ||
    mood === 'doubtful' ||
    (mood === 'thinking' && agent.said && now - agent.said.at <= FRESH_MS)
      ? agent.said
      : null
  const job = jobOf(agent)
  const color = job.color
  const name =
    desk.settings.trader === 'ai'
      ? job.name
      : agent.seat === 'Momentum'
        ? agent.provider === 'grok'
          ? 'Looks for coins'
          : 'Chooses the strategy'
        : agent.seat === 'Skeptic'
          ? 'Tests strategies'
          : job.name
  const lost =
    mood === 'resting' &&
    agent.seat === 'Momentum' &&
    currentStep(desk, now).step === 'Result' &&
    desk.trades[0] &&
    desk.trades[0].pnlUsd < 0
  return (
    <div
      className={`agent-seat mx-auto flex max-w-60 min-w-0 flex-col items-center transition duration-500 ${mood === 'spent' ? 'opacity-45 grayscale' : ''}`}
    >
      <Speech
        words={{
          text: change ?? (mood === 'thinking' && said ? said.text : speech(agent, mood, desk)),
          symbol: said?.symbol ?? null,
          odds: said?.pUpFirst ?? null,
          isThinking: mood === 'thinking',
        }}
      />
      <Character agent={agent} mood={lost ? 'loss' : mood} model={nameOf(agent.provider, desk)} />
      <p
        className="agent-label mt-0.5 text-center text-[13px] leading-tight"
        title={nameOf(agent.provider, desk)}
      >
        {/* A new key lets a new name fade in. */}
        <b key={nameOf(agent.provider, desk)} className="speech-in block">
          {nameOf(agent.provider, desk)}
        </b>
        <span
          className="mt-1 inline-block rounded-full px-2.5 py-0.5 font-medium text-on-fill"
          style={{ background: color }}
        >
          {name}
        </span>
      </p>
    </div>
  )
}

/** A fourth team can put four seats below the feed. */
const feedColumns = (count: number) => (count > 9 ? 12 : 6)

/** Left, right and under the feed, as evenly as it goes. */
export function placesAround(count: number): { column: string; row: string }[] {
  const perSide = Math.ceil(count / 3)
  const under = Math.max(0, count - 2 * perSide)
  return Array.from({ length: count }, (_, index) => {
    if (index < 2 * perSide)
      return { column: index % 2 ? '-2' : '1', row: String(Math.floor(index / 2) + 1) }
    const width = Math.floor(feedColumns(count) / under)
    const from = 2 + (index - 2 * perSide) * width
    return { column: `${from} / span ${width}`, row: String(perSide + 1) }
  })
}

interface Spot {
  left: number
  top: number
}
/** Where it stands inside the ring, so scrolling the page does not count as moving. */
const spotOf = ({ offsetLeft, offsetTop }: HTMLElement): Spot => ({
  left: offsetLeft,
  top: offsetTop,
})

/** Moves whatever changed its place smoothly from where it was. */
function useGlide() {
  const ring = useRef<HTMLDivElement>(null)
  const before = useRef<Map<string, Spot> | null>(null)
  useLayoutEffect(() => {
    const items = [...(ring.current?.querySelectorAll<HTMLElement>('[data-glide]') ?? [])]
    const now = new Map(items.map((item) => [item.dataset['glide'] ?? '', spotOf(item)]))
    const isStill = matchMedia('(prefers-reduced-motion: reduce)').matches
    // Nothing moves on the first drawing, or when the window changes size without a new agent.
    const isSameTeam = before.current?.size === now.size
    if (before.current && !isSameTeam && !isStill)
      for (const item of items) {
        const [from, to] = [before.current.get(item.dataset['glide'] ?? ''), spotOf(item)]
        if (from)
          item.animate(
            [
              { translate: `${from.left - to.left}px ${from.top - to.top}px` },
              { translate: '0 0' },
            ],
            { duration: 700, easing: 'cubic-bezier(0.3, 1, 0.4, 1)' },
          )
        else
          item.animate(
            [
              { opacity: 0, scale: '0.7' },
              { opacity: 1, scale: '1' },
            ],
            {
              duration: 450,
              easing: 'cubic-bezier(0.3, 1.3, 0.5, 1)',
            },
          )
      }
    before.current = now
  })
  return ring
}

export function visibleTeam(
  all: AgentActivity[],
  enabled: DeskSnapshot['settings']['providers'],
  seats: number,
) {
  const localSeats = all.filter(({ provider }) => provider === 'local').slice(0, seats)
  const agents = all.filter(
    (agent) =>
      enabled[agent.provider] && (agent.provider !== 'local' || localSeats.includes(agent)),
  )
  // One of each model in turn, so every side of the feed has a mix.
  const teams = [...Map.groupBy(agents, ({ provider }) => provider).values()]
  return Array.from({ length: Math.max(0, ...teams.map((team) => team.length)) }, (_, turn) =>
    teams.flatMap((team) => team[turn] ?? []),
  ).flat()
}

/** The trading screen, with the agents of every model that is switched on around it. */
export function AgentRing({ desk, children }: { desk: DeskSnapshot; children: ReactNode }) {
  const seats = desk.local.models.find(({ id }) => id === desk.settings.localModel)?.seats ?? 1
  const mixed = visibleTeam(desk.agents, desk.settings.providers, seats)
  const places = placesAround(mixed.length)
  const rows = Math.ceil(mixed.length / 3)
  const ring = useGlide()
  return (
    <div
      ref={ring}
      className="ring-grid"
      data-agents={mixed.length}
      data-side-rows={rows}
      style={
        {
          '--feed-columns': feedColumns(mixed.length),
          '--side-rows': Math.max(1, rows),
        } as CSSProperties
      }
    >
      <div className="ring-feed flex min-w-0">{children}</div>
      {mixed.map((agent, index) => (
        <div
          key={`${agent.provider} ${agent.seat}`}
          data-glide={`${agent.provider} ${agent.seat}`}
          className="ring-agent self-center"
          data-under={index >= 2 * rows}
          style={
            { '--column': places[index]!.column, '--row': places[index]!.row } as CSSProperties
          }
        >
          <Agent agent={agent} desk={desk} />
        </div>
      ))}
    </div>
  )
}

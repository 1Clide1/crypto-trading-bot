import type { AgentActivity, DeskSnapshot, ProviderId } from '../../shared/types.ts'
import { Button, MODEL, Problem, post, useAction } from './lib.tsx'

const JOB: Record<ProviderId, Record<string, string>> = {
  claude: {
    Momentum: 'Buys and sells',
    Skeptic: 'Looks for the catch',
    Safety: 'Checks who holds it',
  },
  grok: {
    Momentum: 'Runs the feed',
    Skeptic: 'Looks for the catch',
    Safety: 'Checks every coin for tricks',
  },
}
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

function Character({ agent, mood }: { agent: AgentActivity; mood: Mood }) {
  const color = agent.provider === 'claude' ? 'var(--violet)' : 'var(--sky)'
  const id = `${agent.provider}-${agent.seat}`
  const closed = mood === 'asleep'
  const glance = mood === 'thinking' ? -3 : 0
  return (
    <svg
      viewBox="-4 -2 108 108"
      role="img"
      aria-label={`${MODEL[agent.provider]}, ${agent.seat}, ${mood}`}
      className={`bubble mt-2.5 size-28 shrink-0 ${closed ? 'opacity-60 saturate-50' : ''}`}
      style={{ animationDelay: `${(id.length % 7) * -0.9}s` }}
    >
      <defs>
        <radialGradient id={id} cx="0.36" cy="0.28" r="0.8">
          <stop offset="0" stopColor="white" stopOpacity="0.95" />
          <stop offset="0.28" stopColor={color} stopOpacity="0.75" />
          <stop offset="1" stopColor={color} />
        </radialGradient>
      </defs>
      <circle cx="50" cy="52" r="39" fill={`url(#${id})`} />
      <circle
        cx="50"
        cy="52"
        r="38"
        fill="none"
        stroke="white"
        strokeOpacity="0.45"
        strokeWidth="1.5"
      />
      <ellipse
        cx="35"
        cy="27"
        rx="11"
        ry="5.5"
        fill="white"
        opacity="0.75"
        transform="rotate(-32 35 27)"
      />
      {closed ? (
        <path
          d="M31 47 Q37 51 43 47 M57 47 Q63 51 69 47"
          fill="none"
          stroke="#14181b"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
      ) : (
        <g className="eyes" fill="#14181b">
          <ellipse cx="37" cy={46 + glance} rx="4.6" ry="6.4" />
          <ellipse cx="63" cy={46 + glance} rx="4.6" ry="6.4" />
          <circle cx="38.6" cy={43.5 + glance} r="1.7" fill="white" />
          <circle cx="64.6" cy={43.5 + glance} r="1.7" fill="white" />
        </g>
      )}
      <path d={MOUTH[mood]} fill="none" stroke="#14181b" strokeWidth="3.5" strokeLinecap="round" />
      <Prop seat={agent.seat} />
    </svg>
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

function Agent({ agent, desk }: { agent: AgentActivity; desk: DeskSnapshot }) {
  const usage = desk.usage.find((entry) => entry.provider === agent.provider)
  const mood = moodOf(agent, usage?.configured === true)
  const claude = agent.provider === 'claude'
  const talking = mood === 'keen' || mood === 'doubtful'
  return (
    <li className="flex min-w-0 flex-col items-center">
      <div
        className={`speech glass relative w-full rounded-2xl px-3 py-2 text-[13px] leading-snug`}
      >
        {talking && agent.said && (
          <p className="flex items-baseline justify-between gap-2">
            <b className="truncate">{agent.said.symbol}</b>
            <b className={`text-lg leading-none ${mood === 'keen' ? 'text-up' : 'text-down'}`}>
              {Math.round(agent.said.pUpFirst * 100)}%
            </b>
          </p>
        )}
        <p className="line-clamp-4">
          {speech(agent, mood, desk)}
          {mood === 'thinking' && (
            <span className="dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          )}
        </p>
      </div>
      <Character agent={agent} mood={mood} />
      <p className="-mt-1 text-center text-[13px] leading-tight">
        <b className={claude ? 'text-claude' : 'text-grok'}>{MODEL[agent.provider]}</b>
        <span className="block text-soft">{JOB[agent.provider][agent.seat] ?? agent.seat}</span>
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

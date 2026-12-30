import { useState } from 'react'
import type { StrategyId, TargetRecord, Trade } from '../../shared/types.ts'
import { EXIT, STRATEGY, pct, share, signed } from './lib.tsx'

/** Checked for contrast and for colour-blind readers on both backgrounds. */
export const LINE: Record<StrategyId, { light: string; dark: string }> = {
  scalp: { light: '#1a9c7c', dark: '#2fb594' },
  pullback: { light: '#8a4df0', dark: '#9a6cf5' },
  runner: { light: '#d8309f', dark: '#e84fc4' },
  rebound: { light: '#2a7fc4', dark: '#3f95dc' },
}
export const IDS = ['scalp', 'pullback', 'runner', 'rebound'] as const
const colorOf = (id: StrategyId, theme: string) =>
  theme === 'dark' ? LINE[id].dark : LINE[id].light

const WIDTH = 900
const HEIGHT = 250
const EDGE = { left: 56, right: 24, top: 16, bottom: 34 }
const INNER = {
  width: WIDTH - EDGE.left - EDGE.right,
  height: HEIGHT - EDGE.top - EDGE.bottom,
}

/** Round steps that cover every value and always include zero. */
export function ticksFor(values: number[]): number[] {
  const [low, high] = [Math.min(0, ...values), Math.max(0, ...values)]
  const rough = (high - low || 1) / 4
  const size = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map((times) => times * size).find((option) => option >= rough)!
  const first = Math.floor(low / step)
  const count = Math.ceil(high / step) - first
  return Array.from({ length: count + 1 }, (_, index) => (first + index) * step)
}

interface Scale {
  ticks: number[]
  y: (value: number) => number
}
function scaleFor(values: number[]): Scale {
  const ticks = ticksFor(values)
  const [low, high] = [ticks[0]!, ticks.at(-1)!]
  return {
    ticks,
    y: (value) => EDGE.top + ((high - value) / (high - low || 1)) * INNER.height,
  }
}

function Grid({ scale, unit }: { scale: Scale; unit: (value: number) => string }) {
  return (
    <g>
      {scale.ticks.map((tick) => (
        <g key={tick}>
          <line
            x1={EDGE.left}
            x2={WIDTH - EDGE.right}
            y1={scale.y(tick)}
            y2={scale.y(tick)}
            className={tick === 0 ? 'stroke-soft' : 'stroke-line'}
          />
          <text
            x={EDGE.left - 8}
            y={scale.y(tick) + 4}
            textAnchor="end"
            className="fill-soft text-[12px]"
          >
            {unit(tick)}
          </text>
        </g>
      ))}
    </g>
  )
}

/** What the mouse or the keyboard is on, in words. Keeps its place so nothing jumps. */
const Readout = ({ children }: { children: string }) => (
  <p className="mt-1 min-h-5 text-[13px] text-soft" aria-live="polite">
    {children}
  </p>
)

/** One bar per finished trade, oldest first: gains up, losses down. */
export function ResultBars({ trades }: { trades: Trade[] }) {
  const [active, setActive] = useState<string | null>(null)
  const ordered = trades.toSorted((left, right) => left.closedAt - right.closedAt)
  const scale = scaleFor(ordered.map((trade) => trade.pnlPct))
  const slot = INNER.width / Math.max(ordered.length, 12)
  const width = Math.min(24, slot - 2)
  const shown = ordered.find((trade) => trade.id === active)
  return (
    <figure>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="w-full" role="img" aria-label="Trades">
        <Grid scale={scale} unit={(tick) => `${tick}%`} />
        {ordered.map((trade, index) => {
          const x = EDGE.left + index * slot + (slot - width) / 2
          const top = Math.min(scale.y(trade.pnlPct), scale.y(0))
          const height = Math.max(2, Math.abs(scale.y(trade.pnlPct) - scale.y(0)))
          return (
            <g
              key={trade.id}
              tabIndex={0}
              onPointerEnter={() => setActive(trade.id)}
              onFocus={() => setActive(trade.id)}
            >
              <rect x={x - 1} y={EDGE.top} width={slot} height={INNER.height} fill="transparent" />
              <rect
                x={x}
                y={top}
                width={width}
                height={height}
                rx={Math.min(4, height / 2)}
                className={trade.pnlUsd > 0 ? 'fill-mint' : 'fill-pink'}
                opacity={active && active !== trade.id ? 0.45 : 1}
              />
            </g>
          )
        })}
      </svg>
      <Readout>
        {shown
          ? `${shown.symbol}, ${STRATEGY[shown.strategy]}: ${pct(shown.pnlPct)}, ${signed(shown.pnlUsd)}. ${EXIT[shown.exitReason]}.`
          : 'Oldest on the left. Point at a bar to see the trade.'}
      </Readout>
    </figure>
  )
}

const multiple = (gainPct: number) => `${(1 + gainPct / 100).toFixed(2)}×`

/** The average result if everything had been sold at one target, for each strategy. */
export function TargetLines({ targets, theme }: { targets: TargetRecord[]; theme: string }) {
  const [active, setActive] = useState<number | null>(null)
  const lines = targets.filter((record) => record.coins > 0)
  const steps = lines[0]?.results.map(({ atPct }) => atPct) ?? []
  const scale = scaleFor(lines.flatMap((record) => record.results.map(({ avgPct }) => avgPct)))
  const slot = INNER.width / Math.max(1, steps.length - 1)
  const xOf = (index: number) => EDGE.left + index * slot
  const resultAt = (record: TargetRecord, index: number) => record.results[index]!
  return (
    <figure>
      <figcaption className="mb-1 flex flex-wrap gap-x-5 text-[13px]">
        {lines.map(({ strategy, coins }) => (
          <span key={strategy} className="flex items-center gap-2">
            <i
              className="h-0.5 w-5 rounded-full"
              style={{ background: colorOf(strategy, theme) }}
            />
            {STRATEGY[strategy]} <span className="text-soft">{coins} coins</span>
          </span>
        ))}
      </figcaption>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="w-full" role="img" aria-label="Targets">
        <Grid scale={scale} unit={(tick) => `${tick}%`} />
        {steps.map((atPct, index) => (
          <text
            key={atPct}
            x={xOf(index)}
            y={HEIGHT - 12}
            textAnchor="middle"
            className="fill-soft text-[12px]"
          >
            {multiple(atPct)}
          </text>
        ))}
        {active !== null && (
          <line
            x1={xOf(active)}
            x2={xOf(active)}
            y1={EDGE.top}
            y2={EDGE.top + INNER.height}
            className="stroke-soft"
          />
        )}
        {lines.map((record) => (
          <g key={record.strategy}>
            <polyline
              fill="none"
              stroke={colorOf(record.strategy, theme)}
              strokeWidth="2"
              strokeLinejoin="round"
              strokeLinecap="round"
              points={record.results
                .map(({ avgPct }, index) => `${xOf(index)},${scale.y(avgPct)}`)
                .join(' ')}
            />
            {record.results.map(({ atPct, avgPct }, index) => (
              <circle
                key={atPct}
                cx={xOf(index)}
                cy={scale.y(avgPct)}
                r={active === index ? 6 : 4}
                fill={colorOf(record.strategy, theme)}
                className="stroke-panel"
                strokeWidth="2"
              />
            ))}
          </g>
        ))}
        {steps.map((atPct, index) => (
          <rect
            key={atPct}
            x={xOf(index) - slot / 2}
            y={0}
            width={slot}
            height={HEIGHT}
            fill="transparent"
            tabIndex={0}
            onPointerEnter={() => setActive(index)}
            onFocus={() => setActive(index)}
          />
        ))}
      </svg>
      <Readout>
        {active === null
          ? 'Point at a multiple to compare the strategies.'
          : `Selling at ${multiple(steps[active]!)}: ${IDS.flatMap((id) => {
              const record = lines.find(({ strategy }) => strategy === id)
              if (!record) return []
              const { avgPct, reachedPct } = resultAt(record, active)
              return [`${STRATEGY[id]} ${pct(avgPct)}, reached by ${share(reachedPct)}`]
            }).join('. ')}.`}
      </Readout>
    </figure>
  )
}

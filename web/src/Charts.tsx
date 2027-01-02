import { modelTitle } from '../../shared/modelNames.ts'
import { ModelLabel } from './ModelIcon.tsx'
import { useState } from 'react'
import { LOOK_REASONS, resultsOf } from '../../shared/looks.ts'
import type { LookResult } from '../../shared/looks.ts'
import type { StrategyId, TargetRecord, Trade } from '../../shared/types.ts'
import { EXIT, STRATEGY, pct, share, signed } from './lib.tsx'

/** Checked for contrast and for colour-blind readers on both backgrounds. */
export const LINE: Record<StrategyId, { light: string; dark: string }> = {
  scalp: { light: '#1a9c7c', dark: '#2fb594' },
  pullback: { light: '#8a4df0', dark: '#9a6cf5' },
  runner: { light: '#d8309f', dark: '#e84fc4' },
  rebound: { light: '#2a7fc4', dark: '#3f95dc' },
  reclaim: { light: '#76549c', dark: '#d2b2ff' },
  average: { light: '#76549c', dark: '#d2b2ff' },
  breakout: { light: '#76549c', dark: '#d2b2ff' },
  crash: { light: '#76549c', dark: '#d2b2ff' },
  swing: { light: '#76549c', dark: '#d2b2ff' },
  trend: { light: '#76549c', dark: '#d2b2ff' },
  range: { light: '#76549c', dark: '#d2b2ff' },
  snapback: { light: '#76549c', dark: '#d2b2ff' },
  fifty: { light: '#76549c', dark: '#d2b2ff' },
  hold: { light: '#76549c', dark: '#d2b2ff' },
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

interface Column {
  key: string
  name: string
  value: number
  /** What is said about it when someone points at it. */
  text: string
}
/** Gains up, losses down, oldest on the left. */
export function ColumnChart({
  label,
  hint,
  columns,
}: {
  label: string
  hint: string
  columns: Column[]
}) {
  const [active, setActive] = useState<string | null>(null)
  const scale = scaleFor(columns.map(({ value }) => value))
  const slot = INNER.width / Math.max(columns.length, 12)
  const width = Math.min(24, slot - 2)
  const [first, last] = [columns[0], columns.at(-1)]
  return (
    <figure>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="w-full" role="img" aria-label={label}>
        <Grid scale={scale} unit={(tick) => `${tick}%`} />
        {columns.map(({ key, value, text }, index) => {
          const x = EDGE.left + index * slot + (slot - width) / 2
          const top = Math.min(scale.y(value), scale.y(0))
          const height = Math.max(2, Math.abs(scale.y(value) - scale.y(0)))
          return (
            <g
              key={key}
              tabIndex={0}
              aria-label={text}
              onPointerEnter={() => setActive(key)}
              onFocus={() => setActive(key)}
            >
              <rect x={x - 1} y={EDGE.top} width={slot} height={INNER.height} fill="transparent" />
              <rect
                x={x}
                y={top}
                width={width}
                height={height}
                rx={Math.min(4, height / 2)}
                className={value > 0 ? 'fill-mint' : 'fill-pink'}
                opacity={active && active !== key ? 0.45 : 1}
              />
            </g>
          )
        })}
        {first && (
          <text x={EDGE.left} y={HEIGHT - 12} className="fill-soft text-[12px]">
            {first.name}
          </text>
        )}
        {last && columns.length > 3 && (
          <text
            x={EDGE.left + columns.length * slot}
            y={HEIGHT - 12}
            textAnchor="end"
            className="fill-soft text-[12px]"
          >
            {last.name}
          </text>
        )}
      </svg>
      <Readout>{columns.find(({ key }) => key === active)?.text ?? hint}</Readout>
    </figure>
  )
}

/** One bar per finished trade. */
export const ResultBars = ({ trades }: { trades: Trade[] }) => (
  <ColumnChart
    label="Trades"
    hint="Oldest on the left. Point at a bar to see the trade."
    columns={trades
      .toSorted((left, right) => left.closedAt - right.closedAt)
      .map((trade) => ({
        ...{ key: trade.id, name: '', value: trade.pnlPct },
        text: `${trade.symbol}, ${STRATEGY[trade.strategy]}: ${pct(trade.pnlPct)}, ${signed(trade.pnlUsd)}. ${EXIT[trade.exitReason]}.`,
      }))}
  />
)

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

const PARTS = [
  { key: 'up', name: 'Rose 10% first', fill: 'bg-mint' },
  { key: 'neither', name: 'Did neither', fill: 'bg-line' },
  { key: 'down', name: 'Fell 10% first', fill: 'bg-pink' },
] as const

/** What became of coins, one row per reason. Longer green than the first row: too strict a rule. */
export function LookBars({ results }: { results: LookResult[] }) {
  const known = results.filter((result) => resultsOf(result) > 0)
  if (!known.length) return null
  return (
    <figure className="my-3">
      <figcaption className="mb-2 flex flex-wrap gap-x-5 text-[13px]">
        {PARTS.map(({ key, name, fill }) => (
          <span key={key} className="flex items-center gap-2">
            <i className={`size-3 rounded-sm ${fill}`} />
            {name}
          </span>
        ))}
      </figcaption>
      {known.map((result) => {
        const total = resultsOf(result)
        const parts = PARTS.map((part) => ({ ...part, pct: (result[part.key] / total) * 100 }))
        const words = parts.map(({ name, pct: size }) => `${name}: ${share(size)}`).join(', ')
        return (
          <div
            key={result.reason}
            className="grid grid-cols-[minmax(8rem,16rem)_1fr_4rem] items-center gap-3 py-1"
            title={`${words}, of ${total}`}
          >
            <span className="truncate text-[13px]">{LOOK_REASONS[result.reason].label}</span>
            <span
              className="flex h-4 gap-0.5 overflow-hidden rounded-sm"
              role="img"
              aria-label={words}
            >
              {parts.map(({ key, fill, pct: size }) =>
                size > 0 ? <i key={key} className={fill} style={{ width: `${size}%` }} /> : null,
              )}
            </span>
            <span className="text-right text-[13px] text-soft">{total}</span>
          </div>
        )
      })}
    </figure>
  )
}

/** One measure for each model. Shorter is better, also for the mistakes. */
export function ModelBars({
  title,
  rows,
  mark,
}: {
  title: string
  rows: { model: string; isLocal: boolean; value: number | null; text: string }[]
  /** A value to compare with, such as pure guessing. */
  mark?: { value: number; name: string }
}) {
  const most = Math.max(mark?.value ?? 0, ...rows.map(({ value }) => value ?? 0)) * 1.1 || 1
  return (
    <figure className="min-w-64 flex-1">
      <figcaption className="mb-1 text-[13px] text-soft">
        {title}
        {mark && `. The line is ${mark.name}.`}
      </figcaption>
      {[false, true].map((isLocal) => {
        const own = rows.filter((row) => row.isLocal === isLocal)
        return own.length ? (
          <div key={String(isLocal)} className="mt-2">
            <p className="text-[13px] font-semibold">{isLocal ? 'On this computer' : 'Cloud'}</p>
            {own.map(({ model, value, text }) => (
              <div
                key={model}
                className="grid grid-cols-[11rem_1fr_6.5rem] items-center gap-3 py-1"
                title={`${modelTitle(model)}: ${text}`}
              >
                <span className="text-[13px] leading-tight">
                  <ModelLabel model={model} />
                </span>
                <span className="relative h-4">
                  {value !== null && (
                    <i
                      className={`absolute inset-y-0 left-0 rounded-r-sm ${isLocal ? 'bg-mint' : 'bg-violet'}`}
                      style={{ width: `${(value / most) * 100}%` }}
                    />
                  )}
                  {mark && (
                    <i
                      className="absolute inset-y-0 w-0.5 bg-ink"
                      style={{ left: `${(mark.value / most) * 100}%` }}
                    />
                  )}
                </span>
                <span className="text-[13px]">{text}</span>
              </div>
            ))}
          </div>
        ) : null
      })}
    </figure>
  )
}

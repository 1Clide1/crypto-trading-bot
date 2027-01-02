import { CandlestickSeries, createChart } from 'lightweight-charts'
import type { IChartApi, ISeriesApi, UTCTimestamp } from 'lightweight-charts'
import { useEffect, useRef } from 'react'
import type { Bar } from '../../shared/types.ts'
import { price, wholeUsd } from './lib.tsx'

/** Rebuild from the quoted times so a delayed price never creates a candle for now. */
export default function Candles({
  bars,
  ticks,
  supply,
  candleMs,
  theme,
}: {
  bars: Bar[]
  ticks: { at: number; priceUsd: number }[]
  supply: number | null
  candleMs: number
  theme: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const drawn = useRef<{ chart: IChartApi; series: ISeriesApi<'Candlestick'> } | null>(null)

  useEffect(() => {
    if (!box.current) return
    const css = getComputedStyle(document.documentElement)
    const color = (name: string) => css.getPropertyValue(name).trim()
    const chart = createChart(box.current, {
      autoSize: true,
      layout: {
        background: { color: 'transparent' },
        textColor: color('--c-soft'),
        fontFamily: 'Archivo Variable',
      },
      grid: { vertLines: { visible: false }, horzLines: { color: color('--c-line') } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true },
    })
    const series = chart.addSeries(CandlestickSeries, {
      upColor: color('--mint'),
      wickUpColor: color('--mint'),
      downColor: color('--pink'),
      wickDownColor: color('--pink'),
      borderVisible: false,
      priceFormat: {
        type: 'custom',
        minMove: supply === null ? 1e-12 : 1,
        formatter: supply === null ? price : (value: number) => wholeUsd.format(value),
      },
    })
    drawn.current = { chart, series }

    return () => {
      drawn.current = null
      chart.remove()
    }
  }, [theme, supply])
  useEffect(() => {
    const { series, chart } = drawn.current ?? {}
    if (!series || !chart) return
    const firstHistory = bars.length > 1 && series.data().length < 2
    const zone = new Date().getTimezoneOffset() * 60
    const factor = supply ?? 1
    const history = bars.slice()
    for (const tick of ticks) {
      const time = Math.floor(tick.at / candleMs) * candleMs
      const last = history.at(-1)
      if (last && time < last.time) continue
      const close = tick.priceUsd
      if (last?.time === time)
        history[history.length - 1] = {
          ...last,
          high: Math.max(last.high, close),
          low: Math.min(last.low, close),
          close,
        }
      else history.push({ time, open: close, high: close, low: close, close })
    }
    series.setData(
      history.map(({ time, open, high, low, close }) => ({
        time: (time / 1000 - zone) as UTCTimestamp,
        open: open * factor,
        high: high * factor,
        low: low * factor,
        close: close * factor,
      })),
    )
    if (firstHistory) chart.timeScale().fitContent()
  }, [bars, ticks, supply, candleMs, theme])
  const label = `${supply === null ? 'Price' : 'Market cap'} candlestick chart with ${bars.length} candles`
  return <div ref={box} role="img" aria-label={label} className="h-[42vh] min-h-72 w-full" />
}

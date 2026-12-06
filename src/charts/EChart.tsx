/**
 * React wrapper for an ECharts instance.
 * - Lazily initialises when scrolled near the viewport (IntersectionObserver).
 * - Resizes with its container (ResizeObserver).
 * - Forces `useUTC: true` (SPEC §3 time model) and disables animation for reduced motion.
 * - `onInit` exposes the instance (e.g. for brush events).
 */
import { useEffect, useRef, useState } from 'react'
import { echarts, type ECharts, type EChartsOption } from './echarts'
import { prefersReducedMotion } from './theme'

export interface EChartProps {
  option: EChartsOption
  /** CSS height (default 320px). Width follows the container. */
  height?: number | string
  /** Accessible label describing the chart (the table view carries the numbers). */
  ariaLabel: string
  className?: string
  /** Called once the instance exists (and again if it is recreated). */
  onInit?: (chart: ECharts) => void
  /** Replace instead of merge on option change (default true — options are built whole). */
  notMerge?: boolean
  /** Render immediately instead of waiting until near the viewport. */
  eager?: boolean
}

export function EChart({ option, height = 320, ariaLabel, className, onInit, notMerge = true, eager = false }: EChartProps) {
  const ref = useRef<HTMLDivElement>(null)
  const chartRef = useRef<ECharts | null>(null)
  // Latest onInit without re-creating the instance when the callback identity changes.
  const onInitRef = useRef(onInit)
  useEffect(() => {
    onInitRef.current = onInit
  }, [onInit])
  const [visible, setVisible] = useState(eager || typeof IntersectionObserver === 'undefined')

  useEffect(() => {
    if (visible || !ref.current) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true)
          io.disconnect()
        }
      },
      { rootMargin: '300px' },
    )
    io.observe(ref.current)
    return () => io.disconnect()
  }, [visible])

  useEffect(() => {
    if (!visible || !ref.current) return
    const chart = echarts.init(ref.current, undefined, { renderer: 'canvas' })
    chartRef.current = chart
    onInitRef.current?.(chart)
    const ro = new ResizeObserver(() => chart.resize())
    ro.observe(ref.current)
    return () => {
      ro.disconnect()
      chart.dispose()
      chartRef.current = null
    }
  }, [visible])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    const reduced = prefersReducedMotion()
    chart.setOption({ animation: !reduced, ...option, useUTC: true } as EChartsOption, { notMerge })
  }, [option, visible, notMerge])

  return (
    <div
      ref={ref}
      className={className ? `echart ${className}` : 'echart'}
      style={{ height, width: '100%' }}
      role="img"
      aria-label={ariaLabel}
    />
  )
}

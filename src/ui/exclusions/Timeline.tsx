/**
 * Per-site timeline (A9, SPEC §7.4): whole-record daily totals with excluded days shaded and suggestions marked.
 * Drag across the chart (lineX brush) to select days; "Select range" mode is the touch/click fallback (first day,
 * then last day). The date fields of the form always work too, so nothing here needs a pointer.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { EChart } from '../../charts/EChart'
import type { ECharts } from '../../charts/echarts'
import { CHART_THEMES, useResolvedTheme } from '../../charts/theme'
import { buildTimelineOption, densifyDays, type TimelineSuggestionMark } from '../../charts/timelineOption'
import { formatTotal } from '../../lib/format'
import { formatDateHuman } from '../../lib/time'
import { DAY_MS, type Ms, type TimelineDay } from '../../lib/types'
import { formatDayRange, plural } from '../../state/logic'
import { Button, Select, Spinner } from '../primitives'
import { dayRangeFromPicks, hourRangeFromPicks, zoomWindow, type Range } from './logic'

export interface ZoomRequest {
  range: Range
  /** Increments for every request (the same range can be requested twice). */
  n: number
}

interface Props {
  sites: string[]
  site: string
  onSiteChange: (site: string) => void
  days: readonly TimelineDay[]
  excluded: readonly Range[]
  suggestions: readonly TimelineSuggestionMark[]
  selection: Range | null
  focusId: string | null
  zoomRequest: ZoomRequest | null
  /** Brushed ranges snap to whole hours instead of whole days (the form has "Include hours" on). */
  hourPrecision: boolean
  onPick: (range: Range) => void
  updating: boolean
  /** Extra toolbar buttons (e.g. "Add exclusion"). */
  actions?: ReactNode
}

type Mode = 'brush' | 'tap'

const COMPACT_QUERY = '(max-width: 600px)'

function subscribeCompact(onChange: () => void): () => void {
  const mq = window.matchMedia?.(COMPACT_QUERY)
  mq?.addEventListener('change', onChange)
  return () => mq?.removeEventListener('change', onChange)
}

function isCompact(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.(COMPACT_QUERY).matches
}

interface ZoomEvent {
  start?: number
  end?: number
  startValue?: number
  endValue?: number
  batch?: ZoomEvent[]
}

export function Timeline(props: Props) {
  const { site, days, excluded, suggestions, selection, focusId, zoomRequest, hourPrecision, onPick } = props
  const themeMode = useResolvedTheme()
  const theme = CHART_THEMES[themeMode]
  const compact = useSyncExternalStore(subscribeCompact, isCompact, () => false)
  const [mode, setMode] = useState<Mode>('brush')
  const [pending, setPending] = useState<Ms | null>(null)
  const [zoomed, setZoomed] = useState(false)
  const [showTable, setShowTable] = useState(false)
  const chartRef = useRef<ECharts | null>(null)
  const statusId = useId()
  const tableId = useId()

  const bounds = useMemo<Range>(() => {
    if (days.length === 0) return { start: 0, end: DAY_MS }
    return { start: days[0].date, end: days[days.length - 1].date + DAY_MS }
  }, [days])

  const option = useMemo(
    () => buildTimelineOption({ days, excluded, suggestions, selection, pendingPick: pending, focusId, theme, compact }),
    [days, excluded, suggestions, selection, pending, focusId, theme, compact],
  )

  /* ---- Event handlers read the latest props through a ref (the instance is created once). ---- */
  const latest = useRef({ mode, pending, hourPrecision, onPick, bounds })
  useEffect(() => {
    latest.current = { mode, pending, hourPrecision, onPick, bounds }
  })

  const clamp = useCallback((r: Range): Range => {
    const b = latest.current.bounds
    const start = Math.max(b.start, r.start)
    const end = Math.min(b.end, r.end)
    return end > start ? { start, end } : r
  }, [])

  const onInit = useCallback(
    (chart: ECharts) => {
      chartRef.current = chart
      chart.on('brushEnd', (e: unknown) => {
        const area = (e as { areas?: { coordRange?: unknown }[] }).areas?.[0]
        const cr = area?.coordRange
        if (!Array.isArray(cr) || cr.length < 2) return
        const a = Number(cr[0])
        const b = Number(cr[1])
        chart.dispatchAction({ type: 'brush', areas: [] })
        if (!Number.isFinite(a) || !Number.isFinite(b)) return
        const r = latest.current.hourPrecision ? hourRangeFromPicks(a, b) : dayRangeFromPicks(a, b)
        latest.current.onPick(clamp(r))
      })
      chart.getZr().on('click', (e: { offsetX: number; offsetY: number }) => {
        if (latest.current.mode !== 'tap') return
        const pt = [e.offsetX, e.offsetY]
        if (!chart.containPixel({ gridIndex: 0 }, pt)) return
        const v = chart.convertFromPixel({ gridIndex: 0 }, pt) as number[] | number
        const x = Array.isArray(v) ? v[0] : v
        if (!Number.isFinite(x)) return
        const first = latest.current.pending
        if (first === null) {
          setPending(x)
        } else {
          setPending(null)
          setMode('brush')
          latest.current.onPick(clamp(dayRangeFromPicks(first, x)))
        }
      })
      chart.on('datazoom', (e: unknown) => {
        const z = (e as ZoomEvent).batch?.[0] ?? (e as ZoomEvent)
        const b = latest.current.bounds
        if (typeof z.start === 'number' && typeof z.end === 'number') setZoomed(z.start > 0.01 || z.end < 99.99)
        else if (typeof z.startValue === 'number' && typeof z.endValue === 'number') setZoomed(z.startValue > b.start || z.endValue < b.end)
      })
    },
    [clamp],
  )

  /* ---- Brush on (drag selects) or off ("Select range" mode: clicks pick days, drag pans). ---- */
  useEffect(() => {
    const chart = chartRef.current
    if (!chart || chart.isDisposed()) return
    chart.dispatchAction({
      type: 'takeGlobalCursor',
      key: 'brush',
      brushOption: mode === 'brush' ? { brushType: 'lineX', brushMode: 'single' } : { brushType: false },
    })
  }, [option, mode])

  /* ---- Zoom: requested windows ("Show on timeline"), reset when the site changes. ---- */
  const lastSite = useRef(site)
  const lastZoomN = useRef(zoomRequest?.n ?? 0)
  useEffect(() => {
    const chart = chartRef.current
    if (!chart || chart.isDisposed()) return
    const siteChanged = lastSite.current !== site
    lastSite.current = site
    if (zoomRequest && zoomRequest.n !== lastZoomN.current) {
      lastZoomN.current = zoomRequest.n
      const w = zoomWindow(zoomRequest.range, bounds)
      chart.dispatchAction({ type: 'dataZoom', startValue: w.start, endValue: w.end })
    } else if (siteChanged) {
      chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 })
    }
  }, [option, zoomRequest, site, bounds])

  // Leaving the site or the data cancels a half-finished pick (adjusting state during render).
  const [pickKey, setPickKey] = useState(site)
  if (pickKey !== site) {
    setPickKey(site)
    if (pending !== null) setPending(null)
  }

  const resetZoom = () => {
    chartRef.current?.dispatchAction({ type: 'dataZoom', start: 0, end: 100 })
    setZoomed(false)
  }

  const toggleTap = () => {
    setPending(null)
    setMode((m) => (m === 'tap' ? 'brush' : 'tap'))
  }

  const status =
    mode === 'tap'
      ? pending === null
        ? 'Select range: click or tap the first day on the chart.'
        : `First day ${formatDateHuman(pending)}. Now click or tap the last day.`
      : null

  const recordText = days.length ? formatDayRange(days[0].date, days[days.length - 1].date) : ''
  const ariaLabel =
    `Daily users at ${site}, ${recordText}. ` +
    `${plural(excluded.length, 'exclusion')} shaded` +
    (suggestions.length ? `, ${plural(suggestions.length, 'suggested exclusion')} marked` : '') +
    '. The Table button shows the same numbers.'

  return (
    <div className="exc-timeline">
      <div className="exc-toolbar">
        {props.sites.length > 1 ? (
          <Select label="Site" value={site} options={props.sites.map((s) => ({ value: s, label: s }))} onChange={props.onSiteChange} />
        ) : (
          <div className="exc-site-single">
            <span className="field-label">Site</span>
            <span className="exc-site-name">{site}</span>
          </div>
        )}
        <div className="exc-toolbar-actions">
          {props.updating && (
            <span className="exc-updating">
              <Spinner label="Updating" />
              Updating…
            </span>
          )}
          <Button size="sm" icon="calendar" aria-pressed={mode === 'tap'} aria-describedby={status ? statusId : undefined} onClick={toggleTap}>
            {mode === 'tap' ? 'Cancel selecting' : 'Select range'}
          </Button>
          {props.actions}
        </div>
      </div>

      <p className="exc-hint" id={statusId} aria-live="polite">
        {status ?? 'Drag across the chart to select days to exclude (on a touch screen, use Select range). Zoom with the slider below the chart, or Ctrl + scroll.'}
      </p>

      <div className={`exc-chart${mode === 'tap' ? ' is-picking' : ''}`}>
        <EChart option={option} height={300} ariaLabel={ariaLabel} onInit={onInit} notMerge={false} eager />
      </div>

      <div className="exc-chart-footer">
        <ul className="exc-legend" aria-label="Legend">
          <li>
            <span className="exc-key-line" style={{ borderTopColor: theme.series[0] }} aria-hidden="true" />
            Users per day
          </li>
          <li>
            <span className="exc-key-dot" style={{ borderColor: theme.series[0] }} aria-hidden="true" />
            Partial day
          </li>
          <li>
            <span className="exc-key-box" style={{ background: theme.excludedFill }} aria-hidden="true" />
            Excluded
          </li>
          {suggestions.length > 0 && (
            <li>
              <svg className="exc-key-tri" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
                <path d="M6 1 11 11H1Z" fill={theme.series[1]} />
              </svg>
              Suggested exclusion
            </li>
          )}
          {selection && (
            <li>
              <span className="exc-key-box exc-key-selected" style={{ borderColor: theme.series[0] }} aria-hidden="true" />
              Selected range
            </li>
          )}
        </ul>
        <div className="exc-chart-buttons">
          {zoomed && (
            <Button size="sm" variant="ghost" onClick={resetZoom}>
              Show whole record
            </Button>
          )}
          <Button size="sm" variant="ghost" icon="table" aria-expanded={showTable} aria-controls={tableId} onClick={() => setShowTable((v) => !v)}>
            {showTable ? 'Hide table' : 'Table'}
          </Button>
        </div>
      </div>

      {showTable && <TimelineTable id={tableId} site={site} days={days} />}
    </div>
  )
}

function TimelineTable({ id, site, days }: { id: string; site: string; days: readonly TimelineDay[] }) {
  const rows = useMemo(() => densifyDays(days).filter((p) => p.day !== null), [days])
  return (
    <div className="table-wrap exc-table" id={id} tabIndex={0} role="region" aria-label={`Daily users at ${site}`}>
      <table className="data-table">
        <caption className="visually-hidden">Daily users at {site}, whole record</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col" className="num">
              Users
            </th>
            <th scope="col" className="num">
              Hours recorded
            </th>
            <th scope="col" className="num">
              Removed by exclusions
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const d = p.day as TimelineDay
            const removed = d.excludedHours > 0 || d.excludedValue > 0
            return (
              <tr key={p.date} className={removed ? 'is-excluded' : undefined}>
                <th scope="row">{formatDateHuman(p.date)}</th>
                <td className="num">{d.hoursCovered > 0 ? formatTotal(d.value) : '–'}</td>
                <td className="num">{d.hoursCovered} of 24</td>
                <td className="num">{removed ? `${formatTotal(d.excludedValue)} (${d.excludedHours} h)` : ''}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

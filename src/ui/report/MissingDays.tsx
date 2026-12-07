/**
 * "Missing days" (SPEC §7.6): for one site and season, a month-by-day calendar of what each day holds and a table of
 * the days without full data. Closed until asked for; the All-sites coverage table opens it on a site and season.
 * Everything comes from src/lib/missing.ts, which adds up to the coverage % shown in the report.
 */
import { useEffect, useId, useMemo, useRef } from 'react'
import { prefersReducedMotion } from '../../charts/theme'
import { formatPct } from '../../lib/format'
import {
  dayRangeText,
  missingSummary,
  rangeWhat,
  rangeWhere,
  siteSeasonDays,
  siteSeasons,
  type DayStatus,
  type SeasonDay,
  type SiteSeasonDays,
} from '../../lib/missing'
import { formatDateHuman, MONTH_SHORT, parts } from '../../lib/time'
import type { AnalysisResult } from '../../lib/types'
import { Button, Select } from '../primitives'

export interface MissingSelection {
  site?: string
  seasonKey?: number
}

const LEGEND: { status: DayStatus; label: string }[] = [
  { status: 'complete', label: 'All 24 hours' },
  { status: 'partial', label: 'Partial day' },
  { status: 'none', label: 'No data' },
  { status: 'excluded', label: 'Excluded by you' },
  { status: 'later', label: 'After your latest data' },
]

function dayTitle(d: SeasonDay): string {
  const date = formatDateHuman(d.date)
  switch (d.status) {
    case 'complete':
      return `${date}: all 24 hours recorded`
    case 'partial':
      return `${date}: ${d.hoursCovered} of 24 hours recorded${d.excludedHours > 0 ? `, ${d.excludedHours} excluded by you` : ''}`
    case 'excluded':
      return `${date}: excluded by you`
    case 'later':
      return `${date}: after the latest date in your data`
    default:
      return `${date}: no data`
  }
}

/** Month rows in season order, each with 31 slots (null where the month has no such day or it is outside the window). */
function monthRows(days: SeasonDay[]): { key: string; label: string; slots: (SeasonDay | null)[] }[] {
  const rows: { key: string; label: string; slots: (SeasonDay | null)[] }[] = []
  for (const d of days) {
    const p = parts(d.date)
    const key = `${p.year}-${p.month}`
    let row = rows[rows.length - 1]
    if (!row || row.key !== key) {
      // The year is shown on the first row and on every January.
      const label = rows.length === 0 || p.month === 1 ? `${MONTH_SHORT[p.month - 1]} ${p.year}` : MONTH_SHORT[p.month - 1]
      row = { key, label, slots: new Array<SeasonDay | null>(31).fill(null) }
      rows.push(row)
    }
    row.slots[p.day - 1] = d
  }
  return rows
}

const DAY_MARKS = new Set([1, 5, 10, 15, 20, 25, 30])

function Calendar({ data }: { data: SiteSeasonDays }) {
  const rows = useMemo(() => monthRows(data.days), [data])
  return (
    <div
      className="missing-cal"
      role="img"
      aria-label={`Calendar of ${data.site}, ${data.season.label}. ${data.ranges.length > 0 ? 'The table below lists every day without full data.' : missingSummary(data)}`}
    >
      <span />
      {Array.from({ length: 31 }, (_, i) => (
        <span key={i} className="missing-cal-daynum">
          {DAY_MARKS.has(i + 1) ? i + 1 : ''}
        </span>
      ))}
      {rows.map((row) => [
        <span key={row.key} className="missing-cal-month">
          {row.label}
        </span>,
        ...row.slots.map((d, i) =>
          d ? <span key={`${row.key}-${i}`} className={`missing-day is-${d.status}`} title={dayTitle(d)} /> : <span key={`${row.key}-${i}`} />,
        ),
      ])}
    </div>
  )
}

function RangeTable({ data }: { data: SiteSeasonDays }) {
  return (
    <div className="table-wrap missing-table-wrap" tabIndex={0} role="region" aria-label={`Days without full data, ${data.site}, ${data.season.label}`}>
      <table className="data-table missing-table">
        <caption className="visually-hidden">
          Days without full data for {data.site} in {data.season.label}
        </caption>
        <thead>
          <tr>
            <th scope="col">Days</th>
            <th scope="col" className="num">
              Count
            </th>
            <th scope="col">What</th>
          </tr>
        </thead>
        <tbody>
          {data.ranges.map((r) => {
            const where = rangeWhere(r, data)
            return (
              <tr key={`${r.kind}-${r.start}`}>
                <td className="missing-table-days">{dayRangeText(r.start, r.end)}</td>
                <td className="num">{r.days.toLocaleString('en-US')}</td>
                <td>
                  <span className={`missing-swatch is-${r.kind}`} aria-hidden="true" />
                  {rangeWhat(r)}
                  {where && <span className="muted">, {where}</span>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function MissingDays({
  analysis,
  sites,
  open,
  onOpenChange,
  selection,
  onSelect,
  focusRequest = 0,
}: {
  analysis: AnalysisResult
  /** Sites to choose from (one in a site's tab). */
  sites: string[]
  open: boolean
  onOpenChange: (open: boolean) => void
  selection: MissingSelection
  onSelect: (s: MissingSelection) => void
  /** Bump to bring the panel into view and move focus to its heading (after a coverage cell opened it). */
  focusRequest?: number
}) {
  const headingId = useId()
  const bodyId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focusRequest === 0) return
    const h = headingRef.current
    if (!h) return
    h.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    h.focus({ preventScroll: true })
  }, [focusRequest])
  const site = selection.site !== undefined && sites.includes(selection.site) ? selection.site : sites[0]
  const seasons = useMemo(() => (site === undefined ? [] : siteSeasons(analysis, site)), [analysis, site])
  const season = seasons.find((s) => s.key === selection.seasonKey) ?? seasons[seasons.length - 1]
  const data = useMemo(
    () => (open && site !== undefined && season ? siteSeasonDays(analysis, site, season.key) : null),
    [open, analysis, site, season],
  )
  // The site's own coverage rows (what the report shows elsewhere); a season whose data is all excluded has none: 0%.
  const coverageOf = useMemo(
    () => new Map(analysis.scopes.find((sc) => !sc.isAll && sc.scope === site)?.coverage.map((c) => [c.seasonKey, c.coverage]) ?? []),
    [analysis, site],
  )
  if (site === undefined || seasons.length === 0) return null
  const noun = analysis.periodNoun
  const present = new Set(data?.days.map((d) => d.status))
  return (
    <section className="missing" aria-labelledby={headingId}>
      <div className="missing-head">
        <h3 className="missing-heading" id={headingId} ref={headingRef} tabIndex={-1}>
          Missing days
        </h3>
        <Button
          size="sm"
          icon="calendar"
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          onClick={() => onOpenChange(!open)}
        >
          {open ? 'Hide' : 'Show'}
        </Button>
      </div>
      {!open && (
        <p className="missing-hint">
          The days with no data, partial days and days you excluded, for each {sites.length > 1 ? 'site and ' : ''}
          {noun.toLowerCase()}.
        </p>
      )}
      {open && (
        <div className="missing-body" id={bodyId}>
          <div className="missing-controls">
            {sites.length > 1 && (
              <Select label="Site" value={site} options={sites.map((s) => ({ value: s, label: s }))} onChange={(s) => onSelect({ site: s, seasonKey: season?.key })} />
            )}
            <Select
              label={noun}
              value={String(season.key)}
              options={seasons.map((s) => ({ value: String(s.key), label: `${s.label} · ${formatPct(coverageOf.get(s.key) ?? 0)} coverage` }))}
              onChange={(k) => onSelect({ site, seasonKey: Number(k) })}
            />
          </div>
          {data && (
            <>
              <p className="missing-summary">
                <strong>
                  {data.site}, {data.season.label}:
                </strong>{' '}
                {missingSummary(data)} Coverage {formatPct(data.coverage)} of the whole {noun.toLowerCase()}.
              </p>
              <ul className="chart-legend missing-legend" aria-label="Legend">
                {LEGEND.filter((l) => present.has(l.status)).map((l) => (
                  <li key={l.status} className="chart-legend-item">
                    <span className={`missing-swatch is-${l.status}`} aria-hidden="true" />
                    <span>{l.label}</span>
                  </li>
                ))}
              </ul>
              <Calendar data={data} />
              {data.ranges.length > 0 && <RangeTable data={data} />}
            </>
          )}
        </div>
      )}
    </section>
  )
}

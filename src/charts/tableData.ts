/**
 * Wide tables behind every chart (SPEC §7.6 table view, §8.3 CSV). The same TableData feeds the accessible <table>,
 * the CSV download and nothing else, so the numbers always agree. Tables always list every season (charts cap at 8).
 * Values stay unrounded in the data; only display formatting rounds (src/lib/format.ts).
 */
import { toCsv, type CsvValue } from '../lib/export/csv'
import { formatAvg, formatChange, formatChangePct, formatPct, formatTotal } from '../lib/format'
import { cellShare, cellValue, periodWhole, siteShares } from '../lib/siteShare'
import { WEEKDAY_LONG } from '../lib/time'
import type { AnalysisResult, DailyRow, ScopeAnalysis } from '../lib/types'
import { hourLabel } from './options/hourOfDay'
import { monthKey, monthSlotLabel } from './options/monthly'
import { fewDays } from './options/dayOfWeek'
import { lflState, rawState } from './options/seasonChange'
import { scopeSeasons, seasonDisplay, seasonRangeText, seasonSelText, statusText } from './options/seasons'
import { combinedLabel } from './options/siteShare'
import { chartExportTitle, COUNTER_PASSES_NOTE, ESTIMATED_CAUTION, ESTIMATED_MARKER } from './options/text'
import type { ChartId, Metric } from './options/types'
import { weekKey, weekSlots, weekValue } from './options/weekly'

export type ColumnKind = 'label' | 'text' | 'total' | 'avg' | 'pct' | 'changePct' | 'change' | 'count'

export interface TableColumn {
  label: string
  kind: ColumnKind
}

export type TableCell = string | number | null

export interface TableData {
  caption: string
  columns: TableColumn[]
  rows: TableCell[][]
  /** Notes printed under the table (e.g. the estimated marker). */
  notes: string[]
}

export interface TableInput {
  analysis: AnalysisResult
  scope: ScopeAnalysis
  season: string
  metric: Metric
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

export function isNumericKind(kind: ColumnKind): boolean {
  return kind !== 'label' && kind !== 'text'
}

/** Display text of a cell (strings pass through, so a numeric column can carry a state like "Not enough overlap"). */
export function formatCell(v: TableCell, kind: ColumnKind): string {
  if (v === null) return '–'
  if (typeof v === 'string') return v
  switch (kind) {
    case 'total':
    case 'count':
      return formatTotal(v)
    case 'avg':
      return formatAvg(v)
    case 'pct':
      return formatPct(v, 1)
    case 'changePct':
      return formatChangePct(v, 1)
    case 'change':
      return formatChange(v)
    default:
      return String(v)
  }
}

/** CSV value: numbers unrounded (percentages as percent numbers, matching the "(%)" header). */
export function csvValue(v: TableCell, kind: ColumnKind): CsvValue {
  if (typeof v === 'number' && (kind === 'pct' || kind === 'changePct')) return v * 100
  return v
}

export function csvHeader(c: TableColumn): string {
  return c.kind === 'pct' || c.kind === 'changePct' ? `${c.label} (%)` : c.label
}

/** UTF-8 CSV with BOM and CRLF (src/lib/export/csv.ts escapes formula-like text). */
export function tableToCsv(t: TableData): string {
  return toCsv([t.columns.map(csvHeader), ...t.rows.map((r) => r.map((v, i) => csvValue(v, t.columns[i]?.kind ?? 'text')))])
}

/* ------------------------------------------------------------------ */
/* Builders                                                            */
/* ------------------------------------------------------------------ */

function of(n: number, total: number): string {
  return `${n} of ${total}`
}

/** "Complete days (n)", or for All sites the days complete at every active site (SPEC §6.3). */
function nLabel(scope: ScopeAnalysis): string {
  return scope.isAll ? 'Days complete at every site (n)' : 'Complete days (n)'
}

function caption(input: TableInput, id: ChartId, seasonText: string): string {
  const title = chartExportTitle(id, input.analysis.periodNoun, input.metric)
  return `${title} — ${input.scope.label}${seasonText ? `, ${seasonText}` : ''}`
}

function hourOfDayTable(input: TableInput): TableData {
  const { scope, season, analysis } = input
  const seasons = scopeSeasons(analysis, scope)
  const t = scope.hourOfDay[season]
  const rows = t?.rows ?? []
  const estimated = t?.method === 'sum-of-site-averages' || rows.some((r) => r.estimated)
  const columns: TableColumn[] = [
    { label: 'Hour starting', kind: 'label' },
    { label: 'Average users', kind: 'avg' },
    { label: nLabel(scope), kind: 'count' },
    { label: 'Total users (all hourly records)', kind: 'total' },
    { label: 'Hourly records', kind: 'count' },
  ]
  if (estimated) columns.push({ label: 'Note', kind: 'text' })
  return {
    caption: caption(input, 'A1', seasonSelText(season, seasons, analysis.periodNoun)),
    columns,
    rows: rows.map((r) => {
      const cells: TableCell[] = [hourLabel(r.hour), r.avg, r.n, r.total, r.bins]
      if (estimated) cells.push(r.avg !== null ? ESTIMATED_MARKER : null)
      return cells
    }),
    notes: estimated ? [ESTIMATED_CAUTION] : [],
  }
}

function dayOfWeekTable(input: TableInput): TableData {
  const { scope, season, analysis } = input
  const seasons = scopeSeasons(analysis, scope)
  const t = scope.dayOfWeek[season]
  const rows = t?.rows ?? []
  const estimated = t?.method === 'sum-of-site-averages' || rows.some((r) => r.estimated && r.avg !== null)
  return {
    caption: caption(input, 'A2', seasonSelText(season, seasons, analysis.periodNoun)),
    columns: [
      { label: 'Day', kind: 'label' },
      { label: 'Average users per day', kind: 'avg' },
      { label: 'Median', kind: 'avg' },
      { label: nLabel(scope), kind: 'count' },
      { label: 'Total users', kind: 'total' },
      { label: 'Days with data', kind: 'count' },
      { label: 'Note', kind: 'text' },
    ],
    rows: rows.map((r) => [
      WEEKDAY_LONG[r.weekday],
      r.avg,
      r.median,
      r.n,
      r.total,
      r.daysWithData,
      // The marker belongs to an estimated value only (SPEC §6.3), as in the spreadsheet: a row without an average has none.
      (r.estimated || estimated) && r.avg !== null ? ESTIMATED_MARKER : fewDays(r) ? 'n < 4: treat with caution' : null,
    ]),
    notes: estimated ? [ESTIMATED_CAUTION] : [],
  }
}

function dailyCoverageCell(r: DailyRow | undefined): TableCell {
  if (!r) return null
  if (r.sitesActive !== undefined) return of(r.sitesComplete ?? 0, r.sitesActive)
  return r.hoursCovered
}

function dailyTable(input: TableInput): TableData {
  const { scope, analysis } = input
  const seasons = scopeSeasons(analysis, scope)
  const byKey = new Map<string, DailyRow>()
  for (const r of scope.daily) byKey.set(`${r.seasonKey}:${r.position}`, r)
  const columns: TableColumn[] = [{ label: 'Day', kind: 'label' }]
  for (const s of seasons) {
    columns.push({ label: `${s.display} users`, kind: 'total' })
    columns.push(scope.isAll ? { label: `${s.label} sites with full data`, kind: 'text' } : { label: `${s.label} hours recorded`, kind: 'count' })
  }
  const rows: TableCell[][] = []
  for (const p of analysis.positions) {
    const cells: TableCell[] = [p.label]
    let any = false
    for (const s of seasons) {
      const r = byKey.get(`${s.key}:${p.key}`)
      if (r) any = true
      cells.push(r ? r.value : null, dailyCoverageCell(r))
    }
    if (any) rows.push(cells)
  }
  return {
    caption: caption(input, 'A3', seasonRangeText(seasons)),
    columns,
    rows,
    notes: [
      scope.isAll
        ? 'A day is partial when not every active site recorded all 24 hours. Days with no data are left blank, not zero.'
        : 'A day is partial when fewer than 24 hours were recorded. Days with no data are left blank, not zero.',
    ],
  }
}

function periodDetail(
  r: {
    partial: boolean
    completeDays: number
    daysInWindow: number
    sitesActive?: number
    sitesComplete?: number
    avgMethod: string
    avgPerCompleteDay: number | null
  },
  metric: Metric,
): string {
  const base = r.sitesActive !== undefined ? of(r.sitesComplete ?? 0, r.sitesActive) : of(r.completeDays, r.daysInWindow)
  // Only an average that exists can be estimated (SPEC §6.3).
  return metric === 'avg' && r.avgMethod === 'sum-of-site-averages' && r.avgPerCompleteDay !== null ? `${base} (estimated)` : base
}

function weeklyTable(input: TableInput): TableData {
  const { scope, analysis, metric } = input
  const weekStart = analysis.season.weekStart
  const seasons = scopeSeasons(analysis, scope)
  const slots = weekSlots(seasons, weekStart)
  const byKey = new Map(scope.weekly.map((r) => [`${r.seasonKey}|${weekKey(r, weekStart)}`, r]))
  const columns: TableColumn[] = [{ label: 'Week', kind: 'label' }]
  const valueKind: ColumnKind = metric === 'avg' ? 'avg' : 'total'
  for (const s of seasons) {
    columns.push({ label: s.display, kind: valueKind })
    columns.push({ label: scope.isAll ? `${s.label} sites with full data` : `${s.label} complete days`, kind: 'text' })
  }
  const rows: TableCell[][] = []
  for (const slot of slots) {
    const cells: TableCell[] = [slot.label]
    let any = false
    for (const s of seasons) {
      const r = byKey.get(`${s.key}|${slot.key}`)
      if (r) any = true
      cells.push(r ? weekValue(r, metric) : null, r ? periodDetail(r, metric) : null)
    }
    if (any) rows.push(cells)
  }
  const estimated = metric === 'avg' && scope.weekly.some((r) => r.avgMethod === 'sum-of-site-averages')
  return {
    caption: caption(input, 'A4', seasonRangeText(seasons)),
    columns,
    rows,
    notes: [
      weekStart === 'iso'
        ? 'ISO weeks (Monday to Sunday), lined up by week number.'
        : `Weeks are counted from the start of each ${analysis.periodNoun.toLowerCase()}; the label gives the start date in the first one.`,
      'A week is partial when it has fewer complete days than days in the week. Weeks with no data are left blank.',
      ...(estimated ? [ESTIMATED_CAUTION] : []),
    ],
  }
}

function monthlyTable(input: TableInput): TableData {
  const { scope, analysis, metric } = input
  const seasons = scopeSeasons(analysis, scope)
  // Keyed by order (the index in monthOrder): a month can appear twice in a season (e.g. Jul 15 – Jul 14).
  const byKey = new Map(scope.monthly.map((r) => [monthKey(r.seasonKey, r.order), r]))
  const valueKind: ColumnKind = metric === 'avg' ? 'avg' : 'total'
  const columns: TableColumn[] = [{ label: 'Month', kind: 'label' }]
  for (const s of seasons) {
    columns.push({ label: s.display, kind: valueKind })
    columns.push({ label: scope.isAll ? `${s.label} sites with full data` : `${s.label} complete days`, kind: 'text' })
  }
  const rows: TableCell[][] = []
  analysis.monthOrder.forEach((_m, order) => {
    const cells: TableCell[] = [monthSlotLabel(analysis.monthOrder, analysis.season, order)]
    let any = false
    for (const s of seasons) {
      const r = byKey.get(monthKey(s.key, order))
      if (r) any = true
      cells.push(r ? (metric === 'avg' ? r.avgPerCompleteDay : r.value) : null, r ? periodDetail(r, metric) : null)
    }
    if (any) rows.push(cells)
  })
  const estimated = metric === 'avg' && scope.monthly.some((r) => r.avgMethod === 'sum-of-site-averages')
  return {
    caption: caption(input, 'A5', seasonRangeText(seasons)),
    columns,
    rows,
    notes: [
      'A month is partial when it has fewer complete days than days in the month. Months with no data are left blank.',
      ...(estimated ? [ESTIMATED_CAUTION] : []),
    ],
  }
}

function seasonTotalsTable(input: TableInput): TableData {
  const { scope, analysis } = input
  const noun = analysis.periodNoun
  const seasons = scopeSeasons(analysis, scope).filter((s) => s.totals)
  const columns: TableColumn[] = [
    { label: noun, kind: 'label' },
    { label: 'Status', kind: 'text' },
    { label: 'Total users', kind: 'total' },
    { label: 'Coverage', kind: 'pct' },
    { label: 'Hours covered', kind: 'count' },
    { label: 'Days with data', kind: 'count' },
    { label: 'Complete days', kind: 'count' },
    { label: `Days in ${noun.toLowerCase()}`, kind: 'count' },
    { label: 'Average per complete day', kind: 'avg' },
  ]
  if (scope.isAll) columns.push({ label: 'Sites with full data', kind: 'text' })
  const estimated = seasons.some((s) => s.totals?.avgMethod === 'sum-of-site-averages')
  if (estimated) columns.push({ label: 'Note', kind: 'text' })
  return {
    caption: caption(input, 'A6', seasonRangeText(seasons)),
    columns,
    rows: seasons.map((s) => {
      const r = s.totals!
      const cells: TableCell[] = [s.label, statusText(r.status), r.total, r.coverage, r.hoursCovered, r.daysWithData, r.completeDays, r.daysInWindow, r.avgPerCompleteDay]
      if (scope.isAll) cells.push(r.sitesActive !== undefined ? of(r.sitesComplete ?? 0, r.sitesActive) : null)
      if (estimated) cells.push(r.avgMethod === 'sum-of-site-averages' && r.avgPerCompleteDay !== null ? ESTIMATED_MARKER : null)
      return cells
    }),
    notes: ['Counts are counter passes (÷2 for halved sites). A person passing several counters, or doing laps, is counted each time.'],
  }
}

function seasonChangeTable(input: TableInput): TableData {
  const { scope, analysis } = input
  const noun = analysis.periodNoun.toLowerCase()
  const labels = new Map(analysis.seasons.map((s) => [s.key, s.label]))
  const columns: TableColumn[] = [
    { label: 'Change', kind: 'label' },
    { label: 'Like-for-like change', kind: 'changePct' },
    { label: 'Like-for-like users, before', kind: 'total' },
    { label: 'Like-for-like users, after', kind: 'total' },
    { label: 'Like-for-like difference', kind: 'change' },
    { label: 'Overlapping days', kind: 'count' },
    { label: 'Overlapping full-day equivalents', kind: 'avg' },
    { label: 'Raw change (full totals)', kind: 'changePct' },
    { label: 'Total users, before', kind: 'total' },
    { label: 'Total users, after', kind: 'total' },
    { label: 'Coverage, before', kind: 'pct' },
    { label: 'Coverage, after', kind: 'pct' },
    { label: 'Note', kind: 'text' },
  ]
  return {
    caption: caption(input, 'A7', seasonRangeText(scopeSeasons(analysis, scope))),
    columns,
    rows: scope.seasonChange.map((r) => {
      const ls = lflState(r)
      const rs = rawState(r, noun)
      const note = [rs, r.lflSitesWithoutOverlap?.length ? `no overlap: ${r.lflSitesWithoutOverlap.join(', ')}` : null].filter(Boolean).join('; ')
      return [
        `${labels.get(r.seasonKey) ?? r.seasonKey} vs ${labels.get(r.prevSeasonKey) ?? r.prevSeasonKey}`,
        ls ?? r.lflChangePct,
        ls ? null : r.lflPrevTotal,
        ls ? null : r.lflTotal,
        ls ? null : r.lflChange,
        r.lflDays,
        r.lflFullDayEquivalents,
        r.changePct,
        r.prevTotal,
        r.total,
        r.prevCoverage,
        r.coverage,
        note || null,
      ]
    }),
    notes: [
      `Like-for-like compares only the dates and hours recorded in both ${noun}s (Feb 29 left out), and needs at least 28 full days of overlap.`,
      `The raw change compares full ${noun} totals; it is fair only when both have at least 90% coverage, within 5 points.`,
    ],
  }
}

function heatmapTable(input: TableInput): TableData {
  const { scope, season, analysis } = input
  const seasons = scopeSeasons(analysis, scope)
  const t = scope.heatmap[season]
  const cells = t?.cells ?? []
  const estimated = t?.method === 'sum-of-site-averages' || cells.some((c) => c.estimated)
  const columns: TableColumn[] = [{ label: 'Day', kind: 'label' }]
  for (let h = 0; h < 24; h++) columns.push({ label: hourLabel(h), kind: 'avg' })
  columns.push({ label: nLabel(scope), kind: 'count' })
  const rows: TableCell[][] = []
  for (let w = 0; w < 7; w++) {
    const row: TableCell[] = [WEEKDAY_LONG[w]]
    let n = 0
    for (let h = 0; h < 24; h++) {
      const c = cells.find((x) => x.weekday === w && x.hour === h)
      row.push(c ? c.avg : null)
      if (c && c.n > n) n = c.n
    }
    row.push(n)
    rows.push(row)
  }
  return {
    caption: caption(input, 'A8', seasonSelText(season, seasons, analysis.periodNoun)),
    columns,
    rows,
    notes: ['Average users in each hour (by hour starting), over complete days.', ...(estimated ? [ESTIMATED_CAUTION] : [])],
  }
}

/**
 * A10: one row per site in the All-sites totals (every site, never folded into "Other"), then the whole; for all
 * seasons combined and for each season (only the season when there is just one), the site's value, share and the
 * figure that says how far to trust it (coverage for totals, complete days for averages).
 */
function siteShareTable(input: TableInput): TableData {
  const { scope, analysis, metric } = input
  const noun = analysis.periodNoun
  const n = noun.toLowerCase()
  if (!scope.isAll) return { caption: caption(input, 'A10', ''), columns: [{ label: 'Site', kind: 'label' }], rows: [], notes: [] }
  const shares = siteShares(analysis, scope)
  const rowsByKey = new Map(scope.seasonTotals.map((r) => [r.seasonKey, r]))
  const periods = shares.periods.length === 2 ? shares.periods.slice(1) : shares.periods
  const titleOf = (p: (typeof periods)[number]) =>
    p.seasonKey === null ? combinedLabel(noun) : seasonDisplay(p.label ?? String(p.seasonKey), rowsByKey.get(p.seasonKey))
  const avg = metric === 'avg'
  const columns: TableColumn[] = [{ label: 'Site', kind: 'label' }]
  for (const p of periods) {
    const t = titleOf(p)
    columns.push(
      avg ? { label: `${t}: average per complete day`, kind: 'avg' } : { label: `${t}: users`, kind: 'total' },
      { label: `${t}: share`, kind: 'pct' },
      avg ? { label: `${t}: complete days`, kind: 'count' } : { label: `${t}: coverage`, kind: 'pct' },
    )
  }
  const rows: TableCell[][] = shares.sites.map((site, i) => {
    const cells: TableCell[] = [site]
    for (const p of periods) {
      const c = p.cells[i]
      const v = cellValue(c, metric)
      // Complete days / coverage whenever the site has data, so a site without an average still shows its 0 days.
      cells.push(v, v === null ? null : cellShare(c, metric), c === null ? null : avg ? c.completeDays : c.coverage)
    }
    return cells
  })
  const whole: TableCell[] = [avg ? 'Site averages added together' : 'All sites']
  for (const p of periods) {
    const w = periodWhole(p, metric)
    whole.push(w, w !== null && w > 0 ? 1 : null, avg ? null : p.coverage)
  }
  if (shares.sites.length > 0) rows.push(whole)
  const seasons = periods.filter((p) => p.seasonKey !== null).map((p) => ({ label: p.label ?? '' }))
  const seasonText = periods.length > 1 ? `${combinedLabel(noun)} and ${seasonRangeText(seasons)}` : seasonRangeText(seasons)
  return {
    caption: caption(input, 'A10', seasonText),
    columns,
    rows,
    notes: [
      avg
        ? `Share = the site's average users per complete day ÷ the site averages added together. ${combinedLabel(noun)}: the average over all the site's complete days.`
        : `Share = the site's users ÷ the All-sites total. Coverage = the site's recorded hours ÷ all hours in the ${n}; for all ${n}s combined, ÷ all hours of every ${n}, so a site that started later has lower coverage. The All sites row counts each site only in the ${n}s it recorded, as in the ${n} totals.`,
      COUNTER_PASSES_NOTE,
    ],
  }
}

const TABLES: Record<ChartId, (input: TableInput) => TableData> = {
  A1: hourOfDayTable,
  A2: dayOfWeekTable,
  A3: dailyTable,
  A4: weeklyTable,
  A5: monthlyTable,
  A6: seasonTotalsTable,
  A7: seasonChangeTable,
  A8: heatmapTable,
  A10: siteShareTable,
}

export function buildTable(id: ChartId, input: TableInput): TableData {
  return TABLES[id](input)
}

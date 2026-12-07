/**
 * Wide tables behind the charts (src/charts/tableData.ts): same numbers as the charts, every season (no cap),
 * formatting through src/lib/format.ts, CSV with BOM + CRLF and formula-injection escaping (SPEC §8.3).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { buildChart } from '../../src/charts/options/index'
import { CHART_IDS, type ChartId } from '../../src/charts/options/types'
import { buildTable, csvHeader, formatCell, tableToCsv, type TableData } from '../../src/charts/tableData'
import { CHART_THEMES } from '../../src/charts/theme'
import { analyze } from '../../src/lib/analyze'
import { defaultConfig, SEASON_PRESETS, setSeason } from '../../src/lib/config'
import { parseFile } from '../../src/lib/parse'
import { processData } from '../../src/lib/process'
import { generateSampleFiles } from '../../src/lib/sample'
import type { AnalysisResult, SeasonConfig } from '../../src/lib/types'

let calendar: AnalysisResult
let winter: AnalysisResult
let calendarIso: AnalysisResult

beforeAll(async () => {
  const enc = new TextEncoder()
  const files = await Promise.all(
    generateSampleFiles().map((f) => parseFile({ name: f.name, bytes: enc.encode(f.text), addedAt: '2026-12-06T10:00:00' })),
  )
  const run = (season: SeasonConfig) => {
    const config = setSeason(defaultConfig(), season)
    return analyze(processData(files, config), config)
  }
  calendar = run({ preset: 'calendar', ...SEASON_PRESETS.calendar, weekStart: 'season' })
  winter = run({ preset: 'winter', ...SEASON_PRESETS.winter, weekStart: 'iso' })
  calendarIso = run({ preset: 'calendar', ...SEASON_PRESETS.calendar, weekStart: 'iso' })
})

const table = (a: AnalysisResult, scopeIndex: number, id: ChartId, season = 'all', metric: 'total' | 'avg' = 'total'): TableData =>
  buildTable(id, { analysis: a, scope: a.scopes[scopeIndex], season, metric })

describe('chart tables', () => {
  it('has a caption, one header per column, and rectangular rows for every chart and scope', () => {
    for (const a of [calendar, winter]) {
      a.scopes.forEach((scope, si) => {
        for (const id of CHART_IDS) {
          const t = table(a, si, id)
          expect(t.caption).toContain(scope.label)
          for (const r of t.rows) expect(r.length).toBe(t.columns.length)
          expect(t.columns[0].kind).toBe('label')
        }
      })
    }
  })

  it('A1 lists the same 24 averages as the chart', () => {
    const a = winter
    const scope = a.scopes[1]
    const t = table(a, 1, 'A1')
    const bars = (buildChart('A1', { analysis: a, scope, season: 'all', metric: 'total', theme: CHART_THEMES.light }).option as { series: { data: { value: number | null }[] }[] })
      .series[0].data
    expect(t.rows.length).toBe(24)
    expect(t.rows.map((r) => r[1])).toEqual(bars.map((d) => d.value))
    expect(t.rows[0][0]).toBe('00:00')
    expect(t.columns.map((c) => c.label)).toEqual(['Hour starting', 'Average users', 'Complete days (n)', 'Total users (all hourly records)', 'Hourly records'])
  })

  it('A1 / A2 / A8 tables follow the season filter', () => {
    const key = String(winter.scopes[1].seasonKeys[0])
    const t = table(winter, 1, 'A2', key)
    expect(t.caption).toContain('2022–23')
    expect(t.rows.map((r) => r[1])).toEqual(winter.scopes[1].dayOfWeek[key].rows.map((r) => r.avg))
    const heat = table(winter, 1, 'A8', key)
    expect(heat.columns.length).toBe(1 + 24 + 1)
    expect(heat.rows.map((r) => r[0])).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'])
  })

  it('All-sites tables name the days complete at every site, and mark estimated averages', () => {
    const t = table(calendar, 0, 'A2')
    expect(t.columns.map((c) => c.label)).toContain('Days complete at every site (n)')
    expect(t.rows.every((r) => r[6] === 'estimated: sites cover different periods')).toBe(true)
    expect(t.notes.join(' ')).toMatch(/Estimated: sites cover different periods/)
  })

  it('marks only values as estimated: a weekday, week or season with no average carries no marker (as in the xlsx)', () => {
    const all = calendar.scopes[0]
    const rows = all.dayOfWeek.all.rows.map((r, i) => (i === 2 ? { ...r, avg: null, median: null, n: 0, estimated: true } : { ...r, estimated: true }))
    const scope = { ...all, dayOfWeek: { ...all.dayOfWeek, all: { rows, method: 'sum-of-site-averages' as const } } }
    const t = buildTable('A2', { analysis: calendar, scope, season: 'all', metric: 'total' })
    expect(t.rows[2][1]).toBeNull()
    expect(t.rows[2][6]).toBeNull()
    expect(t.rows[0][6]).toBe('estimated: sites cover different periods')
    expect(tableToCsv(t)).toContain('\r\nWednesday,,,0,')
    expect(tableToCsv(t)).not.toMatch(/Wednesday,,,0,[^\r]*estimated/)

    const noAvg = { avgPerCompleteDay: null, avgMethod: 'sum-of-site-averages' as const }
    const est = { avgMethod: 'sum-of-site-averages' as const }
    const periods = {
      ...all,
      weekly: all.weekly.map((r, i) => ({ ...r, ...(i === 0 ? noAvg : est) })),
      seasonTotals: all.seasonTotals.map((r, i) => ({ ...r, ...(i === 0 ? noAvg : est) })),
    }
    const w = buildTable('A4', { analysis: calendar, scope: periods, season: 'all', metric: 'avg' })
    let marked = 0
    let unmarked = 0
    for (const r of w.rows) {
      for (let c = 1; c < r.length; c += 2) {
        if (r[c + 1] === null) continue
        const isEst = String(r[c + 1]).endsWith('(estimated)')
        expect(isEst).toBe(r[c] !== null)
        if (isEst) marked++
        else unmarked++
      }
    }
    expect(marked).toBeGreaterThan(0)
    expect(unmarked).toBeGreaterThan(0)
    const a6 = buildTable('A6', { analysis: calendar, scope: periods, season: 'all', metric: 'total' })
    const note = a6.columns.findIndex((c) => c.label === 'Note')
    expect(a6.rows[0][note]).toBeNull()
    expect(a6.rows[1][note]).toBe('estimated: sites cover different periods')
  })

  it('A3 pairs each season with its hours recorded (sites with full data for All sites)', () => {
    const site = table(winter, 1, 'A3')
    expect(site.columns.map((c) => c.label).slice(0, 3)).toEqual(['Day', '2022–23 users', '2022–23 hours recorded'])
    expect(site.rows[0][0]).toBe('Nov 1')
    const all = table(winter, 0, 'A3')
    expect(all.columns[2].label).toBe('2022–23 sites with full data')
    expect(all.rows[0][2]).toBe('3 of 3')
  })

  it('A4 ISO weeks and A5 months list every season with a coverage detail column', () => {
    const w = table(winter, 1, 'A4')
    expect(w.rows[0][0]).toBe('W44')
    const m = table(winter, 1, 'A5', 'all', 'avg')
    expect(m.rows.map((r) => r[0])).toEqual(['November', 'December', 'January', 'February', 'March', 'April', 'May'])
    expect(m.columns[1].kind).toBe('avg')
    expect(m.rows[0][2]).toBe('30 of 30')
  })

  it('A4 ISO weeks give W52 / W1 at the ends of a calendar year their own row labels, like the xlsx', () => {
    const t = table(calendarIso, 0, 'A4')
    const labels = t.rows.map((r) => String(r[0]))
    expect(new Set(labels).size).toBe(labels.length)
    expect(labels[0]).toBe('W52 (previous year)') // Jan 1, 2023 is in ISO week 2022-W52
    expect(labels).toContain('W1 (next year)') // Dec 30–31, 2024 are in ISO week 2025-W01
    expect(labels.filter((l) => l.startsWith('W52')).length).toBe(2)
    const csv = tableToCsv(t).split('\r\n').map((l) => l.split(',')[0])
    expect(csv.filter((l) => l === 'W52').length).toBe(1)
    expect(csv.filter((l) => l === 'W1').length).toBe(1)
  })

  it('A6 lists every season with status and coverage; A7 keeps states as text in numeric columns', () => {
    const t = table(calendar, 0, 'A6')
    expect(t.rows.map((r) => r[0])).toEqual(['2022', '2023', '2024', '2025'])
    expect(t.rows.map((r) => r[1])).toEqual(['partial', 'complete', 'partial', 'in progress'])
    const ch = table(calendar, 3, 'A7') // Ridge Trial: 2025 vs 2024 has no overlap
    expect(ch.rows[0][0]).toBe('2025 vs 2024')
    expect(ch.rows[0][1]).toBe('No overlapping period to compare')
    expect(formatCell(ch.rows[0][1], 'changePct')).toBe('No overlapping period to compare')
    expect(ch.rows[0][12]).toBe('not comparable: partial year')
  })
})

describe('formatting and CSV', () => {
  it('formats cells by column kind', () => {
    expect(formatCell(1234.6, 'total')).toBe('1,235')
    expect(formatCell(12.345, 'avg')).toBe('12.3')
    expect(formatCell(0.4567, 'pct')).toBe('45.7%')
    expect(formatCell(-0.031, 'changePct')).toBe('−3.1%')
    expect(formatCell(null, 'avg')).toBe('–')
  })

  it('writes UTF-8 with BOM and CRLF, percentages as percent numbers, and escapes formula-like text', () => {
    const t: TableData = {
      caption: 'x',
      columns: [
        { label: 'Day', kind: 'label' },
        { label: 'Coverage', kind: 'pct' },
        { label: 'Users', kind: 'total' },
        { label: 'Note', kind: 'text' },
      ],
      rows: [
        ['=HYPERLINK("x")', 0.5, 1234.5, null],
        ['Mon', null, 3, '+ start'],
      ],
      notes: [],
    }
    const csv = tableToCsv(t)
    expect(csv.startsWith('﻿')).toBe(true)
    expect(csv).toBe('﻿Day,Coverage (%),Users,Note\r\n"\'=HYPERLINK(""x"")",50,1234.5,\r\nMon,,3,\'+ start\r\n')
    expect(csvHeader({ label: 'Like-for-like change', kind: 'changePct' })).toBe('Like-for-like change (%)')
  })

  it('a real chart table round-trips to CSV with one line per row plus the header', () => {
    const t = table(winter, 0, 'A6')
    const lines = tableToCsv(t).split('\r\n')
    expect(lines.length).toBe(t.rows.length + 2) // header + rows + trailing empty
  })
})

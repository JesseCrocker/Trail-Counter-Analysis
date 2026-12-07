/**
 * A10 Share of users by site (SPEC §6.3): the share computation (src/lib/siteShare.ts), the pie chart
 * (src/charts/options/siteShare.ts) and its table. Expected values are worked out by hand from small ScopeAnalysis
 * objects (arithmetic in the comments); the synthetic sample checks the invariants: every slice equals the site's own
 * season total, and the slices of a pie add up to the All-sites total.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { buildChart } from '../../src/charts/options/index'
import {
  groupFigures,
  MAX_PIE_PARTS,
  pieGroups,
  pieLayout,
  sharePies,
  wrappedLines,
} from '../../src/charts/options/siteShare'
import { MAX_CHART_SEASONS } from '../../src/charts/options/seasons'
import { chartApplies, SCREEN_FRAME, type ChartInput, type Frame } from '../../src/charts/options/types'
import { buildTable, tableToCsv } from '../../src/charts/tableData'
import { CHART_THEMES } from '../../src/charts/theme'
import { analyze } from '../../src/lib/analyze'
import { defaultConfig, SEASON_PRESETS, setSeason } from '../../src/lib/config'
import { parseFile } from '../../src/lib/parse'
import { processData } from '../../src/lib/process'
import { generateSampleFiles } from '../../src/lib/sample'
import { dayPositions, seasonInfo } from '../../src/lib/season'
import { coverageSpread, siteShares, sitesWithShareData } from '../../src/lib/siteShare'
import { ALL_SITES, ALL_SITES_LABEL, type AnalysisResult, type ScopeAnalysis, type SeasonConfig, type SeasonTotalRow } from '../../src/lib/types'

type Obj = Record<string, unknown>
const light = CHART_THEMES.light
const dark = CHART_THEMES.dark
const CALENDAR: SeasonConfig = { preset: 'calendar', ...SEASON_PRESETS.calendar, weekStart: 'season' }

/* ------------------------------------------------------------------ */
/* Hand-made fixture                                                   */
/* ------------------------------------------------------------------ */

/** A season-total row. Windows are 10 days long so the arithmetic stays readable. */
function row(key: number, o: { total: number; hours: number; complete: number; avg: number | null; days?: number; sitesActive?: number }): SeasonTotalRow {
  const days = o.days ?? 10
  return {
    seasonKey: key,
    label: String(key),
    status: 'complete',
    total: o.total,
    hoursCovered: o.hours,
    coverage: o.hours / (24 * days * (o.sitesActive ?? 1)),
    avgPerCompleteDay: o.avg,
    avgMethod: 'direct',
    daysInWindow: days,
    daysWithData: days,
    completeDays: o.complete,
    partial: o.complete < days,
    ...(o.sitesActive !== undefined ? { sitesActive: o.sitesActive, sitesComplete: 0 } : {}),
  }
}

function scope(name: string, rows: SeasonTotalRow[], over: Partial<ScopeAnalysis> = {}): ScopeAnalysis {
  return {
    scope: name,
    label: name,
    isAll: false,
    sites: [name],
    sitesWithoutHourly: [],
    seasonKeys: rows.map((r) => r.seasonKey),
    hasHourly: true,
    firstDay: null,
    lastDay: null,
    hourOfDay: {},
    dayOfWeek: {},
    heatmap: {},
    daily: [],
    weekly: [],
    monthly: [],
    seasonTotals: rows,
    seasonChange: [],
    coverage: [],
    notes: [],
    ...over,
  }
}

function analysisOf(scopes: ScopeAnalysis[], keys: number[]): AnalysisResult {
  return {
    season: CALENDAR,
    periodNoun: 'Year',
    seasons: keys.map((k) => seasonInfo(k, CALENDAR)),
    positions: dayPositions(CALENDAR),
    monthOrder: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    scopes,
    outsideSeason: [],
    timelines: [],
    lastDataDay: null,
  }
}

/*
 * 2023: A 600 users, 240 h (coverage 1), 10 complete days, avg 60 · B 300 users, 120 h (0.5), 5 complete, avg 50 ·
 *       C no data. All sites: 900 users, 360 h over 2 active sites.
 * 2024: A 400, 240 h, 10 complete, avg 40 · B 400, 240 h, 10 complete, avg 40 · C 200, 200 h, 0 complete (avg null).
 *       All sites: 1000 users, 680 h over 3 active sites.
 */
const A = scope('Alder', [row(2023, { total: 600, hours: 240, complete: 10, avg: 60 }), row(2024, { total: 400, hours: 240, complete: 10, avg: 40 })])
const B = scope('Birch', [row(2023, { total: 300, hours: 120, complete: 5, avg: 50 }), row(2024, { total: 400, hours: 240, complete: 10, avg: 40 })])
const C = scope('Cedar', [row(2024, { total: 200, hours: 200, complete: 0, avg: null })])
const ALL = scope(ALL_SITES, [row(2023, { total: 900, hours: 360, complete: 5, avg: 110, sitesActive: 2 }), row(2024, { total: 1000, hours: 680, complete: 0, avg: null, sitesActive: 3 })], {
  label: ALL_SITES_LABEL,
  isAll: true,
  sites: ['Alder', 'Birch', 'Cedar'],
})
const FIX = analysisOf([ALL, A, B, C], [2023, 2024])

function input(analysis: AnalysisResult, s: ScopeAnalysis, extra: Partial<ChartInput> = {}): ChartInput {
  return { analysis, scope: s, season: 'all', metric: 'total', theme: light, ...extra }
}
const seriesOf = (o: unknown): Obj[] => ((o as Obj).series as Obj[]) ?? []
const dataOf = (s: Obj) => s.data as { name: string; value: number; share: number; group: number; itemStyle: { color: string } }[]
type List = { left: number; top: number; data: { name: string; itemStyle: { color: string } }[]; formatter: (n: string) => string; selectedMode: boolean; orient: string }
const listsOf = (o: unknown): List[] => ((o as Obj).legend as List[]) ?? []

describe('site shares (src/lib/siteShare.ts)', () => {
  it('splits each season and all seasons combined between the sites, by total and by average per complete day', () => {
    const s = siteShares(FIX, ALL)
    expect(s.sites).toEqual(['Alder', 'Birch', 'Cedar'])
    expect(s.periods.map((p) => p.sel)).toEqual(['all', '2023', '2024'])

    const [all, y23, y24] = s.periods
    // 2023: 600 / 900, 300 / 900; averages 60 / 110, 50 / 110. Cedar has no data.
    expect(y23.total).toBe(900)
    expect(y23.cells[0]!.totalShare).toBeCloseTo(2 / 3, 12)
    expect(y23.cells[1]!.totalShare).toBeCloseTo(1 / 3, 12)
    expect(y23.cells[2]).toBeNull()
    expect(y23.avgSum).toBe(110)
    expect(y23.cells[0]!.avgShare).toBeCloseTo(6 / 11, 12)
    expect(y23.cells[1]!.avgShare).toBeCloseTo(5 / 11, 12)
    expect(y23.cells[1]!.coverage).toBe(0.5)

    // 2024: 400 / 1000, 400 / 1000, 200 / 1000; Cedar has no complete day, so the averages are 40 / 80 each.
    expect(y24.cells.map((c) => c!.totalShare)).toEqual([0.4, 0.4, 0.2])
    expect(y24.avgSum).toBe(80)
    expect(y24.cells.map((c) => c!.avgShare)).toEqual([0.5, 0.5, null])
    expect(y24.cells[2]!.avg).toBeNull()

    // Combined (20 days): Alder 1000 users, 480 h, avg (600 + 400) / 20 = 50; Birch 700, 360 h, avg (250 + 400) / 15;
    // Cedar 200, 200 h, no complete day. Shares 10/19, 7/19, 2/19; averages 50 / (50 + 130/3) = 15/28, 13/28.
    expect(all.total).toBe(1900)
    expect(all.daysInWindow).toBe(20)
    expect(all.cells.map((c) => c!.total)).toEqual([1000, 700, 200])
    expect(all.cells[0]!.totalShare).toBeCloseTo(10 / 19, 12)
    expect(all.cells[1]!.totalShare).toBeCloseTo(7 / 19, 12)
    expect(all.cells[2]!.totalShare).toBeCloseTo(2 / 19, 12)
    expect(all.cells[0]!.avg).toBe(50)
    expect(all.cells[1]!.avg).toBeCloseTo(650 / 15, 12)
    expect(all.cells[0]!.avgShare).toBeCloseTo(15 / 28, 12)
    expect(all.cells[1]!.avgShare).toBeCloseTo(13 / 28, 12)
    expect(all.cells[2]!.avgShare).toBeNull()
    // A site's combined coverage counts every hour of every season, including seasons it has no data in.
    expect(all.cells.map((c) => c!.coverage)).toEqual([1, 0.75, 200 / 480])
    expect(all.cells.map((c) => c!.completeDays)).toEqual([20, 15, 0])
    // All-sites coverage, combined: covered site-hours ÷ Σ (active sites × hours) = (360 + 680) / (2·240 + 3·240).
    expect(all.coverage).toBeCloseTo(1040 / 1200, 12)
  })

  it('measures how far the sites’ coverage differs in each period', () => {
    const [all, y23, y24] = siteShares(FIX, ALL).periods
    expect(coverageSpread(y23)).toEqual({ min: 0.5, max: 1, spread: 0.5 })
    expect(coverageSpread(y24)!.spread).toBeCloseTo(1 - 200 / 240, 12)
    expect(coverageSpread(all)!.min).toBeCloseTo(200 / 480, 12)
    expect(sitesWithShareData(siteShares(FIX, ALL))).toEqual(['Alder', 'Birch', 'Cedar'])
  })

  it('has no shares when nothing was counted', () => {
    const z = (name: string) => scope(name, [row(2023, { total: 0, hours: 240, complete: 10, avg: 0 })])
    const all = scope(ALL_SITES, [row(2023, { total: 0, hours: 480, complete: 10, avg: 0, sitesActive: 2 })], { isAll: true, sites: ['X', 'Y'] })
    const p = siteShares(analysisOf([all, z('X'), z('Y')], [2023]), all).periods[1]
    expect(p.total).toBe(0)
    expect(p.cells.map((c) => c!.totalShare)).toEqual([null, null])
    expect(p.cells.map((c) => c!.avgShare)).toEqual([null, null])
  })
})

describe('A10 chart', () => {
  it('belongs to the All-sites scope only', () => {
    expect(chartApplies('A10', ALL)).toBe(true)
    expect(chartApplies('A10', A)).toBe(false)
    expect(buildChart('A10', input(FIX, A)).empty?.title).toBe('Shown on the All sites tab')
  })

  it('draws one pie for all years combined and one per year, each site in the same colour and place', () => {
    const m = buildChart('A10', input(FIX, ALL))
    expect(m.empty).toBeNull()
    expect(m.title).toBe('Share of users by site')
    expect(m.seasonText).toBe('All years combined and 2023 to 2024')
    const series = seriesOf(m.option)
    expect(series.map((s) => s.type)).toEqual(['pie', 'pie', 'pie'])
    expect(series.map((s) => s.name)).toEqual(['All years combined', '2023', '2024'])
    const combined = dataOf(series[0])
    expect(combined.map((d) => [d.name, d.value])).toEqual([
      ['Alder', 1000],
      ['Birch', 700],
      ['Cedar', 200],
    ])
    expect(combined[0].share).toBeCloseTo(10 / 19, 12)
    // Cedar has no data in 2023: no slice there, and the others keep their colours.
    expect(dataOf(series[1]).map((d) => d.name)).toEqual(['Alder', 'Birch'])
    for (const s of series) {
      for (const d of dataOf(s)) expect(d.itemStyle.color).toBe(light.series[d.group])
      expect(s.startAngle).toBe(90)
      expect(s.clockwise).toBe(true)
      expect((s.itemStyle as Obj).borderWidth).toBe(2)
      expect((s.itemStyle as Obj).borderColor).toBe(light.surface)
    }
    expect(m.legend).toEqual([
      { name: 'Alder', color: light.series[0], mark: 'bar' },
      { name: 'Birch', color: light.series[1], mark: 'bar' },
      { name: 'Cedar', color: light.series[2], mark: 'bar' },
    ])
    // Titles name each pie and the whole it divides.
    const titles = (m.option as Obj).title as { text: string; subtext: string }[]
    expect(titles.map((t) => [t.text, t.subtext])).toEqual([
      ['All years combined', '1,900 users'],
      ['2023', '900 users'],
      ['2024', '1,000 users'],
    ])
    expect(m.ariaLabel).toBe(
      'Share of users by site, by total users. All years combined: Alder 53%, Birch 37%, Cedar 11%. Largest share in each year: 2023 Alder 67%; 2024 Alder 40%. Use the table view for every value.',
    )
    expect(buildChart('A10', input(FIX, ALL, { metric: 'avg' })).ariaLabel).toMatch(/^Share of users by site, by average users per complete day\. /)
  })

  it('lists each pie’s slices under it, in pie order, with a swatch and the share, and prints nothing on the slices', () => {
    const m = buildChart('A10', input(FIX, ALL))
    const series = seriesOf(m.option)
    for (const s of series) expect((s.label as Obj).show).toBe(false)
    const lists = listsOf(m.option)
    expect(lists).toHaveLength(series.length)
    expect(lists[1].data.map((d) => d.name)).toEqual(['Alder', 'Birch'])
    expect(lists[1].data.map((d) => d.itemStyle.color)).toEqual([light.series[0], light.series[1]])
    expect(lists[1].formatter('Alder')).toBe('{n|Alder}{v|67%}')
    expect(lists[0].formatter('Cedar')).toBe('{n|Cedar}{v|11%}')
    for (const l of lists) {
      expect(l.selectedMode).toBe(false)
      expect(l.orient).toBe('vertical')
    }
    // The list sits under its pie, inside the chart's height.
    const centers = series.map((s) => s.center as number[])
    const radius = (series[0].radius as number[])[1]
    lists.forEach((l, i) => {
      expect(l.top).toBeGreaterThan(centers[i][1] + radius)
      expect(l.top + 3 * 18).toBeLessThanOrEqual(m.height)
    })
  })

  it('shortens long names in a pie’s list and keeps rich-text markup out of them', () => {
    const long = 'North Ridge Trailhead East Connector'
    const x = scope(long, [row(2023, { total: 300, hours: 240, complete: 10, avg: 30 })])
    const y = scope('Odd {name}', [row(2023, { total: 100, hours: 240, complete: 10, avg: 10 })])
    const all = scope(ALL_SITES, [row(2023, { total: 400, hours: 480, complete: 10, avg: 40, sitesActive: 2 })], { isAll: true, sites: [long, 'Odd {name}'] })
    const m = buildChart('A10', input(analysisOf([all, x, y], [2023]), all), { ...SCREEN_FRAME, width: 320 })
    const list = listsOf(m.option)[0]
    expect(list.formatter(long)).toMatch(/^\{n\|North Ridge.*…\}\{v\|75%\}$/)
    expect(list.formatter('Odd {name}')).toBe('{n|Odd (name)}{v|25%}')
  })

  it('cautions where the sites’ coverage differs, and lists sites missing from a pie', () => {
    const m = buildChart('A10', input(FIX, ALL))
    expect(m.cautions).toHaveLength(1)
    expect(m.cautions[0]).toMatch(/^In All years combined, 2023 and 2024, the sites' coverage differs by more than 5 points, so their totals are not like-for-like/)
    expect(m.cautions[0]).toMatch(/“Avg per complete day”/)
    expect(m.notes).toContain('Left out where a site has no data: Cedar (2023).')

    const avg = buildChart('A10', input(FIX, ALL, { metric: 'avg' }))
    expect(avg.title).toBe('Share of users by site')
    expect(avg.definition).toMatch(/average users per complete day/)
    // Cedar never has a complete day, so it is in no average pie.
    expect(avg.notes).toContain('Left out where a site has no complete day: Cedar (All years combined, 2023 and 2024).')
    // Cedar, left out of the average pies, does not count: in 2024 the sites shown (Alder, Birch) both have 100%.
    expect(avg.cautions[0]).toMatch(/^In All years combined and 2023, the coverage of the sites shown differs by more than 5 points, so their averages come from different days/)
    const combined = dataOf(seriesOf(avg.option)[0])
    expect(combined.map((d) => d.name)).toEqual(['Alder', 'Birch'])
    expect(combined[0].value).toBe(50)
    expect(combined[0].share).toBeCloseTo(15 / 28, 12)
    const titles = (avg.option as Obj).title as { subtext: string }[]
    expect(titles[0].subtext).toBe('93.3 users per complete day, site averages added together')
  })

  it('names sites left out of the All-sites totals, and needs two sites with data', () => {
    const D = scope('Dogwood', [row(2023, { total: 50, hours: 240, complete: 10, avg: 5 })])
    const m = buildChart('A10', input(analysisOf([ALL, A, B, C, D], [2023, 2024]), ALL))
    expect(m.notes).toContain('Not in the All-sites totals, so not shown: Dogwood.')

    const one = scope(ALL_SITES, [row(2023, { total: 600, hours: 240, complete: 10, avg: 60, sitesActive: 1 })], { isAll: true, sites: ['Alder'] })
    expect(buildChart('A10', input(analysisOf([one, A], [2023]), one)).empty?.title).toBe('Needs at least two sites')
    const none = scope(ALL_SITES, [], { isAll: true, sites: [] })
    expect(buildChart('A10', input(analysisOf([none], []), none)).empty?.title).toBe('No sites are included in the All-sites totals')
  })

  it('has a specific empty state when no site has a complete day for averages', () => {
    const x = scope('X', [row(2023, { total: 10, hours: 100, complete: 0, avg: null })])
    const y = scope('Y', [row(2023, { total: 30, hours: 100, complete: 0, avg: null })])
    const all = scope(ALL_SITES, [row(2023, { total: 40, hours: 200, complete: 0, avg: null, sitesActive: 2 })], { isAll: true, sites: ['X', 'Y'] })
    const a = analysisOf([all, x, y], [2023])
    expect(buildChart('A10', input(a, all, { metric: 'avg' })).empty).toEqual({
      title: 'No complete days in any year',
      body: 'Averages need days with all 24 hours recorded, and none of the sites has one. Choose Total instead.',
    })
    expect(buildChart('A10', input(a, all)).empty).toBeNull()
  })

  it('draws only the season’s pie when there is a single season', () => {
    const one = scope(ALL_SITES, [ALL.seasonTotals[0]], { isAll: true, sites: ['Alder', 'Birch'], seasonKeys: [2023] })
    const a = analysisOf([one, scope('Alder', [A.seasonTotals[0]]), scope('Birch', [B.seasonTotals[0]])], [2023])
    const m = buildChart('A10', input(a, one))
    expect(seriesOf(m.option).map((s) => s.name)).toEqual(['2023'])
    expect(m.seasonText).toBe('2023')
    const t = buildTable('A10', { analysis: a, scope: one, season: 'all', metric: 'total' })
    expect(t.columns.map((c) => c.label)).toEqual(['Site', '2023: users', '2023: share', '2023: coverage'])
  })

  it('shows the most recent 8 seasons after the combined pie, and says so', () => {
    const keys = Array.from({ length: 10 }, (_, i) => 2015 + i)
    const x = scope('X', keys.map((k) => row(k, { total: 100, hours: 240, complete: 10, avg: 10 })))
    const y = scope('Y', keys.map((k) => row(k, { total: 300, hours: 240, complete: 10, avg: 30 })))
    const all = scope(ALL_SITES, keys.map((k) => row(k, { total: 400, hours: 480, complete: 10, avg: 40, sitesActive: 2 })), { isAll: true, sites: ['X', 'Y'] })
    const a = analysisOf([all, x, y], keys)
    const m = buildChart('A10', input(a, all))
    const names = seriesOf(m.option).map((s) => s.name)
    expect(names).toHaveLength(1 + MAX_CHART_SEASONS)
    expect(names[0]).toBe('All years combined')
    expect(names[1]).toBe('2017')
    // The combined pie still counts every season.
    expect(dataOf(seriesOf(m.option)[0]).map((d) => d.value)).toEqual([1000, 3000])
    expect(m.notes).toContain('Showing the 8 most recent years of 10. The table lists all of them.')
    expect(m.cautions).toEqual([])
    expect(buildTable('A10', { analysis: a, scope: all, season: 'all', metric: 'total' }).columns).toHaveLength(1 + 3 * 11)
  })

  it('folds the smallest sites into a grey “Other” past six parts, the same way in every pie and for both measures', () => {
    const names = ['Ash', 'Beech', 'Cherry', 'Dogwood', 'Elm', 'Fir', 'Gum', 'Hazel']
    const totals = [50, 800, 300, 700, 100, 600, 500, 40]
    const sites = names.map((n, i) => scope(n, [row(2023, { total: totals[i], hours: 240, complete: 10, avg: totals[i] / 10 })]))
    const sum = totals.reduce((a, b) => a + b, 0)
    const all = scope(ALL_SITES, [row(2023, { total: sum, hours: 240 * 8, complete: 10, avg: sum / 10, sitesActive: 8 })], { isAll: true, sites: names })
    const a = analysisOf([all, ...sites], [2023])
    const shares = siteShares(a, all)
    const groups = pieGroups(shares, light)
    expect(groups).toHaveLength(MAX_PIE_PARTS)
    // Top five by users (Beech 800, Dogwood 700, Fir 600, Gum 500, Cherry 300), in alphabetical order, slots 0–4.
    expect(groups.map((g) => g.name)).toEqual(['Beech', 'Cherry', 'Dogwood', 'Fir', 'Gum', 'Other (3 sites)'])
    expect(groups.map((g) => g.color)).toEqual([...light.series.slice(0, 5), light.other])
    expect(pieGroups(shares, dark)[5].color).toBe(dark.other)
    // Other = Ash 50 + Elm 100 + Hazel 40.
    const other = groupFigures(groups[5], shares.periods[0], 'total')!
    expect(other.value).toBe(190)
    expect(other.share).toBeCloseTo(190 / sum, 12)
    const m = buildChart('A10', input(a, all))
    expect(m.notes).toContain('Other: Ash, Elm and Hazel, the sites with the fewest users over all years.')
    expect(m.legend.map((l) => l.name)).toEqual(groups.map((g) => g.name))
    const avg = buildChart('A10', input(a, all, { metric: 'avg' }))
    expect(avg.legend).toEqual(m.legend)
    // The table never folds.
    expect(buildTable('A10', { analysis: a, scope: all, season: 'all', metric: 'total' }).rows.map((r) => r[0])).toEqual([...names, 'All sites'])
  })

  it('keeps six sites unfolded (no slot-6 violet next to slot-0 blue)', () => {
    const names = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6']
    const sites = names.map((n) => scope(n, [row(2023, { total: 100, hours: 240, complete: 10, avg: 10 })]))
    const all = scope(ALL_SITES, [row(2023, { total: 600, hours: 240 * 6, complete: 10, avg: 60, sitesActive: 6 })], { isAll: true, sites: names })
    const groups = pieGroups(siteShares(analysisOf([all, ...sites], [2023]), all), light)
    expect(groups.map((g) => g.name)).toEqual(names)
    expect(groups.some((g) => g.other)).toBe(false)
  })

  it('tooltips give the share, the value and the coverage', () => {
    const m = buildChart('A10', input(FIX, ALL))
    const tip = ((m.option as Obj).tooltip as { trigger: string; formatter: (p: unknown) => string })
    expect(tip.trigger).toBe('item')
    const html = tip.formatter({ seriesIndex: 2, dataIndex: 2, data: { group: 2 } })
    expect(html).toContain('Cedar')
    expect(html).toContain('20.0%')
    expect(html).toContain('of All sites')
    expect(html).toContain('200')
    expect(html).toContain('Coverage 83.3% · 0 complete days of 10')
    expect(tip.formatter({ seriesIndex: 9, dataIndex: 0, data: { group: 0 } })).toBe('')
  })
})

describe('A10 layout', () => {
  const heads = (n: number, title = '2024–25', sub = '12,345 users') => Array.from({ length: n }, () => ({ title, sub }))

  it('fits as many columns as the width allows on screen and centres a short last row', () => {
    const narrow = pieLayout(heads(4), 3, { ...SCREEN_FRAME, width: 360 })
    expect(narrow.cols).toBe(2)
    expect(narrow.rows).toBe(2)
    const wide = pieLayout(heads(5), 3, { ...SCREEN_FRAME, width: 1100 })
    expect(wide.cols).toBe(5)
    const three = pieLayout(heads(3), 3, { ...SCREEN_FRAME, width: 400 })
    expect(three.cols).toBe(2)
    // The third pie sits alone in the second row, centred.
    expect(three.cells[2].cx).toBeCloseTo(200, 6)
    for (const l of [narrow, wide, three]) {
      for (const c of l.cells) {
        expect(c.cx - c.r).toBeGreaterThanOrEqual(0)
        expect(c.ly).toBeGreaterThan(c.cy + c.r)
        expect(c.ly + 3 * l.listLine).toBeLessThanOrEqual(l.height)
        expect(c.lx).toBeGreaterThanOrEqual(0)
      }
    }
  })

  it('puts each list beside its pie on a phone, one pie per row', () => {
    const l = pieLayout(heads(5), 4, { ...SCREEN_FRAME, width: 277 })
    expect(l.cols).toBe(1)
    expect(l.rows).toBe(5)
    for (const c of l.cells) {
      expect(c.cx - c.r).toBeGreaterThanOrEqual(0)
      expect(c.lx).toBeGreaterThan(c.cx + c.r)
      expect(c.lx + c.lw).toBeLessThanOrEqual(277)
      // Room for a name like "Nordic Loop" and its share.
      expect(c.lw).toBeGreaterThanOrEqual(110)
      expect(c.ly + 4 * l.listLine).toBeLessThanOrEqual(l.height)
    }
    // Far shorter than stacking each list under its pie.
    expect(l.height).toBeLessThan(1100)
  })

  it('grows the title block when titles wrap, so text never runs into its pie', () => {
    const short = pieLayout(heads(4), 3, { ...SCREEN_FRAME, width: 360 })
    const long = pieLayout(heads(4, '2024–25 (in progress, 45%)', '412.5 users per complete day, site averages added together'), 3, { ...SCREEN_FRAME, width: 360 })
    expect(long.cells[0].cy - long.cells[0].r - long.cells[0].ty).toBeGreaterThan(short.cells[0].cy - short.cells[0].r - short.cells[0].ty)
    expect(wrappedLines('412.5 per complete day, sites summed', 11, false, 168)).toBe(2)
    expect(wrappedLines('412.5 users per complete day, site averages added together', 11, false, 168)).toBe(3)
    expect(wrappedLines('2023', 13, true, 168)).toBe(1)
  })

  it('keeps every pie inside the export image', () => {
    const frame: Frame = { export: true, font: 16, top: 150, bottom: 160, side: 48, width: 1600, height: 900 }
    for (const n of [1, 2, 4, 9]) {
      const l = pieLayout(heads(n), 6, frame)
      for (const c of l.cells) {
        expect(c.cx - c.r).toBeGreaterThanOrEqual(frame.side)
        expect(c.cx + c.r).toBeLessThanOrEqual(1600 - frame.side)
        expect(c.ty).toBeGreaterThanOrEqual(frame.top)
        // Pie, then its six-row list, all above the footnote.
        expect(c.ly).toBeGreaterThan(c.cy + c.r)
        expect(c.ly + 6 * l.listLine).toBeLessThanOrEqual(900 - frame.bottom)
      }
    }
  })
})

describe('A10 table', () => {
  it('lists every site with its users, share and coverage per period, then the All-sites total', () => {
    const t = buildTable('A10', { analysis: FIX, scope: ALL, season: 'all', metric: 'total' })
    expect(t.caption).toBe('Share of users by site — All sites, All years combined and 2023 to 2024')
    expect(t.columns.map((c) => c.label)).toEqual([
      'Site',
      'All years combined: users',
      'All years combined: share',
      'All years combined: coverage',
      '2023: users',
      '2023: share',
      '2023: coverage',
      '2024: users',
      '2024: share',
      '2024: coverage',
    ])
    expect(t.rows[0]).toEqual(['Alder', 1000, 1000 / 1900, 1, 600, 600 / 900, 1, 400, 0.4, 1])
    expect(t.rows[2]).toEqual(['Cedar', 200, 200 / 1900, 200 / 480, null, null, null, 200, 0.2, 200 / 240])
    expect(t.rows[3]).toEqual(['All sites', 1900, 1, 1040 / 1200, 900, 1, 360 / 480, 1000, 1, 680 / 720])
    // CSV: shares as percent numbers under a "(%)" header.
    const csv = tableToCsv(t)
    expect(csv.split('\r\n')[0]).toContain('2023: share (%)')
    expect(Number(csv.split('\r\n')[1].split(',')[5])).toBeCloseTo((600 / 900) * 100, 5)
  })

  it('lists averages, shares of the summed averages and complete days for the average view', () => {
    const t = buildTable('A10', { analysis: FIX, scope: ALL, season: 'all', metric: 'avg' })
    expect(t.caption).toMatch(/^Share of users by site \(average per complete day\) — All sites/)
    expect(t.columns[1].label).toBe('All years combined: average per complete day')
    expect(t.columns[3].label).toBe('All years combined: complete days')
    // Cedar has data but no complete day: no average or share, and its 0 complete days are shown (as in the sheet).
    expect(t.rows[2]).toEqual(['Cedar', null, null, 0, null, null, null, null, null, 0])
    expect(t.rows[3][0]).toBe('Site averages added together')
    expect(t.rows[3].slice(4, 7)).toEqual([110, 1, null])
  })

  it('is empty on a site’s tab', () => {
    expect(buildTable('A10', { analysis: FIX, scope: A, season: 'all', metric: 'total' }).rows).toEqual([])
  })
})

describe('A10 on the synthetic sample', () => {
  let winter: AnalysisResult
  let calendar: AnalysisResult
  beforeAll(async () => {
    const enc = new TextEncoder()
    const files = await Promise.all(
      generateSampleFiles().map((f) => parseFile({ name: f.name, bytes: enc.encode(f.text), addedAt: '2026-12-06T10:00:00' })),
    )
    const at = (season: SeasonConfig) => {
      const config = setSeason(defaultConfig(), season)
      return analyze(processData(files, config), config)
    }
    winter = at({ preset: 'winter', ...SEASON_PRESETS.winter, weekStart: 'season' })
    calendar = at(CALENDAR)
  })

  it('gives each site its own season total, and slices that add up to the All-sites total', () => {
    for (const a of [winter, calendar]) {
      const all = a.scopes[0]
      const s = siteShares(a, all)
      expect(s.sites).toEqual(all.sites)
      for (const p of s.periods.slice(1)) {
        expect(p.total).toBeCloseTo(all.seasonTotals.find((r) => r.seasonKey === p.seasonKey)!.total, 6)
        s.sites.forEach((site, i) => {
          const own = a.scopes.find((x) => x.scope === site)!.seasonTotals.find((r) => r.seasonKey === p.seasonKey)
          expect(p.cells[i]?.total ?? null).toBe(own?.total ?? null)
          expect(p.cells[i]?.avg ?? null).toBe(own?.avgPerCompleteDay ?? null)
        })
        const shareSum = p.cells.reduce((acc, c) => acc + (c?.totalShare ?? 0), 0)
        expect(shareSum).toBeCloseTo(1, 12)
      }
      const combined = s.periods[0]
      expect(combined.total).toBeCloseTo(all.seasonTotals.reduce((acc, r) => acc + r.total, 0), 6)
      expect(combined.cells.reduce((acc, c) => acc + (c?.avgShare ?? 0), 0)).toBeCloseTo(1, 12)
    }
  })

  it('builds a chart in both themes and for both measures, with a legend naming every site', () => {
    for (const a of [winter, calendar]) {
      for (const theme of [light, dark]) {
        for (const metric of ['total', 'avg'] as const) {
          const m = buildChart('A10', input(a, a.scopes[0], { theme, metric }))
          expect(m.empty).toBeNull()
          expect(m.legend.map((l) => l.name)).toEqual(a.scopes[0].sites)
          expect(seriesOf(m.option).length).toBe(1 + a.scopes[0].seasonKeys.length)
        }
      }
    }
    // The pies of the sample: Ridge Trial (the misspelt name) only has data in the last season.
    const pies = sharePies(winter, winter.scopes[0], siteShares(winter, winter.scopes[0])).pies
    expect(pies.map((p) => p.title)).toEqual(['All seasons combined', '2022–23', '2023–24', '2024–25'])
  })
})

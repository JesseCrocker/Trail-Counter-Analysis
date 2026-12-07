/**
 * Chart option builders (src/charts/options/**): the data-viz non-negotiables (one value axis, thin marks, tooltips,
 * season colours by key, legends for ≥ 2 series), the 8-season cap, gaps as null, preset wording, specific empty
 * states. Real analyses come from the synthetic sample (src/lib/sample.ts) run through the pipeline; edge cases use
 * small hand-made ScopeAnalysis objects.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { buildChart } from '../../src/charts/options/index'
import { dailyLines, positionInSeason } from '../../src/charts/options/daily'
import { escapeHtml, withAlpha } from '../../src/charts/options/common'
import { niceMax } from '../../src/charts/options/heatmap'
import { changeAxisRange, lflState, type AxisNeed } from '../../src/charts/options/seasonChange'
import { capSeasons, MAX_CHART_SEASONS, scopeSeasons, seasonDisplay } from '../../src/charts/options/seasons'
import { weekSlots, weeklyLines } from '../../src/charts/options/weekly'
import { CHART_IDS, chartApplies, SCREEN_FRAME, type ChartId, type ChartInput, type Frame } from '../../src/charts/options/types'
import { CHART_THEMES, seasonColor } from '../../src/charts/theme'
import { analyze, LFL_MIN_FULL_DAYS } from '../../src/lib/analyze'
import { defaultConfig, SEASON_PRESETS, setSeason } from '../../src/lib/config'
import { parseFile } from '../../src/lib/parse'
import { processData } from '../../src/lib/process'
import { generateSampleFiles } from '../../src/lib/sample'
import { dayPositions, seasonInfo } from '../../src/lib/season'
import { makeMs } from '../../src/lib/time'
import type {
  AnalysisResult,
  DailyRow,
  MonthlyRow,
  ParsedFile,
  WeeklyRow,
  ProjectConfig,
  ScopeAnalysis,
  SeasonChangeRow,
  SeasonConfig,
  SeasonTotalRow,
} from '../../src/lib/types'

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

type Obj = Record<string, unknown>
const light = CHART_THEMES.light
const dark = CHART_THEMES.dark

const WINTER: SeasonConfig = { preset: 'winter', ...SEASON_PRESETS.winter, weekStart: 'season' }
const CALENDAR: SeasonConfig = { preset: 'calendar', ...SEASON_PRESETS.calendar, weekStart: 'season' }

let files: ParsedFile[]
let calendar: AnalysisResult
let winter: AnalysisResult

function analysisFor(season: SeasonConfig, base: ProjectConfig = defaultConfig()): AnalysisResult {
  const config = setSeason(base, season)
  return analyze(processData(files, config), config)
}

beforeAll(async () => {
  const enc = new TextEncoder()
  files = await Promise.all(
    generateSampleFiles().map((f) => parseFile({ name: f.name, bytes: enc.encode(f.text), addedAt: '2026-12-06T10:00:00' })),
  )
  calendar = analysisFor(CALENDAR)
  winter = analysisFor(WINTER)
})

function input(analysis: AnalysisResult, scope: ScopeAnalysis, extra: Partial<ChartInput> = {}): ChartInput {
  return { analysis, scope, season: 'all', metric: 'total', theme: light, ...extra }
}

function opt(o: unknown): Obj {
  return o as Obj
}

function seriesOf(o: unknown): Obj[] {
  return (opt(o).series as Obj[]) ?? []
}

/** A season-total row with sensible defaults. */
function totals(key: number, over: Partial<SeasonTotalRow> = {}): SeasonTotalRow {
  return {
    seasonKey: key,
    label: String(key),
    status: 'complete',
    total: 1000 + key,
    hoursCovered: 24 * 365,
    coverage: 1,
    avgPerCompleteDay: 3,
    avgMethod: 'direct',
    daysInWindow: 365,
    daysWithData: 365,
    completeDays: 365,
    partial: false,
    ...over,
  }
}

/** A minimal site scope with the given seasons (calendar windows). */
function fakeScope(keys: number[], over: Partial<ScopeAnalysis> = {}): ScopeAnalysis {
  return {
    scope: 'Test Trail',
    label: 'Test Trail',
    isAll: false,
    sites: ['Test Trail'],
    sitesWithoutHourly: [],
    seasonKeys: keys,
    hasHourly: true,
    firstDay: keys.length ? makeMs(keys[0], 1, 1) : null,
    lastDay: keys.length ? makeMs(keys[keys.length - 1], 12, 31) : null,
    hourOfDay: {},
    dayOfWeek: {},
    heatmap: {},
    daily: [],
    weekly: [],
    monthly: [],
    seasonTotals: keys.map((k) => totals(k)),
    seasonChange: [],
    coverage: [],
    notes: [],
    ...over,
  }
}

function fakeAnalysis(keys: number[], season: SeasonConfig = CALENDAR, scopes: ScopeAnalysis[] = []): AnalysisResult {
  return {
    season,
    periodNoun: season.preset === 'calendar' ? 'Year' : 'Season',
    seasons: keys.map((k) => seasonInfo(k, season)),
    positions: dayPositions(season),
    monthOrder: season.preset === 'winter' ? [11, 12, 1, 2, 3, 4, 5] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    scopes,
    outsideSeason: [],
    timelines: [],
    lastDataDay: null,
  }
}

/* ------------------------------------------------------------------ */
/* Non-negotiables over every chart of the sample                      */
/* ------------------------------------------------------------------ */

describe('every chart of the synthetic sample', () => {
  const cases = (): [string, AnalysisResult][] => [
    ['calendar', calendar],
    ['winter', winter],
  ]

  it('has one value axis, a tooltip with a formatter, UTC time and thin marks', () => {
    let drawn = 0
    for (const [, a] of cases()) {
      for (const scope of a.scopes) {
        for (const id of CHART_IDS) {
          for (const metric of ['total', 'avg'] as const) {
            const m = buildChart(id, input(a, scope, { metric }))
            expect(m.title.length).toBeGreaterThan(0)
            expect(m.definition.length).toBeGreaterThan(0)
            if (m.empty) {
              expect(m.option).toBeNull()
              continue
            }
            drawn++
            const o = opt(m.option)
            expect(Array.isArray(o.yAxis)).toBe(false)
            expect(o.useUTC).toBe(true)
            const tip = o.tooltip as Obj
            expect(tip.show).toBe(true)
            expect(typeof tip.formatter).toBe('function')
            for (const s of seriesOf(o)) {
              if (s.type === 'bar') expect(s.barMaxWidth as number).toBeLessThanOrEqual(24)
              if (s.type === 'line') expect((s.lineStyle as Obj).width).toBe(2)
            }
            // Grid and axis rules are solid hairlines.
            const y = o.yAxis as Obj | undefined
            if (y?.type === 'value') expect((y.splitLine as Obj).lineStyle).toMatchObject({ width: 1, type: 'solid', color: light.grid })
          }
        }
      }
    }
    expect(drawn).toBeGreaterThan(60)
  })

  it('colours each season by its key (slot = key mod 8), in both themes', () => {
    for (const theme of [light, dark]) {
      for (const [, a] of cases()) {
        const scope = a.scopes[0]
        const seasons = scopeSeasons(a, scope)
        for (const id of ['A3', 'A4', 'A5'] as ChartId[]) {
          const m = buildChart(id, input(a, scope, { theme }))
          const series = seriesOf(m.option)
          expect(series.map((s) => s.name)).toEqual(seasons.map((s) => s.display))
          series.forEach((s, i) => {
            const c = s.type === 'line' ? (s.lineStyle as Obj).color : (s.itemStyle as Obj).color
            expect(c).toBe(seasonColor(theme, seasons[i].key))
          })
          // ≥ 2 series → a legend naming every season, with a mark that mirrors the series.
          expect(m.legend.filter((l) => l.mark === (id === 'A5' ? 'bar' : 'line')).map((l) => l.name)).toEqual(seasons.map((s) => s.display))
        }
      }
    }
  })

  it('runs every tooltip formatter without throwing', () => {
    for (const scope of calendar.scopes) {
      for (const id of CHART_IDS) {
        const m = buildChart(id, input(calendar, scope))
        if (!m.option) continue
        const tip = (opt(m.option).tooltip as Obj).formatter as (p: unknown) => string
        const series = seriesOf(m.option)
        const params =
          id === 'A8'
            ? { value: [9, 5, 1], seriesIndex: 0, dataIndex: 0 }
            : series.map((s, i) => ({ seriesIndex: i, dataIndex: 2, seriesName: s.name, axisValue: id === 'A3' ? 'Jan 3' : undefined, value: [2, 1] }))
        const html = tip(params)
        expect(typeof html).toBe('string')
      }
    }
  })

  it('follows the preset wording (Year vs Season)', () => {
    const t = (a: AnalysisResult, id: ChartId) => buildChart(id, input(a, a.scopes[0])).title
    expect(t(calendar, 'A3')).toBe('Users per day of year')
    expect(t(calendar, 'A6')).toBe('Total user days per year')
    expect(t(calendar, 'A7')).toBe('Year-to-year change')
    expect(t(winter, 'A3')).toBe('Users per day of season')
    expect(t(winter, 'A6')).toBe('Total user days per season')
    expect(t(winter, 'A7')).toBe('Season-to-season change')
    expect(buildChart('A1', input(winter, winter.scopes[0])).seasonText).toBe('All seasons combined')
    expect(buildChart('A1', input(calendar, calendar.scopes[0])).seasonText).toBe('All years combined')
  })

  it('labels season status wherever the season label appears', () => {
    const scope = calendar.scopes[0]
    const legend = buildChart('A3', input(calendar, scope)).legend.map((l) => l.name)
    expect(legend).toContain('2023')
    expect(legend).toContain('2025 (in progress, 42%)')
    expect(seasonDisplay('2022', { status: 'partial', coverage: 0.167 })).toBe('2022 (partial, 17%)')
  })

  it('A1 and A2 put one selective label on the largest column', () => {
    for (const id of ['A1', 'A2'] as ChartId[]) {
      const data = seriesOf(buildChart(id, input(winter, winter.scopes[1])).option)[0].data as Obj[]
      expect(data.filter((d) => d.label).length).toBe(1)
    }
  })

  it('flags All-sites averages that are sums of per-site averages', () => {
    const all = calendar.scopes[0]
    expect(all.dayOfWeek.all.method).toBe('sum-of-site-averages')
    const m = buildChart('A2', input(calendar, all))
    expect(m.cautions.join(' ')).toMatch(/Estimated: sites cover different periods/)
  })
})

/* ------------------------------------------------------------------ */
/* A3 daily: alignment and gaps                                        */
/* ------------------------------------------------------------------ */

describe('A3 users per day', () => {
  it('skips Feb 29 in non-leap seasons and keeps it in leap seasons', () => {
    const feb29 = { month: 2, day: 29 }
    expect(positionInSeason(feb29, seasonInfo(2023, WINTER), WINTER)).toBe(true) // Feb 2024
    expect(positionInSeason(feb29, seasonInfo(2022, WINTER), WINTER)).toBe(false) // Feb 2023
    expect(positionInSeason(feb29, seasonInfo(2024, CALENDAR), CALENDAR)).toBe(true)
    expect(positionInSeason(feb29, seasonInfo(2025, CALENDAR), CALENDAR)).toBe(false)
  })

  it('gives missing days null (a gap, never 0) and partial days hollow markers', () => {
    const key = 2023
    const positions = dayPositions(CALENDAR)
    const day = (m: number, d: number, over: Partial<DailyRow> = {}): DailyRow => ({
      date: makeMs(key, m, d),
      seasonKey: key,
      position: `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      value: 10,
      hoursCovered: 24,
      complete: true,
      ...over,
    })
    const daily = [day(1, 1), day(1, 2), day(1, 4, { hoursCovered: 18, complete: false, value: 7 }), day(1, 5), day(1, 7)]
    const scope = fakeScope([key], { daily })
    const shown = scopeSeasons(fakeAnalysis([key]), scope)
    const [line] = dailyLines(light, positions, daily, shown, CALENDAR)
    const pts = line.data as (unknown[] | Obj)[]
    // 365 real days in 2023 (no Feb 29).
    expect(pts.length).toBe(365)
    expect(pts[2]).toEqual([2, null]) // Jan 3 missing
    const jan4 = pts[3] as Obj
    expect(jan4.value).toEqual([3, 7])
    expect(jan4.itemStyle).toMatchObject({ color: light.surface, borderColor: seasonColor(light, key), borderWidth: 2 })
    expect((pts[0] as Obj).symbol).toBe('none')
    // Jan 7 has no neighbours with data: a filled marker keeps it visible.
    expect((pts[6] as Obj).itemStyle).toMatchObject({ color: seasonColor(light, key), borderColor: light.surface })
    expect(pts.some((p) => !Array.isArray(p) && (p.value as number[])[1] === 0)).toBe(false)
  })
})

/* ------------------------------------------------------------------ */
/* Season cap                                                          */
/* ------------------------------------------------------------------ */

describe('8-season cap', () => {
  const keys = [2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023]
  const monthly: MonthlyRow[] = keys.map((k) => ({
    seasonKey: k,
    month: 1,
    order: 0,
    value: k,
    avgPerCompleteDay: 1,
    avgMethod: 'direct',
    daysInWindow: 31,
    daysWithData: 31,
    completeDays: 31,
    partial: false,
  }))

  it('caps the shown seasons to the most recent 8 and says so', () => {
    expect(capSeasons(keys)).toEqual({ shown: keys.slice(-8), capped: true, total: 10 })
    const scope = fakeScope(keys, { monthly })
    const a = fakeAnalysis(keys, CALENDAR, [scope])
    for (const id of ['A5', 'A6'] as ChartId[]) {
      const m = buildChart(id, input(a, scope))
      expect(m.notes.join(' ')).toMatch(/Showing the 8 most recent years of 10/)
    }
    const series = seriesOf(buildChart('A5', input(a, scope)).option)
    expect(series.length).toBe(MAX_CHART_SEASONS)
    expect(series.map((s) => s.name)).toEqual(keys.slice(-8).map(String))
    const a6 = seriesOf(buildChart('A6', input(a, scope)).option)[0].data as Obj[]
    expect(a6.length).toBe(8)
    // Colours never cycle: 2014 and 2022 share slot 6, but only one of them is ever shown.
    const colours = series.map((s) => (s.itemStyle as Obj).color)
    expect(new Set(colours).size).toBe(8)
  })
})

/* ------------------------------------------------------------------ */
/* A4 weeks                                                            */
/* ------------------------------------------------------------------ */

describe('A4 week labels', () => {
  it('labels season weeks by their start date in the first season shown', () => {
    const shown = scopeSeasons(winter, winter.scopes[0])
    const slots = weekSlots(shown, 'season')
    expect(slots[0].label).toBe('Wk of Nov 1')
    expect(slots[1].label).toBe('Wk of Nov 8')
    expect(slots.length).toBe(Math.ceil(213 / 7))
  })

  it('labels ISO weeks by number and keeps a leading W52 apart from the closing W52', () => {
    const a = fakeAnalysis([2023], { ...CALENDAR, weekStart: 'iso' })
    const shown = scopeSeasons(a, fakeScope([2023]))
    const slots = weekSlots(shown, 'iso')
    // Jan 1 2023 is a Sunday in ISO week 52 of 2022: its own key, a row label of its own, the short label on the axis.
    expect(slots[0]).toEqual({ key: '-1:52', label: 'W52 (previous year)', axis: 'W52' })
    expect(slots[1].label).toBe('W1')
    expect(slots[slots.length - 1]).toEqual({ key: '0:52', label: 'W52', axis: 'W52' })
    const winterIso = weekSlots(scopeSeasons(fakeAnalysis([2023], { ...WINTER, weekStart: 'iso' }), fakeScope([2023])), 'iso')
    expect(winterIso[0].label).toBe('W44')
    expect(winterIso.map((s) => s.label)).toContain('W1')
  })

  it('gives every ISO week its own row label, like the spreadsheet (W52 / W1 at both ends of a year)', () => {
    // 2023 starts in 2022-W52; 2024 ends in 2025-W01 (Dec 30–31). Across both, W52 and W1 each occur twice.
    const a = fakeAnalysis([2023, 2024], { ...CALENDAR, weekStart: 'iso' })
    const slots = weekSlots(scopeSeasons(a, fakeScope([2023, 2024])), 'iso')
    const labels = slots.map((s) => s.label)
    expect(new Set(labels).size).toBe(labels.length)
    expect(labels[0]).toBe('W52 (previous year)')
    expect(labels.slice(-2)).toEqual(['W52', 'W1 (next year)'])
    expect(slots.filter((s) => s.axis === 'W1').map((s) => s.label)).toEqual(['W1', 'W1 (next year)'])
  })

  it('keeps the short week number on the axis and the unique label in the tooltip header', () => {
    const iso = analysisFor({ ...CALENDAR, weekStart: 'iso' })
    const scope = iso.scopes[0]
    const o = opt(buildChart('A4', input(iso, scope)).option)
    const axis = (o.xAxis as Obj).data as string[]
    expect(axis[0]).toBe('W52')
    expect(axis.filter((l) => l === 'W52').length).toBe(2)
    const tip = (o.tooltip as Obj).formatter as (p: unknown) => string
    expect(tip(seriesOf(o).map((sr, i) => ({ seriesIndex: i, dataIndex: 0, seriesName: sr.name, value: [0, 1] })))).toContain('W52 (previous year)')
  })

  it('marks partial weeks hollow, leaves gaps for weeks without data, and keeps isolated weeks visible', () => {
    const key = 2023
    const week = (order: number, over: Partial<WeeklyRow> = {}): WeeklyRow => ({
      seasonKey: key,
      week: order + 1,
      weekYear: key,
      start: makeMs(key, 1, 1 + 7 * order),
      end: makeMs(key, 1, 7 + 7 * order),
      order,
      value: 70,
      avgPerCompleteDay: 10,
      avgMethod: 'direct',
      daysInWindow: 7,
      daysWithData: 7,
      completeDays: 7,
      partial: false,
      ...over,
    })
    const weekly = [week(0), week(1, { partial: true, completeDays: 5, value: 50 }), week(3)]
    const scope = fakeScope([key], { weekly })
    const shown = scopeSeasons(fakeAnalysis([key]), scope)
    const slots = weekSlots(shown, 'season')
    const [line] = weeklyLines(light, weekly, shown, slots, 'season', 'total')
    const d = line.data as (unknown[] | Obj)[]
    expect((d[0] as Obj).symbol).toBe('none')
    expect((d[1] as Obj).itemStyle).toMatchObject({ color: light.surface, borderColor: seasonColor(light, key) })
    expect(d[2]).toEqual([2, null])
    expect((d[3] as Obj).itemStyle).toMatchObject({ color: seasonColor(light, key), borderColor: light.surface })
    expect(d.length).toBe(53) // 365 days → 53 season weeks, the last one a single day
  })

  it('offers Total and Avg per complete day with matching axis names', () => {
    const scope = winter.scopes[1]
    const total = opt(buildChart('A4', input(winter, scope)).option)
    const avg = opt(buildChart('A4', input(winter, scope, { metric: 'avg' })).option)
    expect((total.yAxis as Obj).name).toBe('Users per week')
    expect((avg.yAxis as Obj).name).toBe('Average users per complete day')
  })
})

/* ------------------------------------------------------------------ */
/* A5, A6: partial periods                                             */
/* ------------------------------------------------------------------ */

describe('partial periods', () => {
  it('A5 draws partial months lighter and hatched', () => {
    const scope = fakeScope([2023], {
      monthly: [
        { seasonKey: 2023, month: 1, order: 0, value: 100, avgPerCompleteDay: 4, avgMethod: 'direct', daysInWindow: 31, daysWithData: 31, completeDays: 31, partial: false },
        { seasonKey: 2023, month: 2, order: 1, value: 50, avgPerCompleteDay: 4, avgMethod: 'direct', daysInWindow: 28, daysWithData: 20, completeDays: 18, partial: true },
      ],
    })
    const m = buildChart('A5', input(fakeAnalysis([2023], CALENDAR, [scope]), scope))
    const data = seriesOf(m.option)[0].data as (Obj | null)[]
    const color = seasonColor(light, 2023)
    expect((data[0] as Obj).itemStyle).toMatchObject({ color, borderRadius: [4, 4, 0, 0] })
    expect((data[1] as Obj).itemStyle).toMatchObject({ color: withAlpha(color, 0.4) })
    expect(((data[1] as Obj).itemStyle as Obj).decal).toBeTruthy()
    expect(data[2]).toBeNull() // March: no row → no column, not zero
    expect(m.legend.some((l) => l.mark === 'hatched')).toBe(true)
  })

  it('A6 carries a coverage label and hatches seasons that are not complete', () => {
    const scope = fakeScope([2023, 2024], { seasonTotals: [totals(2023), totals(2024, { status: 'in-progress', coverage: 0.45 })] })
    const m = buildChart('A6', input(fakeAnalysis([2023, 2024], CALENDAR, [scope]), scope))
    const data = seriesOf(m.option)[0].data as Obj[]
    const fmt = (d: Obj) => ((d.label as Obj).formatter as () => string)()
    expect(fmt(data[0])).toBe('100%')
    expect(fmt(data[1])).toBe('45%')
    expect((data[0].itemStyle as Obj).decal).toBeUndefined()
    expect((data[1].itemStyle as Obj).decal).toBeTruthy()
    expect(m.notes[0]).toMatch(/counter passes/)
    const axis = opt(m.option).xAxis as Obj
    expect(((axis.axisLabel as Obj).formatter as (v: string, i: number) => string)('2024', 1)).toBe('2024\nin progress')
  })
})

/* ------------------------------------------------------------------ */
/* A7 change                                                           */
/* ------------------------------------------------------------------ */

describe('A7 change', () => {
  const change = (key: number, over: Partial<SeasonChangeRow>): SeasonChangeRow => ({
    seasonKey: key,
    prevSeasonKey: key - 1,
    total: 110,
    prevTotal: 100,
    change: 10,
    changePct: 0.1,
    coverage: 1,
    prevCoverage: 1,
    rawComparable: true,
    lflDays: 300,
    lflFullDayEquivalents: 300,
    lflTotal: 105,
    lflPrevTotal: 100,
    lflChange: 5,
    lflChangePct: 0.05,
    lflSufficient: true,
    ...over,
  })

  it('states why a pair has no like-for-like value', () => {
    expect(lflState(change(2023, { lflFullDayEquivalents: 0, lflSufficient: false }))).toBe('No overlapping period to compare')
    expect(lflState(change(2023, { lflFullDayEquivalents: 12.6, lflSufficient: false }))).toBe('Not enough overlap (12 days)')
    expect(lflState(change(2023, {}))).toBeNull()
  })

  it('draws diverging columns and the raw marker only for comparable pairs', () => {
    const keys = [2020, 2021, 2022, 2023]
    const scope = fakeScope(keys, {
      seasonChange: [
        change(2021, { lflChangePct: -0.2 }),
        change(2022, { rawComparable: false, lflFullDayEquivalents: 10, lflSufficient: false }),
        change(2023, { lflChangePct: 0.3 }),
      ],
    })
    const m = buildChart('A7', input(fakeAnalysis(keys, CALENDAR, [scope]), scope))
    const [bars, raw] = seriesOf(m.option)
    const d = bars.data as Obj[]
    expect(d[0].value).toBeCloseTo(-20)
    expect(d[0].itemStyle).toMatchObject({ color: light.divergingNeg, borderRadius: [0, 0, 4, 4] })
    expect(d[1].value).toBe(0)
    expect(((d[1].label as Obj).formatter as () => string)()).toBe('Not enough overlap (10 days)')
    expect(d[2].itemStyle).toMatchObject({ color: light.divergingPos, borderRadius: [4, 4, 0, 0] })
    expect(raw.type).toBe('scatter')
    expect(raw.data).toEqual([
      [0, 10],
      [1, null],
      [2, 10],
    ])
    expect(m.legend.map((l) => l.name)).toEqual(['Increase', 'Decrease', 'Raw change (full year totals)'])
    expect(Array.isArray(opt(m.option).yAxis)).toBe(false)
  })

  it('is an empty state, not blank axes, when no pair has a column or a raw marker', () => {
    // The real sample under the calendar preset: 2025 vs 2024 with no overlap and partial years.
    const none = change(2025, { lflFullDayEquivalents: 0, lflDays: 0, lflSufficient: false, lflChangePct: null, rawComparable: false, changePct: 19.685 })
    const scope = fakeScope([2024, 2025], { seasonChange: [none] })
    const m = buildChart('A7', input(fakeAnalysis([2024, 2025], CALENDAR, [scope]), scope))
    expect(m.option).toBeNull()
    expect(m.empty?.title).toBe('No overlapping period to compare')
    expect(m.empty?.body).toContain('2025 vs 2024: no dates were recorded in both years.')
    expect(m.empty?.body).toContain('at least 90% coverage')
    expect(m.empty?.body).not.toMatch(/%\s*\(|\+\d/)
    expect(m.ariaLabel).toBe('Year-to-year change: No overlapping period to compare')
    // Mixed reasons: a general title, every pair explained (with the like-for-like threshold from the engine).
    const short = change(2024, { lflFullDayEquivalents: 12.4, lflSufficient: false, rawComparable: false })
    const mixed = fakeScope([2023, 2024, 2025], { seasonChange: [short, none] })
    const e = buildChart('A7', input(fakeAnalysis([2023, 2024, 2025], CALENDAR, [mixed]), mixed)).empty
    expect(e?.title).toBe('No two years can be compared')
    expect(e?.body).toContain(`2024 vs 2023: only 12 full days were recorded in both years (at least ${LFL_MIN_FULL_DAYS} are needed).`)
    expect(e?.body).toContain('2025 vs 2024: no dates were recorded in both years.')
    // A comparable raw change alone is still worth drawing.
    const rawOnly = fakeScope([2024, 2025], { seasonChange: [{ ...none, rawComparable: true, changePct: 0.1 }] })
    expect(buildChart('A7', input(fakeAnalysis([2024, 2025], CALENDAR, [rawOnly]), rawOnly)).empty).toBeNull()
  })

  it('names the reason in the tooltip instead of a raw change that is not comparable', () => {
    const keys = [2023, 2024]
    const tipFor = (row: SeasonChangeRow) => {
      const scope = fakeScope(keys, { seasonChange: [row] })
      const o = opt(buildChart('A7', input(fakeAnalysis(keys, CALENDAR, [scope]), scope)).option)
      return ((o.tooltip as Obj).formatter as (p: unknown) => string)([{ seriesIndex: 0, dataIndex: 0 }])
    }
    const partial = tipFor(change(2024, { rawComparable: false, changePct: 19.685, prevCoverage: 0.01, coverage: 0.22 }))
    expect(partial).toContain('Not comparable: partial year')
    expect(partial).not.toContain('+1968.5%')
    expect(partial).toContain('coverage 1% → 22%')
    expect(partial).toContain('+5.0%') // the like-for-like value is still the headline
    expect(tipFor(change(2024, {}))).toContain('+10.0%')
  })

  it('keeps room inside the plot for every column label, so a decrease label never covers the season names', () => {
    // The reported case: the label under −61.8% was drawn over "2023–24 vs 2022–23" because the axis stopped at −62%.
    const keys = [2020, 2021, 2022, 2023, 2024]
    const scope = fakeScope(keys, {
      seasonChange: [
        change(2021, { lflFullDayEquivalents: 23, lflSufficient: false, rawComparable: false }),
        change(2022, { lflChangePct: -0.456, rawComparable: false }),
        change(2023, { lflChangePct: -0.618, rawComparable: false }),
        change(2024, { lflChangePct: 0.85, rawComparable: false }),
      ],
    })
    for (const frame of [SCREEN_FRAME, { export: true, font: 16, top: 140, bottom: 100, side: 48 }]) {
      const o = opt(buildChart('A7', input(fakeAnalysis(keys, CALENDAR, [scope]), scope), frame).option)
      const y = o.yAxis as Obj
      expect(y).toMatchObject({ min: -90, max: 120, interval: 30 })
      // About 210 px of plot on screen (480 px in exports) would be enough: each label's room fits in it.
      const px = (frame.export ? 480 : 210) / ((y.max as number) - (y.min as number))
      expect((-61.8 - (y.min as number)) * px).toBeGreaterThanOrEqual(5 + frame.font * 1.3)
      expect(((y.max as number) - 85) * px).toBeGreaterThanOrEqual(5 + frame.font * 1.3)
    }
  })

  it('keeps room above the baseline for a state label when every column is a decrease', () => {
    const keys = [2020, 2021, 2022]
    const scope = fakeScope(keys, {
      seasonChange: [change(2021, { lflFullDayEquivalents: 12, lflSufficient: false, rawComparable: false }), change(2022, { lflChangePct: -0.35, changePct: -0.3 })],
    })
    const y = opt(buildChart('A7', input(fakeAnalysis(keys, CALENDAR, [scope]), scope)).option).yAxis as Obj
    expect(y).toMatchObject({ min: -40, max: 10, interval: 10 })
  })

  it('changeAxisRange: nice ticks through 0, every need inside the plot, not too many gridlines', () => {
    // 3 + 10% of 3 doesn't fit under 3: one more 0.5 step.
    expect(changeAxisRange([{ at: 3, up: 0.1, down: 0 }, { at: 0.4, up: 0.1, down: 0 }])).toEqual({ min: 0, max: 3.5, interval: 0.5 })
    expect(changeAxisRange([{ at: -2, up: 0, down: 0.1 }])).toEqual({ min: -2.5, max: 0, interval: 0.5 })
    // Only a state label at 0: a 0–10% axis. Small steps have no floating-point noise.
    expect(changeAxisRange([{ at: 0, up: 0.3, down: 0 }])).toEqual({ min: 0, max: 10, interval: 2 })
    expect(changeAxisRange([{ at: 0.3, up: 0.1, down: 0 }])).toEqual({ min: 0, max: 0.35, interval: 0.05 })
    // A three-line state label on a 10% step would need 9 intervals: a 20% step instead.
    expect(changeAxisRange([{ at: 0, up: 0.31, down: 0 }, { at: -50, up: 0, down: 0.1 }])).toEqual({ min: -60, max: 40, interval: 20 })

    let seed = 7
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let t = 0; t < 500; t++) {
      const needs: AxisNeed[] = Array.from({ length: 1 + Math.floor(rand() * 6) }, () => {
        const at = rand() < 0.15 ? 0 : (rand() - 0.5) * 10 ** (rand() * 4 - 1)
        const share = 0.03 + rand() * 0.15
        return at < 0 ? { at, up: 0, down: share } : { at, up: share, down: 0 }
      })
      const { min, max, interval } = changeAxisRange(needs)
      const span = max - min
      expect(min).toBeLessThanOrEqual(0)
      expect(max).toBeGreaterThanOrEqual(0)
      expect(Math.abs(min / interval - Math.round(min / interval))).toBeLessThan(1e-6)
      expect(Math.abs(max / interval - Math.round(max / interval))).toBeLessThan(1e-6)
      expect(span / interval).toBeLessThanOrEqual(8)
      for (const n of needs) {
        expect(n.at + n.up * span).toBeLessThanOrEqual(max + 1e-9)
        expect(n.at - n.down * span).toBeGreaterThanOrEqual(min - 1e-9)
      }
    }
  })

  it('needs at least two seasons, then two in a row', () => {
    const one = fakeScope([2023])
    expect(buildChart('A7', input(fakeAnalysis([2023], CALENDAR, [one]), one)).empty?.title).toBe('Needs at least two years')
    const gap = fakeScope([2020, 2023])
    expect(buildChart('A7', input(fakeAnalysis([2020, 2023], WINTER, [gap]), gap)).empty?.title).toBe('Needs two seasons in a row')
  })
})

/* ------------------------------------------------------------------ */
/* A8 heatmap, empty states                                            */
/* ------------------------------------------------------------------ */

describe('A8 heatmap', () => {
  it('uses the sequential ramp, leaves cells without data empty, and draws its scale only in exports', () => {
    const scope = calendar.scopes[1]
    const m = buildChart('A8', input(calendar, scope))
    const o = opt(m.option)
    const vm = o.visualMap as Obj
    expect((vm.inRange as Obj).color).toEqual(light.sequential)
    expect(vm.show).toBe(false)
    expect(m.scale?.colors).toEqual(light.sequential)
    const exportFrame: Frame = { export: true, font: 16, top: 100, bottom: 80, side: 48 }
    expect((opt(buildChart('A8', input(calendar, scope), exportFrame).option).visualMap as Obj).show).toBe(true)
    const cells = scope.heatmap.all.cells.map((c) => ({ ...c, avg: c.hour === 3 ? null : c.avg }))
    const holes = { ...scope, heatmap: { all: { cells, method: 'direct' as const } } }
    const data = seriesOf(buildChart('A8', input(calendar, holes)).option)[0].data as unknown[][]
    expect(data.filter((d) => d[2] === '-').length).toBe(7)
    expect(niceMax(84.2)).toBe(100)
    expect(niceMax(3.1)).toBe(5)
  })

  it('fades near zero into the surface and makes the busiest stand out, in both modes', () => {
    // Relative luminance contrast (WCAG): the dark ramp mirrors the light one against its own surface.
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const contrast = (a: string, b: string) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
      return (hi + 0.05) / (lo + 0.05)
    }
    for (const t of [light, dark]) {
      const vs = t.sequential.map((c) => contrast(c, t.surface))
      expect(vs.length).toBe(7)
      expect(vs[0]).toBeGreaterThan(1.2) // still a cell, not a hole
      expect(vs[0]).toBeLessThan(1.4) // but close to the surface: quiet looks quiet
      expect(vs[6]).toBeGreaterThan(9.5)
      for (let i = 1; i < vs.length; i++) expect(vs[i]).toBeGreaterThan(vs[i - 1])
    }
  })

  it('says "Darker" in light mode and "Brighter" in dark mode', () => {
    expect(buildChart('A8', input(calendar, calendar.scopes[1])).definition).toMatch(/Darker means busier/)
    expect(buildChart('A8', input(calendar, calendar.scopes[1], { theme: dark })).definition).toMatch(/Brighter means busier/)
  })
})

describe('specific empty states', () => {
  it('explains a site without hourly data, a scope without seasons, and no complete days', () => {
    const daily = fakeScope([2023], { hasHourly: false })
    const a = fakeAnalysis([2023], CALENDAR, [daily])
    expect(buildChart('A1', input(a, daily)).empty).toEqual({
      title: 'Hour-of-day needs hourly data',
      body: 'This site records daily (or multi-hour) totals.',
    })
    expect(buildChart('A8', input(a, daily)).empty?.title).toBe('Hour-of-day needs hourly data')

    const none = fakeScope([])
    for (const id of CHART_IDS.filter((x) => chartApplies(x, none))) {
      expect(buildChart(id, input(fakeAnalysis([], WINTER, [none]), none)).empty?.title).toBe('All data for this site is excluded or outside the season')
    }
    // A10 belongs to the All-sites tab; built for a site anyway, it says so instead of drawing.
    expect(chartApplies('A10', none)).toBe(false)
    expect(buildChart('A10', input(fakeAnalysis([], WINTER, [none]), none)).empty?.title).toBe('Shown on the All sites tab')
    const allNone = fakeScope([], { isAll: true, sites: [] })
    expect(buildChart('A3', input(a, allNone)).empty?.title).toBe('No sites are included in the All-sites totals')

    const noComplete = fakeScope([2023], {
      hourOfDay: { all: { rows: Array.from({ length: 24 }, (_, hour) => ({ hour, avg: null, n: 0, total: 5, bins: 3 })), method: 'direct' } },
    })
    expect(buildChart('A1', input(a, noComplete)).empty?.title).toBe('No complete days in this period')
  })
})

describe('helpers', () => {
  it('escapes tooltip text and converts hex to rgba', () => {
    expect(escapeHtml('<b>"A&B"</b>')).toBe('&lt;b&gt;&quot;A&amp;B&quot;&lt;/b&gt;')
    expect(withAlpha('#257de0', 0.4)).toBe('rgba(37, 125, 224, 0.4)')
    expect(withAlpha('transparent', 0.4)).toBe('transparent')
  })

  it('builds screen options without a canvas legend or background (the card draws the legend)', () => {
    const o = opt(buildChart('A3', input(calendar, calendar.scopes[0]), SCREEN_FRAME).option)
    expect(o.legend).toBeUndefined()
    expect(o.backgroundColor).toBe('transparent')
  })
})

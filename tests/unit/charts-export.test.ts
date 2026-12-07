/**
 * Chart exports (SPEC §8.1): export-only header and footnote, light theme / no animation / no tooltip, file names,
 * the SVG renderer (runs without a DOM in server-side mode), and the charts zip plan + README with a stub renderer.
 */
import { strFromU8, unzipSync } from 'fflate'
import { beforeAll, describe, expect, it } from 'vitest'
import { buildChartsZip, planChartsZip } from '../../src/charts/chartsZip'
import {
  buildExportOption,
  chartExportFileName,
  dataRangeNote,
  EXPORT_HEIGHT,
  EXPORT_WIDTH,
  chartWindows,
  exclusionsForChart,
  exclusionsForScope,
  exportFootnotes,
  exportHeader,
  footnoteLines,
  renderSvgString,
  type ExportContext,
} from '../../src/charts/exportChart'
import { scopeSeasons } from '../../src/charts/options/seasons'
import { buildTable, type TableData } from '../../src/charts/tableData'
import { CHART_THEMES } from '../../src/charts/theme'
import { formatPct } from '../../src/lib/format'
import { HOURLY_DEFAULT_LIMIT, HOURLY_MAX_ROWS } from '../../src/lib/export/report'
import { HOURLY_DEFAULT_ROWS, HOURLY_MAX_SHEET_ROWS } from '../../src/ui/report/reportLogic'
import { analyze } from '../../src/lib/analyze'
import { addExclusion, defaultConfig, exclusionFromDays, SEASON_PRESETS, setSeason, setSiteSettings } from '../../src/lib/config'
import { parseFile } from '../../src/lib/parse'
import { processData } from '../../src/lib/process'
import { generateSampleFiles } from '../../src/lib/sample'
import { makeMs } from '../../src/lib/time'
import type { AnalysisResult, ParsedFile, ProjectConfig } from '../../src/lib/types'
import { COMPAT_SENTENCE } from '../../src/lib/version'

/** The manufacturer's mark, taken from the one sentence allowed to name it (SPEC §1.1), so this file never spells it. */
const MARK = /from (\S+) trail counters/.exec(COMPAT_SENTENCE)![1]

let files: ParsedFile[]
let config: ProjectConfig
let analysis: AnalysisResult

const GENERATED = '2026-12-06T10:15:00'

beforeAll(async () => {
  const enc = new TextEncoder()
  files = await Promise.all(
    generateSampleFiles().map((f) => parseFile({ name: f.name, bytes: enc.encode(f.text), addedAt: '2026-12-06T10:00:00' })),
  )
  let c = setSeason(defaultConfig(), { preset: 'winter', ...SEASON_PRESETS.winter, weekStart: 'season' })
  c = setSiteSettings(c, 'Ridge Trail', { halve: true })
  c = addExclusion(c, exclusionFromDays({ kind: 'all' }, '2023-01-01', '2023-01-02', 'Event'))
  c = addExclusion(c, exclusionFromDays({ kind: 'site', name: 'Valley Path' }, '2023-02-01', '2023-02-01'))
  config = { ...c, projectName: 'Trail counts' }
  analysis = analyze(processData(files, config), config)
})

const ctx = (scopeIndex: number): ExportContext => ({ config, analysis, scope: analysis.scopes[scopeIndex], generatedAt: GENERATED })
const scopeSeasonsOf = (scopeIndex: number) => scopeSeasons(analysis, analysis.scopes[scopeIndex])
const col = (t: TableData, label: string) => t.columns.findIndex((c) => c.label === label)

describe('export header and footnote', () => {
  it('header: project · scope · season(s) and window', () => {
    const all = ctx(0)
    expect(exportHeader({ id: 'A1', season: 'all', metric: 'total' }, all, { seasonText: 'All seasons combined' })).toEqual({
      title: 'Users per hour of day',
      subtitle: 'Trail counts · All sites · All seasons combined (Nov 1 – May 31)',
    })
    expect(exportHeader({ id: 'A5', season: 'all', metric: 'avg' }, all, { seasonText: '2022–23 to 2024–25' }).title).toBe(
      'Users per month (average per complete day)',
    )
  })

  it('footnote: All sites = A + B + C, halved sites, exclusions, data range, generated line', () => {
    const notes = exportFootnotes({ id: 'A6', season: 'all', metric: 'total' }, ctx(0), { notes: [], cautions: [] })
    expect(notes[0]).toBe('All sites = Nordic Loop + Ridge Trail + Ridge Trial + Valley Path')
    expect(notes).toContain('Counts divided by 2: Ridge Trail')
    expect(notes).toContain('2 exclusion ranges applied')
    // Two exclusions remove recorded days, so coverage is just under 100% and must not be shown as "100%".
    expect(notes.some((n) => /^Data Nov 1, 2022 – May 31, 2025 \(99\.\d% of 3 seasons\)$/.test(n))).toBe(true)
    expect(notes[notes.length - 1]).toBe('Generated 2026-12-06 with Trail Counter Analysis')
    expect(MARK.length).toBeGreaterThan(2)
    expect(notes.join(' ').toLowerCase()).not.toContain(MARK.toLowerCase())
  })

  it('counts only the exclusions that touch the scope', () => {
    const nordic = analysis.scopes.find((s) => s.scope === 'Nordic Loop')!
    const valley = analysis.scopes.find((s) => s.scope === 'Valley Path')!
    expect(exclusionsForScope(config, nordic).length).toBe(1)
    expect(exclusionsForScope(config, valley).length).toBe(2)
  })

  it('counts only the exclusions that removed data inside the season(s) the chart shows', () => {
    const all = ctx(0)
    const [s1, , s3] = analysis.scopes[0].seasonKeys.map(String)
    const footnote = (id: 'A6' | 'A8', season: string, c: ExportContext = all) =>
      exportFootnotes({ id, season, metric: 'total' }, c, { notes: [], cautions: [] }).find((n) => n.includes('exclusion range')) ?? null
    // Both exclusions fall in 2022–23: a heat map of 2024–25 has none, one of 2022–23 (or all seasons) has both.
    expect(footnote('A8', s3)).toBeNull()
    expect(footnote('A8', s1)).toBe('2 exclusion ranges applied')
    expect(footnote('A8', 'all')).toBe('2 exclusion ranges applied')
    expect(exclusionsForChart({ id: 'A8', season: s3 }, all)).toEqual([])
    expect(chartWindows({ id: 'A8', season: s3 }, all)).toEqual([analysis.seasons.find((x) => String(x.key) === s3)])
    expect(chartWindows({ id: 'A6', season: s3 }, all).length).toBe(3)

    // Summer windows (May–Oct) never contain a January exclusion, so nothing in the chart changed.
    let summer = setSeason(config, { preset: 'summer', ...SEASON_PRESETS.summer, weekStart: 'season' })
    summer = { ...summer, exclusions: [] }
    summer = addExclusion(summer, exclusionFromDays({ kind: 'site', name: 'Nordic Loop' }, '2024-01-14', '2024-01-14', 'Race'))
    const sa = analyze(processData(files, summer), summer)
    expect(footnote('A6', 'all', { config: summer, analysis: sa, scope: sa.scopes[0], generatedAt: GENERATED })).toBeNull()
  })

  it('needs removed hours of a targeted site inside the window when timelines are given', () => {
    const ex = exclusionFromDays({ kind: 'site', name: 'Nordic Loop' }, '2024-01-14', '2024-01-14')
    const c = { ...config, exclusions: [{ ...ex, id: 'x1' }] }
    const day = makeMs(2024, 1, 14)
    const windows = [{ start: makeMs(2023, 11, 1), endExclusive: makeMs(2024, 6, 1) }]
    const scope = { sites: ['Nordic Loop', 'Valley Path'] }
    const removed = { date: day, value: 0, hoursCovered: 0, excludedValue: 40, excludedHours: 24 }
    expect(exclusionsForScope(c, scope, { windows }).length).toBe(1)
    expect(exclusionsForScope(c, scope, { windows, timelines: [{ site: 'Nordic Loop', days: [] }] }).length).toBe(0)
    expect(exclusionsForScope(c, scope, { windows, timelines: [{ site: 'Valley Path', days: [removed] }] }).length).toBe(0)
    expect(exclusionsForScope(c, scope, { windows, timelines: [{ site: 'Nordic Loop', days: [removed] }] }).length).toBe(1)
    expect(exclusionsForScope(c, scope, { windows: [{ start: makeMs(2024, 5, 1), endExclusive: makeMs(2024, 11, 1) }] }).length).toBe(0)
    expect(exclusionsForScope(c, { sites: ['Valley Path'] }, { windows }).length).toBe(0)
  })

  it('gives one season its own date range and coverage', () => {
    // Nordic Loop: the one-day "Every site" exclusion on Jan 1, 2023 leaves 211 of 212 days (99.5%, shown as 99%).
    const scope = analysis.scopes[1]
    const key = String(scope.seasonKeys[0])
    expect(dataRangeNote({ id: 'A1', season: key, metric: 'total' }, { analysis, scope })).toBe('Data Nov 1, 2022 – May 31, 2023 (99% of season)')
  })

  it('pools the coverage of several seasons like a season’s own: covered site-hours ÷ (active sites × hours)', () => {
    for (const scope of analysis.scopes.slice(0, 2)) {
      let covered = 0
      let siteHours = 0
      for (const r of scope.seasonTotals) {
        covered += r.hoursCovered
        siteHours += (r.sitesActive ?? 1) * 24 * r.daysInWindow
      }
      const note = dataRangeNote({ id: 'A6', season: 'all', metric: 'total' }, { analysis, scope })!
      expect(note).toContain(`(${formatPct(covered / siteHours)} of 3 seasons)`)
    }
    // For All sites this is the A10 table's combined coverage, so the image and its CSV agree.
    const all = analysis.scopes[0]
    const a10 = buildTable('A10', { analysis, scope: all, season: 'all', metric: 'total' })
    const combined = a10.rows[a10.rows.length - 1][col(a10, 'All seasons combined: coverage')] as number
    expect(dataRangeNote({ id: 'A10', season: 'all', metric: 'total' }, { analysis, scope: all })).toContain(`(${formatPct(combined)} of 3 seasons)`)
  })

  it('counts every season for A10, whose combined pie covers them all', () => {
    expect(chartWindows({ id: 'A10', season: 'all' }, ctx(0))).toEqual(scopeSeasonsOf(0).map((s) => s.info))
  })

  it('wraps and caps footnote lines', () => {
    const lines = footnoteLines(['a', 'b', 'x'.repeat(10) + ' ' + 'long words '.repeat(30), ...Array.from({ length: 20 }, (_, i) => 'n'.repeat(70) + i)])
    expect(lines[0]).toBe('a · b')
    expect(lines.length).toBeLessThanOrEqual(9)
    expect(lines.every((l) => l.length <= 175)).toBe(true)
  })
})

describe('export option', () => {
  it('is light themed, 1600 × 900 ready, without animation or tooltip, with header and footnote graphics', () => {
    const built = buildExportOption({ id: 'A3', season: 'all', metric: 'total' }, ctx(0))!
    const o = built.option as Record<string, unknown>
    expect(o.backgroundColor).toBe(CHART_THEMES.light.surface)
    expect(o.animation).toBe(false)
    expect((o.tooltip as { show: boolean }).show).toBe(false)
    const texts = ((o.graphic as { elements: { type: string; style?: { text?: string } }[] }).elements)
      .filter((e) => e.type === 'text')
      .map((e) => e.style?.text)
    expect(texts[0]).toBe('Users per day of season')
    expect(texts).toContain('Trail counts · All sites · 2022–23 to 2024–25 (Nov 1 – May 31)')
    // Legend (≥ 2 series) is drawn into the image.
    expect(texts).toContain('2022–23')
    expect(texts.some((t) => t?.includes('Generated 2026-12-06 with Trail Counter Analysis'))).toBe(true)
    // Series colours are the light palette whatever the screen theme.
    const series = o.series as { lineStyle: { color: string } }[]
    expect(series.every((s) => CHART_THEMES.light.series.includes(s.lineStyle.color))).toBe(true)
  })

  it('is null for an empty chart', () => {
    const ridgeTrial = analysis.scopes.findIndex((s) => s.scope === 'Ridge Trial')
    expect(buildExportOption({ id: 'A7', season: 'all', metric: 'total' }, ctx(ridgeTrial))).toBeNull()
  })

  it('renders an SVG with the SVG renderer (no DOM needed)', () => {
    const built = buildExportOption({ id: 'A6', season: 'all', metric: 'total' }, ctx(0))!
    const svg = renderSvgString(built.option)
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg).toContain(`width="${EXPORT_WIDTH}"`)
    expect(svg).toContain(`height="${EXPORT_HEIGHT}"`)
    expect(svg).toContain('Total user days per season')
    expect(svg).toContain('All sites = Nordic Loop + Ridge Trail + Ridge Trial + Valley Path')
  })

  it('names files <project>_<scope>_<analysis>_<season>', () => {
    const c = ctx(0)
    expect(chartExportFileName({ id: 'A1', season: 'all', metric: 'total' }, c, 'png')).toBe('trail-counts_all-sites_users-per-hour-of-day_all-seasons.png')
    const key = String(analysis.scopes[0].seasonKeys[2])
    expect(chartExportFileName({ id: 'A8', season: key, metric: 'total' }, c, 'svg')).toBe('trail-counts_all-sites_users-by-hour-and-weekday_2024-25.svg')
    expect(chartExportFileName({ id: 'A4', season: 'all', metric: 'avg' }, c, 'csv')).toBe('trail-counts_all-sites_users-per-week-average-per-complete-day.csv')
    expect(chartExportFileName({ id: 'A10', season: 'all', metric: 'total' }, c, 'png')).toBe('trail-counts_all-sites_share-of-users-by-site.png')
    expect(chartExportFileName({ id: 'A10', season: 'all', metric: 'avg' }, c, 'svg')).toBe('trail-counts_all-sites_share-of-users-by-site-average-per-complete-day.svg')
  })

  it('draws A10 with its per-pie lists and an export header naming the measure', () => {
    const built = buildExportOption({ id: 'A10', season: 'all', metric: 'avg' }, ctx(0))!
    expect(built.header.title).toBe('Share of users by site (average per complete day)')
    const o = built.option as Record<string, unknown>
    expect((o.series as unknown[]).length).toBe(4)
    expect((o.legend as unknown[]).length).toBe(4)
    expect(renderSvgString(built.option)).toMatch(/^<svg/)
    expect(buildExportOption({ id: 'A10', season: 'all', metric: 'total' }, ctx(1))).toBeNull()
  })
})

describe('charts zip', () => {
  it('plans A1, A2, A8 twice (all seasons + most recent) and the others once, in scope folders', () => {
    const jobs = planChartsZip(analysis, [analysis.scopes[0]])
    expect(jobs.length).toBe(12)
    expect(jobs.map((j) => j.path)).toEqual([
      'all-sites/01-users-per-hour-of-day-all-seasons.png',
      'all-sites/01-users-per-hour-of-day-2024-25.png',
      'all-sites/02-users-per-day-of-week-all-seasons.png',
      'all-sites/02-users-per-day-of-week-2024-25.png',
      'all-sites/03-users-per-day-of-season.png',
      'all-sites/04-users-per-week.png',
      'all-sites/05-users-per-month.png',
      'all-sites/06-total-user-days-per-season.png',
      'all-sites/07-season-to-season-change.png',
      'all-sites/08-users-by-hour-and-weekday-all-seasons.png',
      'all-sites/08-users-by-hour-and-weekday-2024-25.png',
      'all-sites/09-share-of-users-by-site.png',
    ])
    // A10 compares sites, so a site's folder has no share chart; every other chart keeps its number.
    const site = planChartsZip(analysis, [analysis.scopes[1]]).map((j) => j.path)
    expect(site.some((p) => p.includes('share-of-users'))).toBe(false)
    expect(site.length).toBe(11)
    expect(site[site.length - 1]).toMatch(/\/08-users-by-hour-and-weekday-2024-25\.png$/)
  })

  it('renders one chart at a time into a zip, skips empty charts and lists everything in README.txt', async () => {
    const progress: number[] = []
    const rendered: unknown[] = []
    const res = await buildChartsZip({
      config,
      analysis,
      scopes: analysis.scopes,
      generatedAt: GENERATED,
      onProgress: (p) => progress.push(p.done),
      render: (o) => {
        rendered.push(o)
        return new Uint8Array([137, 80, 78, 71])
      },
    })
    const entries = unzipSync(res.zip)
    const readme = strFromU8(entries['README.txt'])
    expect(res.files.length).toBe(rendered.length)
    expect(res.skipped.some((s) => s.description === 'Ridge Trial · Season-to-season change' && s.reason === 'Needs at least two seasons')).toBe(true)
    for (const f of res.files) {
      expect(entries[f]).toBeTruthy()
      expect(readme).toContain(f)
    }
    expect(readme).toContain('Skipped because there is nothing to draw')
    expect(readme).toContain('Ridge Trial · Season-to-season change: Needs at least two seasons')
    expect(readme.toLowerCase()).not.toContain(MARK.toLowerCase())
    expect(progress[0]).toBe(0)
    expect(progress[progress.length - 1]).toBe(planChartsZip(analysis, analysis.scopes).length)
  })

  it('skips a change chart with no pair to draw and lists it in README.txt (no blank axes)', async () => {
    const all = analysis.scopes[0]
    const noOverlap = {
      ...all,
      seasonChange: all.seasonChange.map((r) => ({ ...r, lflFullDayEquivalents: 0, lflDays: 0, lflSufficient: false, lflChangePct: null, rawComparable: false })),
    }
    const c: ExportContext = { config, analysis, scope: noOverlap, generatedAt: GENERATED }
    expect(buildExportOption({ id: 'A7', season: 'all', metric: 'total' }, c)).toBeNull()
    const res = await buildChartsZip({ config, analysis, scopes: [noOverlap], generatedAt: GENERATED, render: () => new Uint8Array([1]) })
    expect(res.files).not.toContain('all-sites/07-season-to-season-change.png')
    expect(res.skipped).toContainEqual({ description: 'All sites · Season-to-season change', reason: 'No overlapping period to compare' })
    expect(strFromU8(unzipSync(res.zip)['README.txt'])).toContain('All sites · Season-to-season change: No overlapping period to compare')
  })

  it('stops with an AbortError when cancelled', async () => {
    const ac = new AbortController()
    let n = 0
    const run = buildChartsZip({
      config,
      analysis,
      scopes: analysis.scopes,
      generatedAt: GENERATED,
      signal: ac.signal,
      render: () => {
        if (++n === 2) ac.abort()
        return new Uint8Array([1])
      },
    })
    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    expect(n).toBe(2)
  })
})

describe('spreadsheet dialog limits', () => {
  it('match the workbook builder (300,000 default, 1,000,000 maximum)', () => {
    expect(HOURLY_DEFAULT_ROWS).toBe(HOURLY_DEFAULT_LIMIT)
    expect(HOURLY_MAX_SHEET_ROWS).toBe(HOURLY_MAX_ROWS)
  })
})

/**
 * Chart exports (SPEC §8.1). PNG and SVG are always rendered from an offscreen instance at 1600 × 900 CSS px, in the
 * light theme, with animation off, whatever the screen size or theme. PNG uses the canvas renderer at pixelRatio 2;
 * SVG uses the SVG renderer (server-side mode, no DOM) with the very same option.
 *
 * The image carries an export-only header (project · scope · analysis title · season(s) and window), the legend for
 * two or more series, and an export-only footnote (All sites = A + B + C · counts divided by 2 · exclusion ranges that
 * removed data inside the season(s) shown · data range and coverage · chart notes · "Generated YYYY-MM-DD with Trail
 * Counter Analysis").
 */
import { exclusionRangeMs, siteOf, siteSettings } from '../lib/config'
import { formatPct } from '../lib/format'
import { chartFileName } from '../lib/naming'
import { normalizeName } from '../lib/names'
import { describeWindow } from '../lib/season'
import { formatDateHuman } from '../lib/time'
import { DAY_MS, type AnalysisResult, type Exclusion, type Ms, type ProjectConfig, type ScopeAnalysis, type SeasonSel, type SiteTimeline, type TimelineDay } from '../lib/types'
import { APP_NAME } from '../lib/version'
import { echarts, type EChartsOption } from './echarts'
import { legendGraphic, legendHeight } from './options/common'
import { buildChart } from './options/index'
import { capSeasons, scopeSeasons } from './options/seasons'
import { chartExportTitle } from './options/text'
import { SEASON_FILTERED, type ChartId, type ChartModel, type Frame, type Metric } from './options/types'
import { CHART_THEMES } from './theme'

export const EXPORT_WIDTH = 1600
export const EXPORT_HEIGHT = 900

const SIDE = 48
const FONT = 16
const TITLE_FONT = 28
const SUBTITLE_FONT = 17
const FOOT_FONT = 14
const FOOT_LINE = 22
/** Characters per footnote line at FOOT_FONT across the image width. */
const FOOT_CHARS = 175
const MAX_FOOT_LINES = 9

export interface ExportContext {
  config: ProjectConfig
  analysis: AnalysisResult
  scope: ScopeAnalysis
  /** Local wall clock "YYYY-MM-DDTHH:mm:ss". */
  generatedAt: string
}

export interface ExportSpec {
  id: ChartId
  /** "all" or a season key (A1, A2, A8). */
  season: SeasonSel
  metric: Metric
}

/* ------------------------------------------------------------------ */
/* Header and footnote text (pure)                                     */
/* ------------------------------------------------------------------ */

function listNames(names: string[]): string {
  if (names.length <= 1) return names.join('')
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

/** A day range [start, endExclusive) at 00:00, such as a season window. */
export interface DayWindow {
  start: Ms
  endExclusive: Ms
}

/** What a chart shows: its season window(s) and, optionally, the per-site timelines that record removed hours. */
export interface ShownData {
  windows: DayWindow[]
  timelines?: SiteTimeline[]
}

/** Sites of the scope an exclusion targets (normalised names). */
function exclusionSites(config: ProjectConfig, ex: Exclusion, scopeSites: Set<string>): string[] {
  const t = ex.appliesTo
  if (!t) return []
  if (t.kind === 'all') return [...scopeSites]
  const site = normalizeName(t.kind === 'site' ? t.name : siteOf(config, t.name))
  return scopeSites.has(site) ? [site] : []
}

/**
 * Exclusion ranges that affect any site of the scope (Every site, the site itself, or one of its counters). With
 * `shown`, only those that overlap a window the chart shows and, when timelines are given, removed recorded hours of
 * a targeted site inside it: an exclusion that changed nothing in the chart is not "applied" to it (SPEC §8.1).
 */
export function exclusionsForScope(config: ProjectConfig, scope: Pick<ScopeAnalysis, 'sites'>, shown?: ShownData): Exclusion[] {
  const sites = new Set(scope.sites.map(normalizeName))
  const removedDays = new Map<string, TimelineDay[]>()
  for (const tl of shown?.timelines ?? []) {
    const key = normalizeName(tl.site)
    if (sites.has(key)) removedDays.set(key, tl.days.filter((d) => d.excludedHours > 0 || d.excludedValue > 0))
  }
  return (config.exclusions ?? []).filter((ex) => {
    const targets = exclusionSites(config, ex, sites)
    if (targets.length === 0) return false
    if (!shown) return true
    const range = exclusionRangeMs(ex)
    if (!range) return false
    return shown.windows.some((w) => {
      const start = Math.max(range.start, w.start)
      const end = Math.min(range.end, w.endExclusive)
      if (start >= end) return false
      if (!shown.timelines) return true
      return targets.some((site) => (removedDays.get(site) ?? []).some((d) => d.date < end && d.date + DAY_MS > start))
    })
  })
}

/**
 * Season windows a chart shows: the selected season (A1, A2, A8); every season for A10, whose "all seasons combined"
 * pie counts them all; else the seasons of the scope it draws (the most recent 8).
 */
export function chartWindows(spec: Pick<ExportSpec, 'id' | 'season'>, ctx: Pick<ExportContext, 'analysis' | 'scope'>): DayWindow[] {
  const seasons = scopeSeasons(ctx.analysis, ctx.scope)
  if (SEASON_FILTERED.includes(spec.id)) {
    return (spec.season === 'all' ? seasons : seasons.filter((s) => String(s.key) === spec.season)).map((s) => s.info)
  }
  if (spec.id === 'A10') return seasons.map((s) => s.info)
  return capSeasons(seasons).shown.map((s) => s.info)
}

/** Exclusion ranges that removed data from what an exported chart shows (the footnote's "N exclusion ranges applied"). */
export function exclusionsForChart(spec: Pick<ExportSpec, 'id' | 'season'>, ctx: Pick<ExportContext, 'config' | 'analysis' | 'scope'>): Exclusion[] {
  return exclusionsForScope(ctx.config, ctx.scope, { windows: chartWindows(spec, ctx), timelines: ctx.analysis.timelines })
}

/** "Data Dec 27, 2024 – Apr 1, 2025 (45% of season)" for the season(s) a chart shows. */
export function dataRangeNote(spec: ExportSpec, ctx: Pick<ExportContext, 'analysis' | 'scope'>): string | null {
  const { scope, analysis } = ctx
  const noun = analysis.periodNoun.toLowerCase()
  const single = SEASON_FILTERED.includes(spec.id) && spec.season !== 'all' ? Number(spec.season) : null
  if (single !== null) {
    const days = scope.daily.filter((r) => r.seasonKey === single)
    const row = scope.seasonTotals.find((r) => r.seasonKey === single)
    if (days.length === 0 || !row) return null
    return `Data ${formatDateHuman(days[0].date)} – ${formatDateHuman(days[days.length - 1].date)} (${formatPct(row.coverage)} of ${noun})`
  }
  if (scope.firstDay === null || scope.lastDay === null) return null
  const rows = scope.seasonTotals
  // Pooled like a season's coverage (SPEC §6.3): covered site-hours ÷ Σ (active sites × hours in the season). For a
  // site that is its covered hours ÷ all hours; for All sites it matches the A10 table's combined coverage.
  let covered = 0
  let siteHours = 0
  for (const r of rows) {
    covered += r.hoursCovered
    siteHours += (r.sitesActive ?? 1) * 24 * r.daysInWindow
  }
  const pct = siteHours > 0 ? covered / siteHours : 0
  const range = `${formatDateHuman(scope.firstDay)} – ${formatDateHuman(scope.lastDay)}`
  return rows.length === 1
    ? `Data ${range} (${formatPct(pct)} of ${noun})`
    : `Data ${range} (${formatPct(pct)} of ${rows.length} ${noun}s)`
}

export function exportHeader(spec: ExportSpec, ctx: ExportContext, model: Pick<ChartModel, 'seasonText'>): { title: string; subtitle: string } {
  const { config, analysis, scope } = ctx
  const window = describeWindow(analysis.season)
  const seasons = model.seasonText ? `${model.seasonText} (${window})` : window
  return {
    title: chartExportTitle(spec.id, analysis.periodNoun, spec.metric),
    subtitle: [config.projectName || 'Trail counts', scope.label, seasons].join(' · '),
  }
}

export function exportFootnotes(spec: ExportSpec, ctx: ExportContext, model: Pick<ChartModel, 'notes' | 'cautions'>): string[] {
  const { config, scope } = ctx
  const out: string[] = []
  if (scope.isAll && scope.sites.length > 0) out.push(`All sites = ${scope.sites.join(' + ')}`)
  const halved = scope.sites.filter((s) => siteSettings(config, s).halve)
  if (halved.length > 0) out.push(`Counts divided by 2: ${listNames(halved)}`)
  const ex = exclusionsForChart(spec, ctx).length
  if (ex > 0) out.push(`${plural(ex, 'exclusion range', 'exclusion ranges')} applied`)
  const range = dataRangeNote(spec, ctx)
  if (range) out.push(range)
  out.push(...model.cautions, ...model.notes)
  out.push(`Generated ${ctx.generatedAt.slice(0, 10)} with ${APP_NAME}`)
  return out
}

/** Word-wrap a line to at most `width` characters. */
export function wrapLine(text: string, width: number): string[] {
  const out: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      out.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  if (line) out.push(line)
  return out
}

/** Footnote lines as drawn: joined with " · " where they fit, wrapped, capped (the last kept line says so). */
export function footnoteLines(notes: string[]): string[] {
  const lines: string[] = []
  // Short facts share a line; long notes get their own.
  let cur = ''
  for (const n of notes) {
    if (n.length > 80) {
      if (cur) lines.push(cur)
      cur = ''
      lines.push(...wrapLine(n, FOOT_CHARS))
      continue
    }
    if (cur && cur.length + 3 + n.length > FOOT_CHARS) {
      lines.push(cur)
      cur = n
    } else {
      cur = cur ? `${cur} · ${n}` : n
    }
  }
  if (cur) lines.push(cur)
  if (lines.length > MAX_FOOT_LINES) {
    const kept = lines.slice(0, MAX_FOOT_LINES - 1)
    kept.push(lines[lines.length - 1])
    return kept
  }
  return lines
}

/* ------------------------------------------------------------------ */
/* Export option (pure)                                                */
/* ------------------------------------------------------------------ */

export interface ExportBuild {
  option: EChartsOption
  model: ChartModel
  header: { title: string; subtitle: string }
  footnotes: string[]
}

/**
 * The option drawn into the exported image, or null when the chart is empty. Always the light theme, no animation,
 * no tooltip; the header, legend and footnote are graphic elements.
 */
export function buildExportOption(spec: ExportSpec, ctx: ExportContext): ExportBuild | null {
  const theme = CHART_THEMES.light
  const input = { analysis: ctx.analysis, scope: ctx.scope, season: spec.season, metric: spec.metric, theme }
  const probe = buildChart(spec.id, input)
  if (probe.empty || !probe.option) return null
  const header = exportHeader(spec, ctx, probe)
  const footnotes = exportFootnotes(spec, ctx, probe)
  const lines = footnoteLines(footnotes)
  const innerW = EXPORT_WIDTH - 2 * SIDE
  const legendTop = 104
  const legendH = legendHeight(probe.legend, FONT, innerW)
  const top = legendTop + legendH + (legendH ? 18 : 6)
  const bottom = lines.length * FOOT_LINE + 52
  const frame: Frame = { export: true, font: FONT, top, bottom, side: SIDE, width: EXPORT_WIDTH, height: EXPORT_HEIGHT }
  const model = buildChart(spec.id, input, frame)
  const legend = legendGraphic(model.legend, theme, FONT, SIDE, legendTop, innerW)
  const footTop = EXPORT_HEIGHT - 24 - lines.length * FOOT_LINE
  const graphic = [
    { type: 'text', x: SIDE, y: 34, style: { text: header.title, fill: theme.textPrimary, font: `600 ${TITLE_FONT}px ${theme.fontFamily}` } },
    { type: 'text', x: SIDE, y: 74, style: { text: header.subtitle, fill: theme.textSecondary, font: `${SUBTITLE_FONT}px ${theme.fontFamily}` } },
    ...legend.elements,
    { type: 'rect', shape: { x: SIDE, y: footTop - 12, width: innerW, height: 1 }, style: { fill: theme.grid } },
    ...lines.map((l, i) => ({
      type: 'text',
      x: SIDE,
      y: footTop + i * FOOT_LINE,
      style: { text: l, fill: theme.textSecondary, font: `${FOOT_FONT}px ${theme.fontFamily}` },
    })),
  ]
  const option = {
    ...(model.option as Record<string, unknown>),
    animation: false,
    backgroundColor: theme.surface,
    tooltip: { show: false },
    graphic: { elements: graphic },
  } as EChartsOption
  return { option, model, header, footnotes }
}

/* ------------------------------------------------------------------ */
/* File names                                                          */
/* ------------------------------------------------------------------ */

/** Season part of a file name: the season label, "all-seasons"/"all-years", or null for multi-season charts. */
export function fileSeasonPart(spec: ExportSpec, analysis: AnalysisResult, scope: ScopeAnalysis): string | null {
  if (!SEASON_FILTERED.includes(spec.id)) return null
  if (spec.season === 'all') return `all ${analysis.periodNoun.toLowerCase()}s`
  return scopeSeasons(analysis, scope).find((s) => String(s.key) === spec.season)?.label ?? spec.season
}

export function chartExportFileName(spec: ExportSpec, ctx: Pick<ExportContext, 'config' | 'analysis' | 'scope'>, ext: 'png' | 'svg' | 'csv'): string {
  return chartFileName(
    ctx.config,
    ctx.scope.label,
    chartExportTitle(spec.id, ctx.analysis.periodNoun, spec.metric),
    fileSeasonPart(spec, ctx.analysis, ctx.scope),
    ext,
  )
}

/* ------------------------------------------------------------------ */
/* Rendering (browser for PNG; SVG also runs without a DOM)            */
/* ------------------------------------------------------------------ */

/** Render an export option to a PNG data URL (canvas renderer, 1600 × 900 at pixelRatio 2). Browser only. */
export function renderPngDataUrl(option: EChartsOption): string {
  const div = document.createElement('div')
  div.setAttribute('aria-hidden', 'true')
  div.style.cssText = `position:fixed;left:-20000px;top:0;width:${EXPORT_WIDTH}px;height:${EXPORT_HEIGHT}px;pointer-events:none;`
  document.body.appendChild(div)
  const chart = echarts.init(div, null, { renderer: 'canvas', width: EXPORT_WIDTH, height: EXPORT_HEIGHT, devicePixelRatio: 2 })
  try {
    chart.setOption(option)
    return chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: CHART_THEMES.light.surface })
  } finally {
    chart.dispose()
    div.remove()
  }
}

/** Render an export option to an SVG string (SVG renderer in server-side mode: no DOM needed). */
export function renderSvgString(option: EChartsOption): string {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: EXPORT_WIDTH, height: EXPORT_HEIGHT })
  try {
    chart.setOption(option)
    return chart.renderToSVGString()
  } finally {
    chart.dispose()
  }
}

/** Bytes of a base64 data URL. */
export function dataUrlToBytes(url: string): Uint8Array {
  const b64 = url.slice(url.indexOf(',') + 1)
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export interface ExportFile {
  fileName: string
  data: Uint8Array | string
  mime: string
}

/** A chart as a PNG or SVG file, or null when the chart is empty. */
export function exportChartFile(spec: ExportSpec, ctx: ExportContext, kind: 'png' | 'svg'): ExportFile | null {
  const built = buildExportOption(spec, ctx)
  if (!built) return null
  const fileName = chartExportFileName(spec, ctx, kind)
  if (kind === 'svg') return { fileName, data: renderSvgString(built.option), mime: 'image/svg+xml' }
  return { fileName, data: dataUrlToBytes(renderPngDataUrl(built.option)), mime: 'image/png' }
}

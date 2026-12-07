/**
 * A10 Share of users by site (SPEC §6.3, All-sites scope only): one pie for all seasons combined, then one per season
 * (the most recent 8), laid out as small multiples that fit the width the chart is drawn at.
 *
 * - Each site keeps the same colour and the same position (alphabetical, clockwise from 12 o'clock) in every pie, so
 *   pies can be compared. Colours are categorical slots 0.. in order (never cycled or skipped).
 * - At most six parts: with seven or more sites, the five with the most users over all seasons keep their colours and
 *   the rest fold into a grey "Other" in every pie. Seven coloured slices would put slot 6 (violet) next to slot 0
 *   (blue) where the pie closes, a pair that fails the palette's colour-vision checks.
 * - Under each pie, a list names its slices in pie order with a swatch and the share. Identity never rests on colour
 *   alone: a site missing from a pie brings together colours that are not neighbours in the palette order, and up to
 *   six colours cannot all be told apart by everyone. The list also gives every share in an exported image, which has
 *   no tooltip. Nothing is printed on the slices.
 * - Totals are only like-for-like when the sites recorded the same share of the time: a caution names the pies where
 *   the coverage of the sites drawn differs by more than 5 points, and points to "Avg per complete day".
 */
import { formatAvg, formatPct, formatTotal } from '../../lib/format'
import {
  cellShare,
  cellValue,
  coverageSpread,
  periodWhole,
  SHARE_COVERAGE_SPREAD,
  siteShares,
  sitesWithShareData,
  type SiteShareCell,
  type SiteSharePeriod,
  type SiteShares,
} from '../../lib/siteShare'
import type { AnalysisResult, ScopeAnalysis, SeasonTotalRow } from '../../lib/types'
import type { ChartTheme } from '../theme'
import { asParams, baseOption, tooltip, tooltipHtml } from './common'
import { capNote, capSeasons, seasonDisplay, seasonRangeText } from './seasons'
import { ALL_SITES_ONLY_EMPTY, chartDefinition, chartTitle, COUNTER_PASSES_NOTE, needTwoSites, noCompleteDaysAnyPeriod, scopeEmpty } from './text'
import type { ChartInput, ChartModel, Frame, LegendItem, Metric } from './types'

type Obj = Record<string, unknown>

/** Most parts a pie shows; past it the smallest sites fold into "Other" (see the module comment). */
export const MAX_PIE_PARTS = 6
/** Width assumed before the card has measured itself. */
const DEFAULT_WIDTH = 640

/** A part of every pie: one site, or the folded "Other". */
export interface PieGroup {
  name: string
  /** Indexes into SiteShares.sites. */
  sites: number[]
  other: boolean
  color: string
}

/** Parts in pie order: sites alphabetically, then "Other". Folding is by users over all seasons, whatever the metric. */
export function pieGroups(shares: SiteShares, theme: ChartTheme): PieGroup[] {
  const combined = shares.periods[0]
  const withData = shares.sites.map((_, i) => i).filter((i) => shares.periods.some((p) => p.cells[i] !== null))
  let kept = withData
  let folded: number[] = []
  if (withData.length > MAX_PIE_PARTS) {
    const ranked = [...withData].sort((a, b) => (combined?.cells[b]?.total ?? 0) - (combined?.cells[a]?.total ?? 0) || a - b)
    const keep = new Set(ranked.slice(0, MAX_PIE_PARTS - 1))
    kept = withData.filter((i) => keep.has(i))
    folded = withData.filter((i) => !keep.has(i))
  }
  const groups: PieGroup[] = kept.map((i, slot) => ({
    name: shares.sites[i],
    sites: [i],
    other: false,
    color: theme.series[slot],
  }))
  if (folded.length > 0) {
    groups.push({ name: `Other (${folded.length} sites)`, sites: folded, other: true, color: theme.other })
  }
  return groups
}

/** A group's value and share in a period (the sum over its sites), or null when none of them has a value. */
export function groupFigures(g: PieGroup, p: SiteSharePeriod, metric: Metric): { value: number; share: number | null } | null {
  let value = 0
  let share = 0
  let any = false
  let anyShare = false
  for (const i of g.sites) {
    const v = cellValue(p.cells[i], metric)
    if (v === null) continue
    any = true
    value += v
    const s = cellShare(p.cells[i], metric)
    if (s !== null) {
      share += s
      anyShare = true
    }
  }
  return any ? { value, share: anyShare ? share : null } : null
}

/* ------------------------------------------------------------------ */
/* Layout                                                              */
/* ------------------------------------------------------------------ */

export interface PieCell {
  /** Centre of the pie and its radius (px). */
  cx: number
  cy: number
  r: number
  /** Centre of the title block above the pie, and its top (px). */
  tx: number
  ty: number
  /** Top-left corner and width of the list of slices under the pie (px). */
  lx: number
  ly: number
  lw: number
}

export interface PieLayout {
  cols: number
  rows: number
  cells: PieCell[]
  /** Width the title and subtitle wrap at (px). */
  textWidth: number
  /** Line heights of the title and subtitle, and the step between list rows (px). */
  titleLine: number
  subLine: number
  listLine: number
  /** Height the layout needs (px), including the frame's top and bottom. */
  height: number
}

/** Text above a pie: its title ("2024–25 (in progress, 45%)") and the whole it divides ("12,345 users"). */
export interface PieHead {
  title: string
  sub: string
}

/** Lines a text takes when word-wrapped at `width` px (a rough width per character; wrapping is ECharts' own). */
export function wrappedLines(text: string, font: number, bold: boolean, width: number): number {
  const per = font * (bold ? 0.62 : 0.56)
  const max = Math.max(1, Math.floor(width / per))
  let lines = 1
  let len = 0
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (len > 0 && len + 1 + word.length > max) {
      lines++
      len = word.length
    } else {
      len += (len > 0 ? 1 : 0) + word.length
    }
  }
  return lines
}

/** Widest list under a pie (px): wider reads as a table row, not a key. */
const MAX_LIST_WIDTH = 240

/**
 * Spread the pies over the frame: as many columns as fit on screen, or the largest pies that fit an export image.
 * Each cell stacks the title block (as tall as its longest wrapped title and subtitle), the pie and a list of
 * `listRows` rows, so text never runs into a neighbour or into a pie.
 */
export function pieLayout(heads: PieHead[], listRows: number, frame: Frame): PieLayout {
  const n = heads.length
  const font = frame.font
  const width = (frame.width && frame.width > 0 ? frame.width : DEFAULT_WIDTH) - 2 * frame.side
  const gap = Math.round(font * 1.4)
  const titleLine = Math.round((font + 1) * 1.3)
  const subLine = Math.round((font - 1) * 1.35)
  const listLine = Math.round(font * 1.5)
  const listGap = Math.round(font * 0.8)
  const listH = listRows > 0 ? listGap + listRows * listLine : 0
  const headFor = (cellW: number) => {
    const w = cellW - 12
    let t = 1
    let sub = 1
    for (const h of heads) {
      t = Math.max(t, wrappedLines(h.title, font + 1, true, w))
      sub = Math.max(sub, wrappedLines(h.sub, font - 1, false, w))
    }
    return t * titleLine + 4 + sub * subLine + 8
  }
  let cols: number
  let rows: number
  let r: number
  let head: number
  let cellH: number
  // Room above the first row on screen (an export's frame.top already leaves it).
  const lead = frame.export ? 0 : 4
  if (frame.export && frame.height) {
    const avail = frame.height - frame.top - frame.bottom
    cols = 1
    rows = n
    r = 0
    head = headFor(width)
    for (let c = 1; c <= Math.max(1, n); c++) {
      const rr = Math.ceil(n / c)
      const h = headFor(width / c)
      const cand = Math.min(width / c / 2 - gap, (avail / rr - h - listH - gap) / 2, 210)
      if (cand > r + 0.5) {
        r = cand
        cols = c
        rows = rr
        head = h
      }
    }
    r = Math.max(24, Math.floor(r))
    cellH = avail / rows
  } else {
    const minCell = font * 12.5
    if (n > 1 && width < 2 * minCell && width >= font * 18) {
      // A phone: one pie per row with its list beside it, not below, so a run of seasons stays short.
      const sideR = Math.max(28, Math.min(70, Math.floor(width * 0.22)))
      const sideHead = headFor(width)
      const block = Math.max(2 * sideR, listRows * listLine)
      const rowH = sideHead + block + gap
      const listX = frame.side + 4 + 2 * sideR + Math.round(font * 1.3)
      const sideW = Math.max(40, Math.min(frame.side + width - listX, MAX_LIST_WIDTH))
      const sideCells: PieCell[] = []
      for (let i = 0; i < n; i++) {
        const top = frame.top + lead + i * rowH
        const mid = top + sideHead + block / 2
        sideCells.push({
          cx: frame.side + 4 + sideR,
          cy: mid,
          r: sideR,
          tx: frame.side + width / 2,
          ty: top,
          lx: listX,
          ly: Math.round(mid - (listRows * listLine) / 2),
          lw: sideW,
        })
      }
      return {
        cols: 1,
        rows: n,
        cells: sideCells,
        textWidth: Math.max(40, Math.floor(width - 12)),
        titleLine,
        subLine,
        listLine,
        height: frame.top + lead + n * rowH + frame.bottom,
      }
    }
    const maxCols = Math.max(1, Math.min(n, Math.floor(width / minCell)))
    rows = Math.ceil(n / maxCols)
    cols = Math.ceil(n / rows)
    head = headFor(width / cols)
    r = Math.max(28, Math.min(Math.floor(width / cols / 2 - gap), 110))
    cellH = head + 2 * r + listH + gap
  }
  const cellW = width / cols
  const lw = Math.max(40, Math.min(Math.floor(cellW - 12), MAX_LIST_WIDTH))
  const cells: PieCell[] = []
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols)
    const col = i % cols
    const inRow = Math.min(cols, n - row * cols)
    const x = frame.side + (cols - inRow) * (cellW / 2) + cellW * (col + 0.5)
    const top = frame.top + lead + row * cellH
    // In an export the rows share the height; centre each pie, its title and its list in their row.
    const pad = frame.export ? Math.max(0, (cellH - head - 2 * r - listH - gap) / 2) : 0
    const cy = top + pad + head + r
    cells.push({ cx: x, cy, r, tx: x, ty: top + pad, lx: Math.round(x - lw / 2), ly: Math.round(cy + r + listGap), lw })
  }
  return {
    cols,
    rows,
    cells,
    textWidth: Math.max(40, Math.floor(cellW - 12)),
    titleLine,
    subLine,
    listLine,
    height: frame.top + lead + rows * cellH + frame.bottom,
  }
}

/* ------------------------------------------------------------------ */
/* Text                                                                */
/* ------------------------------------------------------------------ */

function listNames(names: string[]): string {
  if (names.length <= 1) return names.join('')
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** "All seasons combined" / "All years combined". */
export function combinedLabel(noun: string): string {
  return `All ${noun.toLowerCase()}s combined`
}

/** Title of a pie: "All seasons combined", or the season label with its All-sites status. */
function pieTitle(p: SiteSharePeriod, row: SeasonTotalRow | undefined, noun: string): string {
  return p.seasonKey === null ? combinedLabel(noun) : seasonDisplay(p.label ?? String(p.seasonKey), row)
}

/** The whole under a pie's title: "12,345 users", or the site averages added together. */
function wholeText(p: SiteSharePeriod, metric: Metric): string {
  const w = periodWhole(p, metric)
  if (metric === 'avg') return w === null || w <= 0 ? 'No complete days' : `${formatAvg(w)} users per complete day, site averages added together`
  return w === null || w <= 0 ? 'No users counted' : `${formatTotal(w)} users`
}

/** "All seasons combined, 2022–23 and 2023–24", or "5 of the 9 pies" when that list is long. */
function piesText(titles: string[], of: number): string {
  return titles.length <= 3 ? listNames(titles) : `${titles.length} of the ${of} pies`
}

/* ------------------------------------------------------------------ */
/* Builder                                                             */
/* ------------------------------------------------------------------ */

interface Pie {
  period: SiteSharePeriod
  title: string
}

/** The pies to draw: all seasons combined, then the most recent seasons (only the season when there is just one). */
export function sharePies(
  analysis: Pick<AnalysisResult, 'periodNoun'>,
  scope: Pick<ScopeAnalysis, 'seasonTotals'>,
  shares: SiteShares,
): { pies: Pie[]; capped: boolean; total: number } {
  const noun = analysis.periodNoun
  const rows = new Map(scope.seasonTotals.map((r) => [r.seasonKey, r]))
  const seasons = shares.periods.slice(1)
  const { shown, capped, total } = capSeasons(seasons)
  const list = seasons.length === 1 ? shown : [shares.periods[0], ...shown]
  return {
    pies: list.map((p) => ({ period: p, title: pieTitle(p, p.seasonKey === null ? undefined : rows.get(p.seasonKey), noun) })),
    capped,
    total,
  }
}

function buildNotes(o: {
  analysis: AnalysisResult
  scope: ScopeAnalysis
  shares: SiteShares
  groups: PieGroup[]
  pies: Pie[]
  metric: Metric
  capped: boolean
  totalSeasons: number
}): { notes: string[]; cautions: string[] } {
  const { analysis, scope, shares, groups, pies, metric } = o
  const noun = analysis.periodNoun
  const n = noun.toLowerCase()
  const cautions: string[] = []

  // Coverage differences among the sites drawn make their totals unfair to compare.
  const uneven = pies.filter((p) => (coverageSpread(p.period, metric)?.spread ?? 0) > SHARE_COVERAGE_SPREAD + 1e-9).map((p) => p.title)
  if (uneven.length > 0) {
    const where = piesText(uneven, pies.length)
    cautions.push(
      metric === 'total'
        ? `In ${where}, the sites' coverage differs by more than 5 points, so their totals are not like-for-like: a site with fewer hours recorded gets a smaller slice. “Avg per complete day” compares the sites on days with full data.`
        : `In ${where}, the coverage of the sites shown differs by more than 5 points, so their averages come from different days, and seasonal differences can still affect the comparison.`,
    )
  }

  // Short notes first: an export keeps only the first lines of a long footnote.
  const notes = [COUNTER_PASSES_NOTE]
  const other = groups.find((g) => g.other)
  if (other) {
    notes.push(`Other: ${listNames(other.sites.map((i) => shares.sites[i]))}, the sites with the fewest users over all ${n}s.`)
  }
  if (o.capped) notes.push(capNote(noun, o.totalSeasons))
  const included = new Set(scope.sites)
  const outside = analysis.scopes.filter((s) => !s.isAll && s.seasonKeys.length > 0 && !included.has(s.scope)).map((s) => s.label)
  if (outside.length > 0) notes.push(`Not in the All-sites totals, so not shown: ${listNames(outside)}.`)
  const withData = new Set(sitesWithShareData(shares))
  const noData = shares.sites.filter((s) => !withData.has(s))
  if (noData.length > 0) notes.push(`No data inside the ${n} dates: ${listNames(noData)}.`)

  // Sites missing from some pies (no data, or no complete day for averages).
  const missing: string[] = []
  shares.sites.forEach((site, i) => {
    if (!withData.has(site)) return
    const absent = pies.filter((p) => cellValue(p.period.cells[i], metric) === null).map((p) => p.title)
    if (absent.length > 0) missing.push(`${site} (${listNames(absent)})`)
  })
  if (missing.length > 0) {
    notes.push(
      metric === 'avg'
        ? `Left out where a site has no complete day: ${missing.join('; ')}.`
        : `Left out where a site has no data: ${missing.join('; ')}.`,
    )
  }
  return { notes, cautions }
}

function tipFor(o: {
  theme: ChartTheme
  shares: SiteShares
  pies: Pie[]
  groups: PieGroup[]
  metric: Metric
  noun: string
}): (params: unknown) => string {
  return (params) => {
    const q = asParams(params)[0] as { seriesIndex?: number; data?: { group?: number } } | undefined
    const pie = o.pies[q?.seriesIndex ?? -1]
    const g = o.groups[q?.data?.group ?? -1]
    if (!pie || !g) return ''
    const f = groupFigures(g, pie.period, o.metric)
    if (!f) return ''
    const rows = [
      {
        color: g.color,
        value: formatPct(f.share, 1),
        label: o.metric === 'avg' ? 'of the site averages added together' : 'of All sites',
      },
      { value: o.metric === 'avg' ? formatAvg(f.value) : formatTotal(f.value), label: o.metric === 'avg' ? 'users per complete day' : 'users' },
    ]
    const footer = [pie.title]
    if (g.other) {
      footer.push(`Other: ${listNames(g.sites.map((i) => o.shares.sites[i]))}`)
    } else {
      const c = pie.period.cells[g.sites[0]] as SiteShareCell
      footer.push(`Coverage ${formatPct(c.coverage, 1)} · ${formatTotal(c.completeDays)} complete days of ${formatTotal(pie.period.daysInWindow)}`)
    }
    return tooltipHtml(o.theme, g.name, rows, footer)
  }
}

export function siteShareOption(o: {
  theme: ChartTheme
  frame: Frame
  pies: Pie[]
  groups: PieGroup[]
  shares: SiteShares
  metric: Metric
  noun: string
  layout: PieLayout
}): Obj {
  const { theme, frame, pies, groups, metric, layout } = o
  const font = frame.font
  const titles = pies.map((p, i) => {
    const cell = layout.cells[i]
    return {
      text: p.title,
      subtext: wholeText(p.period, metric),
      left: cell.tx,
      top: cell.ty,
      textAlign: 'center',
      padding: 0,
      itemGap: 4,
      textStyle: {
        color: theme.textPrimary,
        fontSize: font + 1,
        fontWeight: p.period.seasonKey === null ? 700 : 600,
        fontFamily: theme.fontFamily,
        lineHeight: layout.titleLine,
        width: layout.textWidth,
        overflow: 'break',
      },
      subtextStyle: {
        color: theme.textSecondary,
        fontSize: font - 1,
        fontFamily: theme.fontFamily,
        lineHeight: layout.subLine,
        width: layout.textWidth,
        overflow: 'break',
      },
    }
  })
  const series = pies.map((p, i) => {
    const cell = layout.cells[i]
    const data: Obj[] = []
    groups.forEach((g, gi) => {
      const f = groupFigures(g, p.period, metric)
      if (!f || !(f.value > 0)) return
      data.push({ name: g.name, value: f.value, share: f.share, group: gi, itemStyle: { color: g.color } })
    })
    if (data.length === 0) {
      // Nothing to divide: a quiet empty disc under the "No users counted" / "No complete days" subtitle.
      return {
        type: 'pie',
        name: p.title,
        center: [cell.cx, cell.cy],
        radius: [0, cell.r],
        silent: true,
        animation: false,
        label: { show: false },
        labelLine: { show: false },
        tooltip: { show: false },
        data: [{ name: '', value: 1, itemStyle: { color: theme.grid } }],
      }
    }
    return {
      type: 'pie',
      name: p.title,
      center: [cell.cx, cell.cy],
      radius: [0, cell.r],
      startAngle: 90,
      clockwise: true,
      stillShowZeroSum: false,
      // 2px surface gap between slices.
      itemStyle: { borderColor: theme.surface, borderWidth: 2 },
      // The list under the pie carries the names and shares; nothing is printed on the slices.
      label: { show: false },
      labelLine: { show: false },
      emphasis: { scale: true, scaleSize: 4, label: { show: false } },
      data,
    }
  })
  return {
    ...baseOption(theme, frame),
    title: titles,
    legend: pies.map((p, i) => sliceList(o, p, layout.cells[i], layout.listLine)),
    tooltip: tooltip(theme, 'item', tipFor(o)),
    series,
  }
}

/** Rich-text markup is "{style|text}": keep a site name from closing or opening a block. */
function richSafe(s: string): string {
  return s.replace(/[{}]/g, (c) => (c === '{' ? '(' : ')'))
}

/**
 * The list under one pie: a swatch, the name (shortened with "…" to fit) and the share of each slice, in pie order.
 * Drawn with an ECharts legend limited to that pie's slices, not clickable, so hovering a row highlights its slice.
 */
function sliceList(o: { theme: ChartTheme; frame: Frame; groups: PieGroup[]; metric: Metric }, p: Pie, cell: PieCell, listLine: number): Obj {
  const { theme, frame, groups, metric } = o
  const font = frame.font
  const rows = groups
    .map((g) => ({ g, f: groupFigures(g, p.period, metric) }))
    .filter((x): x is { g: PieGroup; f: { value: number; share: number | null } } => x.f !== null && x.f.value > 0)
  const swatch = Math.round(font * 0.85)
  const valueW = Math.ceil(font * 3.1)
  const nameW = Math.max(font * 3, cell.lw - swatch - 5 - valueW - 4)
  const maxChars = Math.max(4, Math.floor(nameW / (font * 0.56)))
  const label = new Map(
    rows.map(({ g, f }) => {
      const name = g.name.length > maxChars ? `${g.name.slice(0, maxChars - 1).trimEnd()}…` : g.name
      return [g.name, `{n|${richSafe(name)}}{v|${formatPct(f.share)}}`]
    }),
  )
  const text = { fontSize: font, fontFamily: theme.fontFamily, lineHeight: listLine - 4 }
  return {
    show: rows.length > 0,
    type: 'plain',
    orient: 'vertical',
    left: cell.lx,
    top: cell.ly,
    padding: 0,
    itemGap: 4,
    itemWidth: swatch,
    itemHeight: swatch,
    icon: 'roundRect',
    selectedMode: false,
    data: rows.map(({ g }) => ({ name: g.name, itemStyle: { color: g.color } })),
    formatter: (name: string) => label.get(name) ?? richSafe(name),
    textStyle: {
      ...text,
      color: theme.textPrimary,
      rich: {
        n: { ...text, width: nameW, color: theme.textPrimary },
        v: { ...text, width: valueW, align: 'right', fontWeight: 600, color: theme.textPrimary },
      },
    },
  }
}

export function buildSiteShare(input: ChartInput, frame: Frame): ChartModel {
  const { analysis, scope, theme, metric } = input
  const noun = analysis.periodNoun
  const base = {
    id: 'A10' as const,
    title: chartTitle('A10', noun),
    definition: chartDefinition('A10', noun, metric, analysis.season.weekStart),
    seasonText: '',
    height: 320,
  }
  const emptyModel = (empty: { title: string; body?: string }): ChartModel => ({
    ...base,
    empty,
    option: null,
    legend: [],
    notes: [COUNTER_PASSES_NOTE],
    cautions: [],
    ariaLabel: `${base.title}: ${empty.title}`,
  })
  if (!scope.isAll) return emptyModel(ALL_SITES_ONLY_EMPTY)
  const scopeEmptyState = scopeEmpty(scope, noun)
  if (scopeEmptyState) return emptyModel(scopeEmptyState)
  const shares = siteShares(analysis, scope)
  if (sitesWithShareData(shares).length < 2) return emptyModel(needTwoSites(noun))
  if (metric === 'avg' && shares.periods.every((p) => p.avgSum === null)) return emptyModel(noCompleteDaysAnyPeriod(noun))

  const { pies, capped, total } = sharePies(analysis, scope, shares)
  const groups = pieGroups(shares, theme)
  const layout = pieLayout(
    pies.map((p) => ({ title: p.title, sub: wholeText(p.period, metric) })),
    groups.length,
    frame,
  )
  const seasons = pies.filter((p) => p.period.seasonKey !== null).map((p) => ({ label: p.period.label ?? '' }))
  const seasonText = pies.length > 1 ? `${combinedLabel(noun)} and ${seasonRangeText(seasons)}` : seasonRangeText(seasons)
  const legend: LegendItem[] = groups.map((g) => ({ name: g.name, color: g.color, mark: 'bar' }))
  const { notes, cautions } = buildNotes({ analysis, scope, shares, groups, pies, metric, capped, totalSeasons: total })
  // The combined pie in full, then the largest part of each season; the table view has every value.
  const partsOf = (p: Pie) =>
    groups
      .map((g) => ({ g, f: groupFigures(g, p.period, metric) }))
      .filter((x): x is { g: PieGroup; f: { value: number; share: number | null } } => x.f !== null && x.f.value > 0)
  const [first, ...rest] = pies
  const firstText = `${first.title}: ${partsOf(first).map((x) => `${x.g.name} ${formatPct(x.f.share)}`).join(', ') || wholeText(first.period, metric)}.`
  const largest = rest
    .map((p) => {
      const top = partsOf(p).sort((a, b) => b.f.value - a.f.value)[0]
      return top ? `${p.title} ${top.g.name} ${formatPct(top.f.share)}` : null
    })
    .filter(Boolean)
  const measure = metric === 'avg' ? 'average users per complete day' : 'total users'
  const aria = [
    `${base.title}, by ${measure}.`,
    firstText,
    largest.length ? `Largest share in each ${noun.toLowerCase()}: ${largest.join('; ')}.` : '',
    'Use the table view for every value.',
  ]
    .filter(Boolean)
    .join(' ')
  return {
    ...base,
    seasonText,
    height: layout.height,
    empty: null,
    option: siteShareOption({ theme, frame, pies, groups, shares, metric, noun, layout }),
    legend,
    notes,
    cautions,
    ariaLabel: aria,
  }
}

/**
 * A7 Year/season-to-year/season change (SPEC §6.2): diverging columns of the like-for-like Δ% per pair of
 * consecutive seasons (blue up, red down, neutral baseline). Pairs without enough overlap show their state as a label
 * at the baseline instead of a column. The raw Δ% (full-season totals) is drawn as a grey diamond only when both
 * seasons are comparable (rawComparable); otherwise it stays in the table with "not comparable: partial season" (the
 * tooltip gives that reason, never the figure). When no pair has a column or a diamond, the chart is a specific empty
 * state instead of blank axes, so exports skip it.
 */
import { formatChangePct, formatPct, formatTotal } from '../../lib/format'
import type { SeasonChangeRow } from '../../lib/types'
import type { ChartTheme } from '../theme'
import { asParams, barItemStyle, barSeries, baseOption, categoryAxis, gridFor, tooltip, tooltipHtml, valueAxis, type TipRow } from './common'
import { capNote, capSeasons, scopeSeasons, seasonRangeText } from './seasons'
import { chartDefinition, chartTitle, needConsecutiveSeasons, needTwoSeasons, scopeEmpty } from './text'
import type { ChartEmpty, ChartInput, ChartModel, Frame, LegendItem } from './types'

/** Why a pair has no like-for-like value, or null when it has one. */
export function lflState(r: SeasonChangeRow): string | null {
  if (!(r.lflFullDayEquivalents > 0)) return 'No overlapping period to compare'
  if (!r.lflSufficient) return `Not enough overlap (${Math.floor(r.lflFullDayEquivalents)} days)`
  if (r.lflChangePct === null) return 'Nothing to compare with (previous total is 0)'
  return null
}

export function rawState(r: SeasonChangeRow, noun: string): string | null {
  if (!r.rawComparable) return `not comparable: partial ${noun}`
  if (r.changePct === null) return 'nothing to compare with (previous total is 0)'
  return null
}

function upperFirst(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** True when a pair draws something: a like-for-like column or a raw diamond. */
export function pairDrawable(r: SeasonChangeRow, noun: string): boolean {
  return lflState(r) === null || rawState(r, noun) === null
}

/** SPEC §6.2 A7 overlap threshold (LFL_MIN_FULL_DAYS in src/lib/analyze.ts, not imported to keep the engine out of the UI bundle). */
const MIN_OVERLAP_DAYS = 28

/** Plain-language reason a pair has no like-for-like value (for the empty state body). */
function lflReason(r: SeasonChangeRow, noun: string): string {
  if (!(r.lflFullDayEquivalents > 0)) return `no dates were recorded in both ${noun}s`
  if (!r.lflSufficient) return `only ${Math.floor(r.lflFullDayEquivalents)} full days were recorded in both ${noun}s (at least ${MIN_OVERLAP_DAYS} are needed)`
  return `the earlier ${noun} has no users in the period recorded in both`
}

/**
 * Empty state when no pair has anything to draw (SPEC §7.6: a specific empty state, not blank axes; §8.1: such a chart
 * is skipped by exports). The title is the pairs' shared state (SPEC §6.2 A7 wording); the body explains each pair.
 */
export function nothingToCompare(pairs: ChangePair[], noun: string): ChartEmpty {
  const states = pairs.map((p) => lflState(p.row) ?? 'Nothing to compare')
  const title = states.every((t) => t === states[0]) ? states[0] : `No two ${noun}s can be compared`
  const why = pairs.map((p) => `${p.label} vs ${p.prevLabel}: ${lflReason(p.row, noun)}.`)
  const raw = pairs.some((p) => !p.row.rawComparable)
    ? `The raw change (full ${noun} totals) is only drawn when both ${noun}s have at least 90% coverage, within 5 points of each other.`
    : ''
  return { title, body: [...why, raw, 'Choose Table to see every figure.'].filter(Boolean).join(' ') }
}

function pctAxis(v: number): string {
  if (v === 0) return '0%'
  return `${v > 0 ? '+' : '−'}${Math.abs(Math.round(v * 10) / 10)}%`
}

/**
 * Something drawn at value `at` that needs free space inside the plot: `up` / `down` are the shares of the plot height
 * it needs above / below `at` (a column's value label beyond its end, a state label above the baseline, half a raw
 * marker either side).
 */
export interface AxisNeed {
  at: number
  up: number
  down: number
}

/** ECharts' nice interval: 1, 2, 3, 5 or 10 times a power of ten. */
function niceStep(rough: number): number {
  const mag = 10 ** Math.floor(Math.log10(rough))
  const f = rough / mag
  return (f < 1.5 ? 1 : f < 2.5 ? 2 : f < 4 ? 3 : f < 7 ? 5 : 10) * mag
}

/** k × step without floating-point noise (0.30000000000000004 → 0.3). */
const onStep = (k: number, step: number) => Number((k * step).toPrecision(12))

/**
 * Value axis range for the change chart: nice ticks (about 5 intervals) that always include 0, extended a step at a
 * time until every need fits inside the plot. Without this, the axis hugged the data, so the label under the lowest
 * decrease column was drawn over the season names below the plot (and a label above the highest column could run
 * into the axis name).
 */
export function changeAxisRange(needs: AxisNeed[]): { min: number; max: number; interval: number } {
  const lo = Math.min(0, ...needs.map((n) => n.at))
  let hi = Math.max(0, ...needs.map((n) => n.at))
  if (hi === lo) hi = lo + 10
  let step = niceStep((hi - lo) / 5)
  for (let tries = 1; ; tries++) {
    const range = fitAxis(needs, lo, hi, step)
    // Growing for the labels can leave too many gridlines (a 3-line state label on a 10% step): use a wider step.
    const wider = niceStep((range.max - range.min) / 5)
    if ((range.max - range.min) / step <= 7.5 || !(wider > step) || tries === 4) return range
    step = wider
  }
}

function fitAxis(needs: AxisNeed[], lo: number, hi: number, step: number): { min: number; max: number; interval: number } {
  let kMin = Math.floor(lo / step + 1e-9)
  let kMax = Math.ceil(hi / step - 1e-9)
  for (let i = 0; i < 50; i++) {
    const span = (kMax - kMin) * step
    const top = Math.max(...needs.map((n) => n.at + n.up * span))
    const bottom = Math.min(...needs.map((n) => n.at - n.down * span))
    const growUp = top > kMax * step + 1e-9
    const growDown = bottom < kMin * step - 1e-9
    if (!growUp && !growDown) break
    if (growUp) kMax++
    if (growDown) kMin--
  }
  return { min: onStep(kMin, step), max: onStep(kMax, step), interval: step }
}

/**
 * Plot height assumed when turning label sizes into shares of it: a little less than the real plot (about 230 px of the
 * 320 px card on screen, about 540 px of the 900 px export), so labels get at least the room they need.
 */
const plotPx = (frame: Frame) => (frame.export ? 480 : 210)
/** ECharts' default gap between a column's end and its label. */
const LABEL_GAP = 5
/** Width of a state label ("Not enough overlap (23 days)"), which wraps onto several lines. */
const stateLabelWidth = (frame: Frame) => (frame.export ? 200 : 110)

function shareOfPlot(frame: Frame, lines: number): number {
  return (LABEL_GAP + lines * frame.font * 1.3) / plotPx(frame)
}

/** The raw-change diamond, 13px with a 2px surface ring. */
const RAW_SYMBOL = 13

/** Lines a wrapped state label takes, erring high (average character width taken as 0.65 em). */
function stateLines(frame: Frame, text: string): number {
  return Math.max(1, Math.ceil((text.length * 0.65 * frame.font) / stateLabelWidth(frame)))
}

export interface ChangePair {
  row: SeasonChangeRow
  label: string
  prevLabel: string
}

export function seasonChangeOption(theme: ChartTheme, frame: Frame, pairs: ChangePair[], noun: string): Record<string, unknown> {
  const lfl = pairs.map(({ row }) => {
    const state = lflState(row)
    if (state) {
      return {
        value: 0,
        itemStyle: { color: 'transparent' },
        label: {
          show: true,
          position: 'top',
          color: theme.textSecondary,
          fontSize: frame.font,
          width: stateLabelWidth(frame),
          overflow: 'break',
          formatter: () => state,
        },
      }
    }
    const v = (row.lflChangePct as number) * 100
    const negative = v < 0
    return {
      value: v,
      itemStyle: barItemStyle(negative ? theme.divergingNeg : theme.divergingPos, { negative }),
      label: {
        show: true,
        position: negative ? 'bottom' : 'top',
        color: theme.textSecondary,
        fontSize: frame.font,
        formatter: () => formatChangePct(row.lflChangePct, 1),
      },
    }
  })
  const series: Record<string, unknown>[] = [barSeries('Like-for-like change', lfl, theme.divergingPos, { barMaxWidth: 24 })]
  const raw = pairs.map(({ row }, i) => (rawState(row, noun) === null ? [i, (row.changePct as number) * 100] : [i, null]))
  const valueLabel = shareOfPlot(frame, 1)
  const halfMarker = (RAW_SYMBOL / 2 + 2) / plotPx(frame)
  const needs: AxisNeed[] = pairs.flatMap(({ row }, i): AxisNeed[] => {
    const state = lflState(row)
    const v = (row.lflChangePct ?? 0) * 100
    const column: AxisNeed = state
      ? { at: 0, up: shareOfPlot(frame, stateLines(frame, state)), down: 0 }
      : { at: v, up: v < 0 ? 0 : valueLabel, down: v < 0 ? valueLabel : 0 }
    const r = raw[i][1]
    return r === null ? [column] : [column, { at: r, up: halfMarker, down: halfMarker }]
  })
  const range = changeAxisRange(needs)
  if (raw.some((p) => p[1] !== null)) {
    series.push({
      type: 'scatter',
      name: 'Raw change (full totals)',
      data: raw,
      symbol: 'diamond',
      symbolSize: RAW_SYMBOL,
      // Beside the column (not on it), so it never covers the column's label.
      symbolOffset: [frame.export ? 34 : 26, 0],
      z: 5,
      itemStyle: { color: theme.textSecondary, borderColor: theme.surface, borderWidth: 2 },
      emphasis: { scale: 1.2 },
    })
  }
  return {
    ...baseOption(theme, frame),
    grid: gridFor(frame, { top: frame.font + 4 }),
    xAxis: categoryAxis(
      theme,
      frame,
      pairs.map((p) => `${p.label}\nvs ${p.prevLabel}`),
      { interval: 0 },
    ),
    yAxis: { ...valueAxis(theme, frame, 'Change, like-for-like (%)', { formatter: pctAxis }), ...range },
    tooltip: tooltip(
      theme,
      'axis',
      (p) => {
        const pair = pairs[asParams(p)[0]?.dataIndex ?? 0]
        if (!pair) return ''
        const r = pair.row
        const ls = lflState(r)
        const rs = rawState(r, noun)
        const color = (r.lflChangePct ?? 0) < 0 ? theme.divergingNeg : theme.divergingPos
        const rows: TipRow[] = [
          {
            color: ls ? undefined : color,
            value: ls ?? formatChangePct(r.lflChangePct, 1),
            label: ls ? undefined : 'like-for-like',
            detail: ls ? undefined : `${formatTotal(r.lflPrevTotal)} → ${formatTotal(r.lflTotal)} users over ${formatTotal(r.lflDays)} overlapping days`,
          },
          // A raw Δ% that is not comparable is table-only (SPEC §6.2 A7): the tooltip names the reason instead.
          {
            color: rs ? undefined : theme.textSecondary,
            value: rs ? upperFirst(rs) : formatChangePct(r.changePct, 1),
            label: 'raw (full totals)',
            detail: `${formatTotal(r.prevTotal)} → ${formatTotal(r.total)} users · coverage ${formatPct(r.prevCoverage)} → ${formatPct(r.coverage)}`,
          },
        ]
        const footer = r.lflSitesWithoutOverlap?.length ? [`No overlap, so not in like-for-like: ${r.lflSitesWithoutOverlap.join(', ')}`] : []
        return tooltipHtml(theme, `${pair.label} vs ${pair.prevLabel}`, rows, footer)
      },
      'shadow',
    ),
    series,
  }
}

export function buildSeasonChange(input: ChartInput, frame: Frame): ChartModel {
  const { analysis, scope, theme } = input
  const noun = analysis.periodNoun
  const seasons = scopeSeasons(analysis, scope)
  const { shown, capped, total } = capSeasons(seasons)
  const base = {
    id: 'A7' as const,
    title: chartTitle('A7', noun),
    definition: chartDefinition('A7', noun, input.metric, analysis.season.weekStart),
    seasonText: seasonRangeText(shown),
    height: 320,
  }
  const empty =
    scopeEmpty(scope, noun) ??
    (scope.seasonKeys.length < 2 ? needTwoSeasons(noun) : scope.seasonChange.length === 0 ? needConsecutiveSeasons(noun) : null)
  if (empty) return { ...base, empty, option: null, legend: [], notes: [], cautions: [], ariaLabel: `${base.title}: ${empty.title}` }
  const labels = new Map(analysis.seasons.map((s) => [s.key, s.label]))
  const shownKeys = new Set(shown.map((s) => s.key))
  const pairs: ChangePair[] = scope.seasonChange
    .filter((r) => shownKeys.has(r.seasonKey) && shownKeys.has(r.prevSeasonKey))
    .map((row) => ({ row, label: labels.get(row.seasonKey) ?? String(row.seasonKey), prevLabel: labels.get(row.prevSeasonKey) ?? String(row.prevSeasonKey) }))
  const n = noun.toLowerCase()
  const nothing =
    pairs.length === 0 ? needConsecutiveSeasons(noun) : pairs.every((p) => !pairDrawable(p.row, n)) ? nothingToCompare(pairs, n) : null
  if (nothing) return { ...base, empty: nothing, option: null, legend: [], notes: [], cautions: [], ariaLabel: `${base.title}: ${nothing.title}` }
  const legend: LegendItem[] = []
  const drawn = pairs.filter((p) => lflState(p.row) === null).map((p) => p.row.lflChangePct as number)
  if (drawn.some((v) => v >= 0)) legend.push({ name: 'Increase', color: theme.divergingPos, mark: 'bar' })
  if (drawn.some((v) => v < 0)) legend.push({ name: 'Decrease', color: theme.divergingNeg, mark: 'bar' })
  const anyRaw = pairs.some((p) => rawState(p.row, n) === null)
  if (anyRaw) legend.push({ name: `Raw change (full ${n} totals)`, color: theme.textSecondary, mark: 'diamond' })
  const notes: string[] = []
  if (pairs.some((p) => !p.row.rawComparable)) {
    notes.push(
      `The raw change (full ${n} totals) is only drawn when both ${n}s have at least 90% coverage, within 5 points of each other. The table lists it for every pair.`,
    )
  }
  if (capped) notes.push(capNote(noun, total))
  const described = pairs.map((p) => `${p.label} vs ${p.prevLabel}: ${lflState(p.row) ?? formatChangePct(p.row.lflChangePct, 1)}`)
  return {
    ...base,
    empty: null,
    option: seasonChangeOption(theme, frame, pairs, n),
    legend,
    notes,
    cautions: [],
    ariaLabel: `${base.title}, like-for-like. ${described.join('; ')}.`,
  }
}

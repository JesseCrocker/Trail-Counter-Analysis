/**
 * ECharts option for the small hourly chart beside a high-day or spike-hour suggestion (SPEC §7.4): users in each
 * hour of the day(s) the suggestion touches as thin columns (several days run on, one after the other), the hours a
 * spike suggestion would exclude in the suggestion colour (the timeline's suggestion marker colour), and a typical
 * day nearby as a dashed grey line for comparison. Compact: no axis name, few labels, the tooltip carries the figures.
 * The tooltip is a two-line readout placed beside the chart (left of it, or above it when the layout is stacked), so
 * it never covers the small plot it describes.
 *
 * Pure: no DOM, no echarts import (types only). Hours without an hourly record are gaps, never 0. Times are naive
 * wall-clock ms (SPEC §3).
 */
import { formatAvg, formatTotal } from '../lib/format'
import { formatDateHuman, MONTH_SHORT, parts } from '../lib/time'
import type { Ms, SuggestionDayProfile } from '../lib/types'
import type { EChartsOption } from './echarts'
import { asParams, barItemStyle, barSeries, baseOption, categoryAxis, escapeHtml, gridFor, LINE_WIDTH, tooltip, valueAxis } from './options/common'
import { hourLabel, hourRange } from './options/hourOfDay'
import type { Frame } from './options/types'
import type { ChartTheme } from './theme'

/** One day of the chart: its profile and the hours (0–23) to draw in the suggestion colour (null: none). */
export interface SuggestionHoursDay {
  profile: SuggestionDayProfile
  highlight: readonly boolean[] | null
}

/** One column of the chart. */
export interface HourSlot {
  /** 00:00 of the day. */
  date: Ms
  hour: number
  value: number | null
  typical: number | null
  highlighted: boolean
}

/** Small type for the compact chart. */
const FRAME: Frame = { export: false, font: 11, top: 0, bottom: 0, side: 0 }

/** Dash pattern of the typical-day line (the non-colour cue that sets it apart from the columns). */
export const TYPICAL_DASH = [4, 3]

/** "12" for whole numbers, "12.5" for halved counts and medians. */
export function formatUsers(v: number): string {
  return Number.isInteger(v) ? formatTotal(v) : formatAvg(v)
}

function usersWord(v: number): string {
  return v === 1 ? 'user' : 'users'
}

/** "Jan 14" */
function monthDay(ms: Ms): string {
  const p = parts(ms)
  return `${MONTH_SHORT[p.month - 1]} ${p.day}`
}

/** The days' hours one after the other (24 columns per day). */
export function hourSlots(days: readonly SuggestionHoursDay[]): HourSlot[] {
  return days.flatMap(({ profile, highlight }) =>
    profile.hours.map((value, hour) => ({
      date: profile.date,
      hour,
      value,
      typical: profile.typical?.[hour] ?? null,
      highlighted: highlight?.[hour] ?? false,
    })),
  )
}

/**
 * Which columns get an x-axis label: every 6 hours for a single day, each day's start (as "Jan 15") when there are
 * several.
 */
export function slotLabel(slot: HourSlot, multiDay: boolean): string | null {
  if (multiDay) return slot.hour === 0 ? monthDay(slot.date) : null
  return slot.hour % 6 === 0 ? hourLabel(slot.hour) : null
}

export function slotColor(theme: ChartTheme, slot: Pick<HourSlot, 'highlighted'>): string {
  return slot.highlighted ? theme.series[1] : theme.series[0]
}

/** Where the tooltip goes: left of the chart (chart beside the text) or above it (chart under the text). */
export type TipPlacement = 'left' | 'above'

/** Gap between the chart and its tooltip (px). */
const TIP_GAP = 8

/**
 * Tooltip position relative to the chart: beside it, never over the plot. Left: vertically centred on the chart, its
 * right edge TIP_GAP left of the chart. Above: centred on the pointer, kept within the chart's width.
 */
export function tipPosition(placement: TipPlacement, pointerX: number, content: [number, number], view: [number, number]): [number, number] {
  const [w, h] = content
  const [vw, vh] = view
  if (placement === 'left') return [-w - TIP_GAP, Math.round((vh - h) / 2)]
  return [Math.round(Math.max(0, Math.min(pointerX - w / 2, vw - w))), -h - TIP_GAP]
}

/** Two-line tooltip: "Jan 14, 03:00–04:00", then users (and "suggested") and the typical day, each keyed by its mark. */
export function tipHtml(theme: ChartTheme, s: HourSlot): string {
  const sec = `color:${theme.textSecondary}`
  const strong = `font-weight:600;color:${theme.textPrimary};font-variant-numeric:tabular-nums`
  const key = (c: string) => `<span style="display:inline-block;width:10px;height:2px;border-radius:1px;background:${c};margin-right:5px;vertical-align:middle"></span>`
  const users =
    s.value === null
      ? `<span style="${sec}">${escapeHtml('No count (not recorded, or excluded)')}</span>`
      : `<span style="${strong}">${escapeHtml(formatUsers(s.value))}</span> <span style="${sec}">${usersWord(s.value)}${s.highlighted ? ', suggested to exclude' : ''}</span>`
  const typical =
    s.typical === null
      ? ''
      : `<span style="margin-left:12px">${key(theme.other)}<span style="${strong}">${escapeHtml(formatUsers(s.typical))}</span> <span style="${sec}">typical</span></span>`
  return (
    `<div style="white-space:nowrap;line-height:1.45">` +
    `<div style="font-weight:600;color:${theme.textPrimary}">${escapeHtml(`${monthDay(s.date)}, ${hourRange(s.hour)}`)}</div>` +
    `<div>${key(slotColor(theme, s))}${users}${typical}</div></div>`
  )
}

export function buildSuggestionHoursOption({
  days,
  theme,
  placement = 'left',
}: {
  days: readonly SuggestionHoursDay[]
  theme: ChartTheme
  placement?: TipPlacement
}): EChartsOption {
  const slots = hourSlots(days)
  const multiDay = days.length > 1
  const hasTypical = slots.some((s) => s.typical !== null)
  const bars = slots.map((s) => ({ value: s.value, itemStyle: { ...barItemStyle(slotColor(theme, s)), borderRadius: [2, 2, 0, 0] } }))
  const series: Record<string, unknown>[] = [barSeries('Users', bars, theme.series[0], { barCategoryGap: '25%', barMaxWidth: 10 })]
  if (hasTypical) {
    series.push({
      type: 'line',
      name: 'Typical day nearby',
      data: slots.map((s) => s.typical),
      connectNulls: false,
      z: 3,
      showSymbol: false,
      symbol: 'circle',
      symbolSize: 8,
      lineStyle: { width: LINE_WIDTH, color: theme.other, type: TYPICAL_DASH, cap: 'round', join: 'round' },
      itemStyle: { color: theme.other, borderColor: theme.surface, borderWidth: 2 },
      emphasis: { disabled: true },
    })
  }

  const labels = slots.map((s) => slotLabel(s, multiDay))
  return {
    ...baseOption(theme, FRAME),
    grid: gridFor(FRAME, { top: 4, right: 6 }),
    xAxis: categoryAxis(
      theme,
      FRAME,
      slots.map((s) => `${s.date}:${s.hour}`),
      { interval: (i) => labels[i] !== null, formatter: (_v, i) => labels[i] ?? '' },
    ),
    yAxis: { ...valueAxis(theme, FRAME, ''), name: undefined, splitNumber: 2 },
    tooltip: {
      ...tooltip(
        theme,
        'axis',
        (p) => {
          const s = slots[asParams(p)[0]?.dataIndex ?? 0]
          return s ? tipHtml(theme, s) : ''
        },
        'shadow',
      ),
      // Beside the chart, not over it: not confined to the chart, placed by tipPosition, and no sliding between hours.
      confine: false,
      transitionDuration: 0,
      padding: [5, 8],
      position: (point: number[], _params: unknown, _dom: unknown, _rect: unknown, size: { contentSize: number[]; viewSize: number[] }) =>
        tipPosition(placement, point[0], [size.contentSize[0], size.contentSize[1]], [size.viewSize[0], size.viewSize[1]]),
    },
    series,
  } as EChartsOption
}

/** Screen-reader summary of the chart: the busiest hour against the typical day, and what the chart leaves out. */
export function suggestionHoursAriaLabel(site: string, days: readonly SuggestionHoursDay[]): string {
  const slots = hourSlots(days)
  const multiDay = days.length > 1
  const dates = multiDay
    ? `${formatDateHuman(days[0].profile.date)} to ${formatDateHuman(days[days.length - 1].profile.date)}`
    : formatDateHuman(days[0]?.profile.date ?? 0)
  const out = [`Users per hour at ${site}, ${dates}.`]
  let peak: HourSlot | null = null
  for (const s of slots) if (s.value !== null && (peak === null || s.value > (peak.value as number))) peak = s
  if (peak === null) {
    out.push('No hourly counts.')
  } else {
    const v = peak.value as number
    const when = multiDay ? `${formatDateHuman(peak.date)}, ${hourRange(peak.hour)}` : hourRange(peak.hour)
    const typical = peak.typical !== null ? `, against ${formatUsers(peak.typical)} on a typical day nearby` : ''
    out.push(`Busiest hour ${when} with ${formatUsers(v)} ${usersWord(v)}${typical}.`)
  }
  if (slots.length > 0 && !slots.some((s) => s.typical !== null)) out.push('Too few full days nearby to show a typical day.')
  const coarse = days.reduce((sum, d) => sum + d.profile.coarseUsers, 0)
  if (coarse > 0) out.push(`${formatUsers(coarse)} more ${usersWord(coarse)} recorded as daily or multi-hour totals are not shown by hour.`)
  return out.join(' ')
}

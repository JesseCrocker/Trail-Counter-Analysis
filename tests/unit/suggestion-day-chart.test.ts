/** Small hourly chart beside a suggestion (src/charts/suggestionHoursOption.ts) and its helpers in src/ui/exclusions/logic.ts. */
import { describe, expect, it } from 'vitest'
import {
  buildSuggestionHoursOption,
  formatUsers,
  hourSlots,
  slotColor,
  slotLabel,
  suggestionHoursAriaLabel,
  tipPosition,
  type SuggestionHoursDay,
} from '../../src/charts/suggestionHoursOption'
import { CHART_THEMES } from '../../src/charts/theme'
import type { ExclusionSuggestion, SuggestionDayProfile } from '../../src/lib/types'
import { groupDays, groupSuggestions, highlightedHours, profileKey } from '../../src/ui/exclusions/logic'

const H = 3_600_000
const D = 86_400_000
const ms = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h)
const light = CHART_THEMES.light
const DAY = ms(2024, 1, 14)

// The option is a loose ECharts object; tests read it structurally.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any

function profile(patch: Partial<SuggestionDayProfile> = {}): SuggestionDayProfile {
  const hours = Array.from({ length: 24 }, (_, h): number | null => (h >= 2 && h < 4 ? 500 + h : h === 10 ? null : 1))
  return { site: 'Nordic Loop', date: DAY, hours, coarseUsers: 0, coarseBins: 0, typical: Array(24).fill(1.5), typicalDays: 30, ...patch }
}

function sugg(kind: ExclusionSuggestion['kind'], start: string, end: string, site = 'Nordic Loop'): ExclusionSuggestion {
  return { id: `anomaly:${site}:${kind}:${start}`, site, kind, start, end, reason: 'Unusual.', value: 1 }
}

describe('highlightedHours', () => {
  it('marks the hours of the day inside the range', () => {
    const hl = highlightedHours({ start: DAY + 2 * H, end: DAY + 4 * H }, DAY)
    expect(hl?.map((v, h) => (v ? h : -1)).filter((h) => h >= 0)).toEqual([2, 3])
  })

  it('clips a range that runs past midnight to the day asked for', () => {
    const r = { start: DAY + 22 * H, end: DAY + 26 * H }
    expect(highlightedHours(r, DAY)?.map((v, h) => (v ? h : -1)).filter((h) => h >= 0)).toEqual([22, 23])
    expect(highlightedHours(r, DAY + D)?.map((v, h) => (v ? h : -1)).filter((h) => h >= 0)).toEqual([0, 1])
  })

  it('marks every hour of a day the range covers whole, and is null when it covers none', () => {
    expect(highlightedHours({ start: DAY, end: DAY + D }, DAY)).toEqual(Array(24).fill(true))
    expect(highlightedHours({ start: DAY - D, end: DAY + 2 * D }, DAY)).toEqual(Array(24).fill(true))
    expect(highlightedHours({ start: DAY + D, end: DAY + D + H }, DAY)).toBeNull()
    expect(highlightedHours({ start: DAY - H, end: DAY }, DAY)).toBeNull()
  })

  it('marks the middle day of a 30-hour run of spike hours in full', () => {
    // Spike hours every hour from Jan 13 20:00 to Jan 15 02:00, merged into one group.
    const first = DAY - D + 20 * H
    const iso = (t: number) => new Date(t).toISOString().slice(0, 16)
    const [g] = groupSuggestions(Array.from({ length: 30 }, (_, i) => sugg('spike-hour', iso(first + i * H), iso(first + (i + 1) * H))))
    expect(g.members).toHaveLength(30)
    const r = { start: first, end: first + 30 * H }
    const counts = groupDays(g).map((d) => highlightedHours(r, d)?.filter(Boolean).length ?? 0)
    expect(groupDays(g)).toEqual([DAY - D, DAY, DAY + D])
    expect(counts).toEqual([4, 24, 2])
  })
})

describe('groupDays', () => {
  it('lists the distinct days the members of a spike group start on', () => {
    const [g] = groupSuggestions([
      sugg('spike-hour', '2024-01-14T22:00', '2024-01-14T23:00'),
      sugg('spike-hour', '2024-01-14T23:00', '2024-01-15T00:00'),
      sugg('spike-hour', '2024-01-15T00:00', '2024-01-15T01:00'),
    ])
    expect(g.members).toHaveLength(3)
    expect(groupDays(g)).toEqual([DAY, DAY + D])
  })

  it('gives a high day its own day and a zero run none', () => {
    const [high, zero] = groupSuggestions([
      sugg('high-day', '2024-01-14T00:00', '2024-01-15T00:00'),
      sugg('zero-run', '2024-02-01T00:00', '2024-02-05T00:00'),
    ])
    expect(groupDays(high)).toEqual([DAY])
    expect(groupDays(zero)).toEqual([])
  })

  it('keys profiles by site and day', () => {
    expect(profileKey('A', DAY)).not.toBe(profileKey('A', DAY + D))
    expect(profileKey('A', DAY)).not.toBe(profileKey('B', DAY))
  })
})

describe('hourSlots and slotLabel', () => {
  it('runs the days on, 24 columns each, with each day’s own typical day and highlight', () => {
    const second = profile({ date: DAY + D, typical: null })
    const days: SuggestionHoursDay[] = [
      { profile: profile(), highlight: highlightedHours({ start: DAY + 22 * H, end: DAY + 26 * H }, DAY) },
      { profile: second, highlight: highlightedHours({ start: DAY + 22 * H, end: DAY + 26 * H }, DAY + D) },
    ]
    const slots = hourSlots(days)
    expect(slots).toHaveLength(48)
    expect(slots[3]).toEqual({ date: DAY, hour: 3, value: 503, typical: 1.5, highlighted: false })
    expect(slots[10].value).toBeNull()
    expect(slots.filter((s) => s.highlighted).map((s) => [s.date, s.hour])).toEqual([
      [DAY, 22],
      [DAY, 23],
      [DAY + D, 0],
      [DAY + D, 1],
    ])
    expect(slots[24]).toMatchObject({ date: DAY + D, hour: 0, typical: null })
  })

  it('labels every 6 hours for one day, and each day’s start for several', () => {
    const one = hourSlots([{ profile: profile(), highlight: null }])
    expect(one.map((s) => slotLabel(s, false)).filter((l) => l !== null)).toEqual(['00:00', '06:00', '12:00', '18:00'])
    const two = hourSlots([
      { profile: profile(), highlight: null },
      { profile: profile({ date: DAY + D }), highlight: null },
    ])
    expect(two.map((s) => slotLabel(s, true)).filter((l) => l !== null)).toEqual(['Jan 14', 'Jan 15'])
  })
})

describe('buildSuggestionHoursOption', () => {
  const spike: SuggestionHoursDay[] = [{ profile: profile(), highlight: highlightedHours({ start: DAY + 2 * H, end: DAY + 4 * H }, DAY) }]

  it('draws one thin column per hour, with gaps for hours without a count', () => {
    const o: Loose = buildSuggestionHoursOption({ days: spike, theme: light })
    const bars = o.series[0]
    expect(bars.type).toBe('bar')
    expect(bars.barMaxWidth).toBeLessThanOrEqual(10)
    expect(bars.data.map((d: Loose) => d.value)).toEqual(profile().hours)
    expect(bars.data[10].value).toBeNull()
    expect(o.xAxis.data).toHaveLength(24)
  })

  it('is compact: no axis name, two value steps, the six-hourly labels only', () => {
    const o: Loose = buildSuggestionHoursOption({ days: spike, theme: light })
    expect(o.yAxis.name).toBeUndefined()
    expect(o.yAxis.splitNumber).toBe(2)
    const shown = o.xAxis.data.map((_: string, i: number) => o.xAxis.axisLabel.interval(i)).filter(Boolean)
    expect(shown).toHaveLength(4)
    expect(o.xAxis.axisLabel.formatter(o.xAxis.data[6], 6)).toBe('06:00')
    expect(o.series[0].data.some((d: Loose) => d.label?.show)).toBe(false)
  })

  it('sets the suggested hours apart in the suggestion colour', () => {
    const o: Loose = buildSuggestionHoursOption({ days: spike, theme: light })
    const colors = o.series[0].data.map((d: Loose) => d.itemStyle.color)
    expect([colors[1], colors[2], colors[3], colors[4]]).toEqual([light.series[0], light.series[1], light.series[1], light.series[0]])
    expect(slotColor(light, { highlighted: false })).toBe(light.series[0])
    const whole: Loose = buildSuggestionHoursOption({ days: [{ profile: profile(), highlight: null }], theme: light })
    expect(new Set(whole.series[0].data.map((d: Loose) => d.itemStyle.color))).toEqual(new Set([light.series[0]]))
  })

  it('adds the typical day as a dashed grey line, or leaves it out', () => {
    const o: Loose = buildSuggestionHoursOption({ days: spike, theme: light })
    expect(o.series).toHaveLength(2)
    expect(o.series[1].type).toBe('line')
    expect(o.series[1].data).toEqual(Array(24).fill(1.5))
    expect(o.series[1].lineStyle.color).toBe(light.other)
    expect(Array.isArray(o.series[1].lineStyle.type)).toBe(true)
    const none: Loose = buildSuggestionHoursOption({ days: [{ profile: profile({ typical: null, typicalDays: 3 }), highlight: null }], theme: light })
    expect(none.series).toHaveLength(1)
  })

  it('writes a two-line tooltip with the day, the hour, the count and the typical day', () => {
    const o: Loose = buildSuggestionHoursOption({ days: spike, theme: light })
    const html: string = o.tooltip.formatter([{ dataIndex: 2 }])
    expect(html).toContain('Jan 14, 02:00–03:00')
    expect(html).toContain('>502<')
    expect(html).toContain('users, suggested to exclude')
    expect(html).toContain('>1.5<')
    expect(html).toContain('typical')
    expect(html).toContain('white-space:nowrap')
    const quiet: string = o.tooltip.formatter([{ dataIndex: 0 }])
    expect(quiet).not.toContain('suggested')
    expect(o.tooltip.formatter([{ dataIndex: 10 }])).toContain('No count')
    const noTypical: Loose = buildSuggestionHoursOption({ days: [{ profile: profile({ typical: null }), highlight: null }], theme: light })
    expect(noTypical.tooltip.formatter([{ dataIndex: 3 }])).not.toContain('typical')
  })

  it('puts the tooltip beside the chart, never over it', () => {
    const left: Loose = buildSuggestionHoursOption({ days: spike, theme: light })
    expect(left.tooltip.confine).toBe(false)
    // 120 × 40 tooltip, 260 × 92 chart: right edge 8px left of the chart, centred vertically.
    expect(left.tooltip.position([200, 50], null, null, null, { contentSize: [120, 40], viewSize: [260, 92] })).toEqual([-128, 26])
    const above: Loose = buildSuggestionHoursOption({ days: spike, theme: light, placement: 'above' })
    expect(above.tooltip.position([200, 50], null, null, null, { contentSize: [120, 40], viewSize: [300, 92] })).toEqual([140, -48])
    // Above: centred on the pointer but kept within the chart's width.
    expect(tipPosition('above', 10, [120, 40], [300, 92])).toEqual([0, -48])
    expect(tipPosition('above', 295, [120, 40], [300, 92])).toEqual([180, -48])
  })

  it('uses the dark theme colours in dark mode', () => {
    const dark = CHART_THEMES.dark
    const o: Loose = buildSuggestionHoursOption({ days: spike, theme: dark })
    expect(o.series[0].data[2].itemStyle.color).toBe(dark.series[1])
    expect(o.series[1].lineStyle.color).toBe(dark.other)
  })
})

describe('suggestionHoursAriaLabel and formatUsers', () => {
  it('summarises the busiest hour against the typical day', () => {
    expect(suggestionHoursAriaLabel('Nordic Loop', [{ profile: profile(), highlight: null }])).toBe(
      'Users per hour at Nordic Loop, Jan 14, 2024. Busiest hour 03:00–04:00 with 503 users, against 1.5 on a typical day nearby.',
    )
  })

  it('names the day of the busiest hour when there are several, and says what the chart leaves out', () => {
    const days: SuggestionHoursDay[] = [
      { profile: profile({ typical: null, hours: Array(24).fill(2) }), highlight: null },
      { profile: profile({ date: DAY + D, typical: null, hours: Array(24).fill(1).map((v, h) => (h === 1 ? 40 : v)), coarseUsers: 12 }), highlight: null },
    ]
    expect(suggestionHoursAriaLabel('Nordic Loop', days)).toBe(
      'Users per hour at Nordic Loop, Jan 14, 2024 to Jan 15, 2024. Busiest hour Jan 15, 2024, 01:00–02:00 with 40 users. ' +
        'Too few full days nearby to show a typical day. 12 more users recorded as daily or multi-hour totals are not shown by hour.',
    )
    expect(suggestionHoursAriaLabel('Nordic Loop', [{ profile: profile({ hours: Array(24).fill(null) }), highlight: null }])).toBe(
      'Users per hour at Nordic Loop, Jan 14, 2024. No hourly counts.',
    )
  })

  it('shows whole numbers without decimals and halved counts with one', () => {
    expect(formatUsers(1234)).toBe('1,234')
    expect(formatUsers(12.5)).toBe('12.5')
    expect(formatUsers(0)).toBe('0')
  })
})

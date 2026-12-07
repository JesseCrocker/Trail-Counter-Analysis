/** Timeline chart option (src/charts/timelineOption.ts, A9). */
import { describe, expect, it } from 'vitest'
import { CHART_THEMES } from '../../src/charts/theme'
import {
  buildTimelineOption,
  dayBands,
  densifyDays,
  timelineAxisLabel,
  timelineTooltipLines,
  withAlpha,
  type TimelineOptionInput,
} from '../../src/charts/timelineOption'
import type { TimelineDay } from '../../src/lib/types'

const D = 86_400_000
const ms = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h)
const light = CHART_THEMES.light

function day(date: number, value: number, hoursCovered = 24, excludedValue = 0, excludedHours = 0): TimelineDay {
  return { date, value, hoursCovered, excludedValue, excludedHours }
}

const DAYS: TimelineDay[] = [
  day(ms(2024, 1, 10), 100),
  day(ms(2024, 1, 11), 120, 12), // partial
  // Jan 12 missing (gap)
  day(ms(2024, 1, 13), 0, 0, 300, 24), // fully excluded
  day(ms(2024, 1, 14), 900, 20, 2014, 4), // spike hours excluded
  day(ms(2024, 1, 15), 80),
]

function input(patch: Partial<TimelineOptionInput> = {}): TimelineOptionInput {
  return { days: DAYS, excluded: [], suggestions: [], selection: null, pendingPick: null, focusId: null, theme: light, ...patch }
}

// The option is a loose ECharts object; tests read it structurally.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any

describe('densifyDays', () => {
  it('has one point per calendar day; missing and fully excluded days are gaps, not zero', () => {
    const pts = densifyDays(DAYS)
    expect(pts.map((p) => p.date)).toEqual([10, 11, 12, 13, 14, 15].map((d) => ms(2024, 1, d)))
    expect(pts.map((p) => p.value)).toEqual([100, 120, null, null, 900, 80])
    expect(pts[2].day).toBeNull()
    expect(densifyDays([])).toEqual([])
  })
})

describe('dayBands', () => {
  it('expands ranges to whole days and merges overlapping or touching ones', () => {
    expect(
      dayBands([
        { start: ms(2024, 1, 14, 2), end: ms(2024, 1, 14, 6) },
        { start: ms(2024, 1, 15), end: ms(2024, 1, 16) },
        { start: ms(2024, 2, 1, 23), end: ms(2024, 2, 2, 1) },
        { start: ms(2024, 3, 1), end: ms(2024, 3, 1) }, // empty: dropped
      ]),
    ).toEqual([
      { start: ms(2024, 1, 14), end: ms(2024, 1, 16) },
      { start: ms(2024, 2, 1), end: ms(2024, 2, 3) },
    ])
  })
})

describe('small helpers', () => {
  it('adds alpha to hex colours only', () => {
    expect(withAlpha('#257de0', 0.16)).toBe('rgba(37, 125, 224, 0.16)')
    expect(withAlpha('rgba(1, 2, 3, 0.5)', 0.1)).toBe('rgba(1, 2, 3, 0.5)')
  })

  it('labels axis ticks with UTC parts', () => {
    expect(timelineAxisLabel(ms(2024, 1, 1))).toBe('2024')
    expect(timelineAxisLabel(ms(2024, 3, 1))).toBe('Mar')
    expect(timelineAxisLabel(ms(2024, 3, 5))).toBe('Mar 5')
  })

  it('writes tooltip lines with the value first', () => {
    const marks = [{ id: 's', start: ms(2024, 1, 14, 2), end: ms(2024, 1, 14, 6), label: 'Spike hours' }]
    expect(timelineTooltipLines(ms(2024, 1, 14), DAYS[3], marks)).toEqual([
      '900 users',
      'Sun, Jan 14, 2024',
      'Partial day: 20 of 24 hours recorded',
      'Removed by exclusions: 2,014 users (4 hours)',
      'Suggested exclusion: Spike hours',
    ])
    expect(timelineTooltipLines(ms(2024, 1, 12), null, marks)).toEqual(['No data', 'Fri, Jan 12, 2024'])
    expect(timelineTooltipLines(ms(2024, 1, 13), DAYS[2], [])[0]).toBe('Excluded')
    expect(timelineTooltipLines(ms(2024, 1, 10), DAYS[0], [])).toEqual(['100 users', 'Wed, Jan 10, 2024'])
  })
})

describe('buildTimelineOption', () => {
  it('draws one 2px line on a time axis, points at midday, hollow markers for partial days', () => {
    const o: Loose = buildTimelineOption(input())
    expect(o.xAxis.type).toBe('time')
    expect(o.xAxis.min).toBe(ms(2024, 1, 10))
    expect(o.xAxis.max).toBe(ms(2024, 1, 16))
    expect(Array.isArray(o.yAxis)).toBe(false)
    const line = o.series[0]
    expect(line.type).toBe('line')
    expect(line.lineStyle.width).toBe(2)
    expect(line.lineStyle.color).toBe(light.series[0])
    expect(line.connectNulls).toBe(false)
    expect(line.data).toHaveLength(6)
    expect(line.data[0]).toEqual({ value: [ms(2024, 1, 10, 12), 100], symbol: 'none' })
    expect(line.data[1].symbol).toBe('emptyCircle')
    expect(line.data[2].value[1]).toBeNull()
    expect(o.yAxis.splitLine.lineStyle).toMatchObject({ color: light.grid, width: 1, type: 'solid' })
  })

  it('shades excluded days with excludedFill, suggestions and the selection', () => {
    const o: Loose = buildTimelineOption(
      input({
        excluded: [{ start: ms(2024, 1, 13), end: ms(2024, 1, 14) }, { start: ms(2024, 1, 14, 2), end: ms(2024, 1, 14, 6) }],
        suggestions: [{ id: 'z', start: ms(2024, 1, 10), end: ms(2024, 1, 11), label: 'Unusual high day' }],
        selection: { start: ms(2024, 1, 11), end: ms(2024, 1, 12) },
      }),
    )
    const areas = o.series[0].markArea.data
    expect(areas).toHaveLength(3)
    expect(areas[0]).toEqual([{ xAxis: ms(2024, 1, 13), itemStyle: { color: light.excludedFill } }, { xAxis: ms(2024, 1, 15) }])
    expect(areas[1][0].xAxis).toBe(ms(2024, 1, 10))
    expect(areas[2][0]).toMatchObject({ xAxis: ms(2024, 1, 11), itemStyle: { borderColor: light.series[0] } })
    expect(areas[2][1]).toEqual({ xAxis: ms(2024, 1, 12) })
    expect(o.series[0].markArea.silent).toBe(true)
  })

  it('marks suggestions at the busiest day of their range and emphasises the focused one', () => {
    const o: Loose = buildTimelineOption(
      input({
        suggestions: [
          { id: 'a', start: ms(2024, 1, 13), end: ms(2024, 1, 16), label: 'x' },
          { id: 'b', start: ms(2024, 1, 12), end: ms(2024, 1, 13), label: 'y' },
        ],
        focusId: 'b',
      }),
    )
    const sc = o.series[1]
    expect(sc.type).toBe('scatter')
    // Jan 14: 900 kept + 2,014 excluded is the busiest day of a.
    expect(sc.data[0].value).toEqual([ms(2024, 1, 14, 12), 2914])
    expect(sc.data[0].symbolSize).toBe(12)
    // b covers a day without data: marker on the baseline.
    expect(sc.data[1].value).toEqual([ms(2024, 1, 12, 12), 0])
    expect(sc.data[1].symbolSize).toBe(18)
    expect(sc.data[0].itemStyle).toMatchObject({ color: light.series[1], borderColor: light.surface, borderWidth: 2 })
  })

  it('has slider and inside zoom, a lineX brush and a pending pick line', () => {
    const o: Loose = buildTimelineOption(input({ pendingPick: ms(2024, 1, 11, 15) }))
    expect(o.dataZoom.map((z: Loose) => z.type)).toEqual(['inside', 'slider'])
    expect(o.dataZoom.every((z: Loose) => z.filterMode === 'none' && z.xAxisIndex === 0)).toBe(true)
    expect(o.brush).toMatchObject({ brushType: 'lineX', brushMode: 'single', xAxisIndex: 0 })
    expect(o.series[0].markLine.data).toEqual([expect.objectContaining({ xAxis: ms(2024, 1, 11, 12) })])
    expect(buildTimelineOption(input()) as Loose).toMatchObject({ series: [{ markLine: { data: [] } }, {}] })
  })

  it('formats the tooltip from the hovered day, escaping text', () => {
    const o: Loose = buildTimelineOption(input({ suggestions: [{ id: 's', start: ms(2024, 1, 15), end: ms(2024, 1, 16), label: '<b>x</b>' }] }))
    const html: string = o.tooltip.formatter([{ axisValue: ms(2024, 1, 15, 12) }])
    expect(html).toContain('80 users')
    expect(html).toContain('Mon, Jan 15, 2024')
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(html).not.toContain('<b>x</b>')
    expect(o.tooltip.formatter([{}])).toBe('')
  })

  it('uses the dark theme values in dark mode', () => {
    const o: Loose = buildTimelineOption(input({ theme: CHART_THEMES.dark, excluded: [{ start: ms(2024, 1, 13), end: ms(2024, 1, 14) }] }))
    expect(o.series[0].lineStyle.color).toBe(CHART_THEMES.dark.series[0])
    expect(o.series[0].markArea.data[0][0].itemStyle.color).toBe(CHART_THEMES.dark.excludedFill)
    expect(o.tooltip.backgroundColor).toBe(CHART_THEMES.dark.surface)
  })

  it('uses fewer x-axis ticks on narrow screens', () => {
    expect((buildTimelineOption(input()) as Loose).xAxis.splitNumber).toBeUndefined()
    expect((buildTimelineOption(input({ compact: true })) as Loose).xAxis.splitNumber).toBe(4)
  })

  it('copes with an empty timeline', () => {
    const o: Loose = buildTimelineOption(input({ days: [] }))
    expect(o.series[0].data).toEqual([])
    expect(o.xAxis.max).toBeGreaterThan(o.xAxis.min)
  })

  it('is independent of the time zone (naive wall clock)', () => {
    expect(densifyDays(DAYS).length * D).toBe(ms(2024, 1, 16) - ms(2024, 1, 10))
  })
})

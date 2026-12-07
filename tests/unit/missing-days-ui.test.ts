/**
 * Missing days panel in the report summary (SPEC §7.6), rendered to static markup: the All-sites tab keeps the panel
 * when the first site alphabetically has nothing to show, the coverage figures are buttons, and the panel's
 * calendar and table follow the chosen site and season.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { analyze } from '../../src/lib/analyze'
import { defaultConfig } from '../../src/lib/config'
import type { Bin, ProcessedData, SeasonConfig, SiteSeries } from '../../src/lib/types'
import { MissingDays } from '../../src/ui/report/MissingDays'
import { ScopeSummary } from '../../src/ui/report/ScopeSummary'

const D = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h)
const days = (y: number, m: number, a: number, b: number): Bin[] =>
  Array.from({ length: (b - a + 1) * 24 }, (_, i) => ({ start: D(y, m, a) + i * 3_600_000, hours: 1, value: 1 }))
const site = (name: string, bins: Bin[]): SiteSeries => ({
  site: name,
  rawNames: [name],
  devices: ['AB12CD'],
  settings: { halve: false, includeInAll: true, deviceOverlap: 'one' },
  bins,
  excluded: [],
  deviceOverlapHours: 0,
  hasHourly: true,
  hasCoarse: false,
})
const MARCH: SeasonConfig = { preset: 'custom', startMonth: 3, startDay: 1, endMonth: 3, endDay: 31, weekStart: 'season' }
const data = (...sites: SiteSeries[]): ProcessedData => ({ sites, rawNames: [], fileStats: [], issues: [] })

// Alder Path only recorded in June, outside the March window; Birch Loop has a gap on Mar 10–12.
const analysis = analyze(data(site('Alder Path', days(2025, 6, 1, 5)), site('Birch Loop', [...days(2025, 3, 1, 9), ...days(2025, 3, 13, 31)])), { ...defaultConfig(), season: MARCH })
const all = analysis.scopes.find((s) => s.isAll)!

describe('Missing days in the report summary', () => {
  it('keeps the panel on the All-sites tab when the first site has no season to show', () => {
    const html = renderToStaticMarkup(createElement(ScopeSummary, { analysis, scope: all }))
    expect(html).toContain('Missing days')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-label="90%: show missing days for Birch Loop, 2025"')
  })

  it('shows the chosen site and season: summary, one cell per day, and the table of ranges', () => {
    const props = { analysis, sites: ['Birch Loop'], open: true, onOpenChange: () => {}, selection: {}, onSelect: () => {} }
    const html = renderToStaticMarkup(createElement(MissingDays, props))
    expect(html).toContain('Of 31 days, 3 days have no data.')
    expect(html.match(/class="missing-day is-/g)).toHaveLength(31)
    expect(html.match(/class="missing-day is-none"/g)).toHaveLength(3)
    expect(html).toContain('Mar 10–12, 2025')
    expect(html).toContain('The table below lists every day without full data.')
    // Every day complete: no table, and the calendar's label says so instead of pointing to it.
    const full = analyze(data(site('Birch Loop', days(2025, 3, 1, 31))), { ...defaultConfig(), season: MARCH })
    const fullHtml = renderToStaticMarkup(createElement(MissingDays, { ...props, analysis: full }))
    expect(fullHtml).not.toContain('missing-table')
    expect(fullHtml).toContain('aria-label="Calendar of Birch Loop, 2025. Every day has all 24 hours recorded."')
  })

  it('falls back to the first site and latest season it can show, and renders nothing without one', () => {
    const props = { analysis, sites: ['Birch Loop'], open: true, onOpenChange: () => {}, selection: { site: 'Nowhere', seasonKey: 1999 }, onSelect: () => {} }
    expect(renderToStaticMarkup(createElement(MissingDays, props))).toContain('Birch Loop, 2025:')
    expect(renderToStaticMarkup(createElement(MissingDays, { ...props, sites: ['Alder Path'] }))).toBe('')
  })
})

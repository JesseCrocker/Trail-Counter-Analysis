/** Exclusions step helpers (src/ui/exclusions/logic.ts): targets, ranges, removed users, suggestions, form. */
import { describe, expect, it } from 'vitest'
import { combineSites, defaultConfig, removeExclusion, renameSite } from '../../src/lib/config'
import type { Exclusion, ExclusionSuggestion, ProjectConfig, SiteTimeline, TimelineDay } from '../../src/lib/types'
import {
  anyHourlyChart,
  cardSummary,
  dayRangeFromPicks,
  decodeTarget,
  emptyForm,
  encodeTarget,
  excludeIgnoredGroup,
  exclusionAffectsSite,
  exclusionForGroup,
  exclusionFromForm,
  exclusionKey,
  exclusionRangesForSite,
  firstSentence,
  formatRange,
  formFromExclusion,
  formRange,
  formWithRange,
  groupReason,
  groupSuggestions,
  hourRangeFromPicks,
  hoursAllowedFor,
  isGroupCovered,
  isGroupHandled,
  previewRemoval,
  profileKey,
  rangeStats,
  rangeSummary,
  removedByExclusion,
  siteOfRawName,
  sitesForTarget,
  suggestionExplanation,
  suggestionKindLabel,
  suggestionLists,
  suggestionMarks,
  suggestionValueText,
  targetLabel,
  targetOptions,
  usersInRange,
  zoomWindow,
  type SiteDataRef,
} from '../../src/ui/exclusions/logic'

const D = 86_400_000
const ms = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h)

const SITES: SiteDataRef[] = [
  { site: 'Ridge Trail', rawNames: ['Ridge Trail'], hasCoarse: false },
  { site: 'Nordic Loop', rawNames: ['Nordic Loop', 'Nordic Lop'], hasCoarse: false },
  { site: 'Valley Path', rawNames: ['Valley Path'], hasCoarse: true },
]

function day(date: number, value: number, hoursCovered = 24, excludedValue = 0, excludedHours = 0): TimelineDay {
  return { date, value, hoursCovered, excludedValue, excludedHours }
}

function ex(partial: Partial<Exclusion> & Pick<Exclusion, 'appliesTo' | 'start' | 'end'>): Exclusion {
  return { id: 'ex_test01', ...partial }
}

function sugg(site: string, kind: ExclusionSuggestion['kind'], start: string, end: string, value: number, reason = 'Reason. More.'): ExclusionSuggestion {
  return { id: `anomaly:${site}:${kind}:${start}`, site, kind, start, end, value, reason }
}

describe('targets', () => {
  it('encodes and decodes every kind', () => {
    for (const t of [{ kind: 'all' as const }, { kind: 'site' as const, name: 'A: B' }, { kind: 'counter' as const, name: 'x' }]) {
      expect(decodeTarget(encodeTarget(t))).toEqual(t)
    }
    expect(decodeTarget('site:')).toBeNull()
    expect(decodeTarget('bogus')).toBeNull()
    expect(decodeTarget('other:x')).toBeNull()
  })

  it('lists Every site, then sites alphabetically with counters of combined sites after their site', () => {
    expect(targetOptions(SITES).map((o) => o.label)).toEqual([
      'Every site',
      'Nordic Loop',
      'Nordic Loop › Nordic Loop',
      'Nordic Loop › Nordic Lop',
      'Ridge Trail',
      'Valley Path',
    ])
    expect(targetOptions(SITES)[3].target).toEqual({ kind: 'counter', name: 'Nordic Lop' })
  })

  it('labels targets with SPEC terminology', () => {
    expect(targetLabel({ kind: 'all' }, SITES)).toBe('Every site')
    expect(targetLabel({ kind: 'site', name: 'Ridge Trail' }, SITES)).toBe('Ridge Trail')
    expect(targetLabel({ kind: 'counter', name: 'Nordic  Lop ' }, SITES)).toBe('Nordic Loop › Nordic Lop')
    expect(targetLabel({ kind: 'counter', name: 'Gone' }, SITES)).toBe('Counter “Gone”')
    expect(siteOfRawName('Nordic Lop', SITES)).toBe('Nordic Loop')
    expect(siteOfRawName('Nope', SITES)).toBeNull()
  })

  it('knows which exclusions affect a site', () => {
    const nordic = SITES[1]
    expect(exclusionAffectsSite({ appliesTo: { kind: 'all' } }, nordic)).toBe(true)
    expect(exclusionAffectsSite({ appliesTo: { kind: 'site', name: 'Nordic Loop' } }, nordic)).toBe(true)
    expect(exclusionAffectsSite({ appliesTo: { kind: 'site', name: ' Nordic   Loop' } }, nordic)).toBe(true)
    expect(exclusionAffectsSite({ appliesTo: { kind: 'site', name: 'Ridge Trail' } }, nordic)).toBe(false)
    expect(exclusionAffectsSite({ appliesTo: { kind: 'counter', name: 'Nordic Lop' } }, nordic)).toBe(true)
    expect(exclusionAffectsSite({ appliesTo: { kind: 'counter', name: 'Ridge Trail' } }, nordic)).toBe(false)
    expect(sitesForTarget({ kind: 'counter', name: 'Nordic Lop' }, SITES).map((s) => s.site)).toEqual(['Nordic Loop'])
    expect(sitesForTarget({ kind: 'all' }, SITES)).toHaveLength(3)
  })

  it('collects parsed ranges of exclusions affecting a site, sorted, skipping malformed ones', () => {
    const list: Exclusion[] = [
      ex({ id: 'a', appliesTo: { kind: 'site', name: 'Nordic Loop' }, start: '2024-02-01T00:00', end: '2024-02-03T00:00' }),
      ex({ id: 'b', appliesTo: { kind: 'all' }, start: '2024-01-01T05:00', end: '2024-01-01T07:00' }),
      ex({ id: 'c', appliesTo: { kind: 'site', name: 'Ridge Trail' }, start: '2024-01-01T00:00', end: '2024-01-02T00:00' }),
      ex({ id: 'd', appliesTo: { kind: 'counter', name: 'Nordic Lop' }, start: 'garbage', end: '2024-01-02T00:00' }),
    ]
    expect(exclusionRangesForSite(list, SITES[1])).toEqual([
      { start: ms(2024, 1, 1, 5), end: ms(2024, 1, 1, 7) },
      { start: ms(2024, 2, 1), end: ms(2024, 2, 3) },
    ])
  })

  it('allows hours only for hourly data', () => {
    const raw = [
      { rawName: 'Valley Path', binHours: [24] },
      { rawName: 'Nordic Lop', binHours: [1] },
      { rawName: 'Nordic Loop', binHours: [1, 24] },
    ]
    expect(hoursAllowedFor({ kind: 'site', name: 'Ridge Trail' }, SITES, raw)).toEqual({ allowed: true, note: null })
    const valley = hoursAllowedFor({ kind: 'site', name: 'Valley Path' }, SITES, raw)
    expect(valley.allowed).toBe(false)
    expect(valley.note).toMatch(/whole days/)
    expect(hoursAllowedFor({ kind: 'counter', name: 'Nordic Lop' }, SITES, raw).allowed).toBe(true)
    expect(hoursAllowedFor({ kind: 'counter', name: 'Nordic Loop' }, SITES, raw).allowed).toBe(false)
    const all = hoursAllowedFor({ kind: 'all' }, SITES, raw)
    expect(all.allowed).toBe(true)
    expect(all.note).toMatch(/^Valley Path has daily totals/)
    expect(hoursAllowedFor({ kind: 'all' }, [SITES[2]], raw).allowed).toBe(false)
  })

  it('keys exclusions by id, target and range (not reason)', () => {
    const a = ex({ appliesTo: { kind: 'site', name: 'A' }, start: '2024-01-01T00:00', end: '2024-01-02T00:00', reason: 'x' })
    const b: Exclusion = { ...a, reason: 'y' }
    expect(exclusionKey(a)).toBe(exclusionKey(b))
    expect(exclusionKey(a)).not.toBe(exclusionKey({ ...a, end: '2024-01-03T00:00' }))
    expect(exclusionKey(a)).not.toBe(exclusionKey({ ...a, appliesTo: { kind: 'counter', name: 'A' } }))
  })
})

describe('ranges as text', () => {
  it('counts days touched and hours', () => {
    expect(rangeStats({ start: ms(2025, 2, 1), end: ms(2025, 2, 4) })).toEqual({ days: 3, hours: 72, wholeDays: true })
    expect(rangeStats({ start: ms(2024, 1, 14, 2), end: ms(2024, 1, 14, 6) })).toEqual({ days: 1, hours: 4, wholeDays: false })
    expect(rangeStats({ start: ms(2024, 1, 14, 22), end: ms(2024, 1, 15, 3) })).toEqual({ days: 2, hours: 5, wholeDays: false })
    // DST is irrelevant: naive wall clock, every day has 24 hours.
    expect(rangeStats({ start: ms(2025, 3, 8), end: ms(2025, 3, 11) }).hours).toBe(72)
  })

  it('formats whole-day ranges with the inclusive last day', () => {
    expect(formatRange({ start: ms(2025, 2, 1), end: ms(2025, 2, 2) })).toBe('Feb 1, 2025')
    expect(formatRange({ start: ms(2025, 2, 1), end: ms(2025, 2, 4) })).toBe('Feb 1–3, 2025')
    expect(formatRange({ start: ms(2025, 2, 28), end: ms(2025, 3, 3) })).toBe('Feb 28 – Mar 2, 2025')
    expect(formatRange({ start: ms(2024, 12, 30), end: ms(2025, 1, 3) })).toBe('Dec 30, 2024 – Jan 2, 2025')
  })

  it('formats hour ranges with the end time', () => {
    expect(formatRange({ start: ms(2024, 1, 14, 2), end: ms(2024, 1, 14, 6) })).toBe('Jan 14, 2024, 02:00–06:00')
    expect(formatRange({ start: ms(2024, 1, 14, 22), end: ms(2024, 1, 15) })).toBe('Jan 14, 2024, 22:00–24:00')
    expect(formatRange({ start: ms(2024, 1, 14, 22), end: ms(2024, 1, 16, 3) })).toBe('Jan 14, 2024 22:00 – Jan 16, 2024 03:00')
    expect(formatRange({ start: ms(2024, 3, 28, 6), end: ms(2024, 5, 18) })).toBe('Mar 28, 2024 06:00 – May 17, 2024 24:00')
  })
})

describe('users in a range', () => {
  const days = [
    day(ms(2025, 2, 1), 400),
    day(ms(2025, 2, 2), 0, 0, 500, 24), // fully excluded
    day(ms(2025, 2, 3), 300, 20, 34, 4), // partly excluded
    day(ms(2025, 2, 5), 200),
  ]
  const timelines: SiteTimeline[] = [
    { site: 'Ridge Trail', days },
    { site: 'Nordic Loop', days: [day(ms(2025, 2, 1), 1000)] },
  ]

  it('sums recorded users on fully covered days, counting partly covered days separately', () => {
    expect(usersInRange(days, { start: ms(2025, 2, 1), end: ms(2025, 2, 4) }, 'recorded')).toEqual({ users: 1234, daysWithData: 3, partialDays: 0 })
    expect(usersInRange(days, { start: ms(2025, 2, 1, 12), end: ms(2025, 2, 3) }, 'recorded')).toEqual({ users: 500, daysWithData: 2, partialDays: 1 })
    // Days without rows (Feb 4) are not data.
    expect(usersInRange(days, { start: ms(2025, 2, 4), end: ms(2025, 2, 5) }, 'recorded')).toEqual({ users: 0, daysWithData: 0, partialDays: 0 })
  })

  it('sums removed users on the days a range touches', () => {
    expect(usersInRange(days, { start: ms(2025, 2, 2), end: ms(2025, 2, 3) }, 'removed').users).toBe(500)
    expect(usersInRange(days, { start: ms(2025, 2, 3, 2), end: ms(2025, 2, 3, 6) }, 'removed')).toEqual({ users: 34, daysWithData: 1, partialDays: 1 })
  })

  it('computes removed users of saved exclusions over the sites they affect', () => {
    const e = ex({ appliesTo: { kind: 'all' }, start: '2025-02-01T00:00', end: '2025-02-04T00:00' })
    expect(removedByExclusion(e, SITES, timelines)?.users).toBe(534)
    const site = ex({ appliesTo: { kind: 'site', name: 'Nordic Loop' }, start: '2025-02-01T00:00', end: '2025-02-04T00:00' })
    expect(removedByExclusion(site, SITES, timelines)).toEqual({ users: 0, daysWithData: 1, partialDays: 0 })
    expect(removedByExclusion({ ...e, start: 'nope' }, SITES, timelines)).toBeNull()
  })

  it('previews what a new exclusion removes, or says it cannot know', () => {
    expect(previewRemoval({ kind: 'all' }, { start: ms(2025, 2, 1), end: ms(2025, 2, 2) }, SITES, timelines)).toEqual({ users: 1400, daysWithData: 2 })
    // Part of a day: unknown from daily totals.
    expect(previewRemoval({ kind: 'site', name: 'Ridge Trail' }, { start: ms(2025, 2, 1, 2), end: ms(2025, 2, 1, 6) }, SITES, timelines).users).toBeNull()
    // One counter of a combined site: unknown.
    expect(previewRemoval({ kind: 'counter', name: 'Nordic Lop' }, { start: ms(2025, 2, 1), end: ms(2025, 2, 2) }, SITES, timelines).users).toBeNull()
    expect(previewRemoval({ kind: 'site', name: 'Ridge Trail' }, { start: ms(2026, 1, 1), end: ms(2026, 1, 2) }, SITES, timelines)).toEqual({ users: 0, daysWithData: 0 })
  })

  it('writes the SPEC summary line', () => {
    expect(rangeSummary({ start: ms(2025, 2, 1), end: ms(2025, 2, 4) }, 1234, 3)).toBe('Feb 1–3, 2025 · 3 days · 72 hours · 1,234 users removed')
    expect(rangeSummary({ start: ms(2024, 1, 14, 2), end: ms(2024, 1, 14, 6) }, null, 1)).toBe(
      'Jan 14, 2024, 02:00–06:00 · 4 hours · users removed are counted when you save',
    )
    expect(rangeSummary({ start: ms(2025, 2, 1), end: ms(2025, 2, 2) }, 1, 1, false)).toBe('1 day · 24 hours · 1 user removed')
    expect(rangeSummary({ start: ms(2025, 2, 1), end: ms(2025, 2, 2) }, 0, 0)).toBe('Feb 1, 2025 · 1 day · 24 hours · no data recorded in this range')
  })

  it('summarises the card', () => {
    expect(cardSummary(0, 0, 0)).toBe('None')
    expect(cardSummary(2, 1234.4, 0)).toBe('2 exclusions · 1,234 users removed')
    expect(cardSummary(1, 10, 3)).toBe('1 exclusion · 10 users removed · 3 suggestions to review')
    expect(cardSummary(0, 0, 1)).toBe('None · 1 suggestion to review')
  })
})

describe('suggestions', () => {
  const spikeReason = (v: number, h: number) =>
    `Unusual spike: ${v} users in one hour (Jan 14, 2024, 0${h}:00–0${h + 1}:00). That is far above this site's usual busy hours. ` +
    `This is often a counter fault. If it isn't real use, exclude it: the hour is then treated as missing, not zero.`
  const spikes = [2, 3, 4, 5].map((h) =>
    sugg('Nordic Loop', 'spike-hour', `2024-01-14T0${h}:00`, `2024-01-14T0${h + 1}:00`, 500 + h, spikeReason(500 + h, h)),
  )

  it('merges touching spike hours at one site into one row', () => {
    const groups = groupSuggestions([
      ...spikes,
      sugg('Nordic Loop', 'spike-hour', '2024-01-20T03:00', '2024-01-20T04:00', 300),
      sugg('Ridge Trail', 'spike-hour', '2024-01-14T06:00', '2024-01-14T07:00', 300),
      sugg('Ridge Trail', 'zero-run', '2024-03-01T00:00', '2024-03-06T00:00', 0),
    ])
    expect(groups).toHaveLength(4)
    expect(groups[0]).toMatchObject({ site: 'Nordic Loop', start: '2024-01-14T02:00', end: '2024-01-14T06:00', value: 2014 })
    expect(groups[0].ids).toEqual(spikes.map((s) => s.id))
    expect(groups[1].ids).toHaveLength(1)
  })

  it('labels kinds and values', () => {
    const [g] = groupSuggestions(spikes)
    expect(suggestionKindLabel(g)).toBe('Spike hours')
    expect(suggestionValueText(g)).toBe('2,014 users in 4 hours')
    const [one] = groupSuggestions([spikes[0]])
    expect(suggestionKindLabel(one)).toBe('Spike hour')
    expect(suggestionValueText(one)).toBe('502 users in one hour')
    const [zero] = groupSuggestions([sugg('A', 'zero-run', '2024-03-01T00:00', '2024-03-06T00:00', 0)])
    expect(suggestionKindLabel(zero)).toBe('Zero counts for 5 days')
    expect(suggestionValueText(zero)).toBe('No users recorded')
    const [high] = groupSuggestions([sugg('A', 'high-day', '2024-03-01T00:00', '2024-03-02T00:00', 3120)])
    expect(suggestionKindLabel(high)).toBe('Unusual high day')
    expect(suggestionValueText(high)).toBe('3,120 users that day')
  })

  it('pre-fills a short reason and keeps the explanation', () => {
    expect(firstSentence('Unusual spike: 12.5 users (Jan 14, 2024). That is odd.')).toBe('Unusual spike: 12.5 users (Jan 14, 2024).')
    expect(firstSentence('No full stop')).toBe('No full stop')
    const [one] = groupSuggestions([spikes[0]])
    expect(groupReason(one)).toBe('Unusual spike: 502 users in one hour (Jan 14, 2024, 02:00–03:00).')
    expect(suggestionExplanation(one)).toBe(spikes[0].reason)
    const [g] = groupSuggestions(spikes)
    expect(groupReason(g)).toBe('Unusual spikes: 2,014 users in 4 hours in a row (Jan 14, 2024, 02:00–06:00).')
    expect(suggestionExplanation(g)).toMatch(/^Unusual spikes: 2,014 users in 4 hours in a row \(Jan 14, 2024, 02:00–06:00\)\. That is far above/)
    expect(suggestionExplanation(g)).toMatch(/exclude them: the hours are then treated as missing, not zero\.$/)
    expect(exclusionForGroup(g)).toEqual({
      appliesTo: { kind: 'site', name: 'Nordic Loop' },
      start: '2024-01-14T02:00',
      end: '2024-01-14T06:00',
      reason: groupReason(g),
      source: 'suggestion',
    })
  })

  it('hides groups that were ignored or are already excluded (before the engine recomputes)', () => {
    const [g] = groupSuggestions(spikes)
    const site = SITES[1]
    const base = defaultConfig()
    expect(isGroupHandled(g, base, site)).toBe(false)
    expect(isGroupHandled(g, { ...base, dismissedSuggestions: g.ids }, site)).toBe(true)
    expect(isGroupHandled(g, { ...base, dismissedSuggestions: g.ids.slice(1) }, site)).toBe(false)
    const cover = (appliesTo: Exclusion['appliesTo'], start: string, end: string) => ({ ...base, exclusions: [ex({ appliesTo, start, end })] })
    expect(isGroupHandled(g, cover({ kind: 'site', name: 'Nordic Loop' }, '2024-01-14T00:00', '2024-01-15T00:00'), site)).toBe(true)
    expect(isGroupHandled(g, cover({ kind: 'all' }, '2024-01-14T02:00', '2024-01-14T06:00'), site)).toBe(true)
    expect(isGroupHandled(g, cover({ kind: 'site', name: 'Nordic Loop' }, '2024-01-14T03:00', '2024-01-14T06:00'), site)).toBe(false)
    // A counter of a combined site doesn't remove the whole site.
    expect(isGroupHandled(g, cover({ kind: 'counter', name: 'Nordic Lop' }, '2024-01-14T00:00', '2024-01-15T00:00'), site)).toBe(false)
    const [ridge] = groupSuggestions([sugg('Ridge Trail', 'high-day', '2024-01-14T00:00', '2024-01-15T00:00', 900)])
    expect(isGroupHandled(ridge, cover({ kind: 'counter', name: 'Ridge Trail' }, '2024-01-14T00:00', '2024-01-15T00:00'), SITES[0])).toBe(true)
    // Two exclusions that together cover the range.
    const two = {
      ...base,
      exclusions: [
        ex({ id: 'a', appliesTo: { kind: 'site', name: 'Nordic Loop' }, start: '2024-01-14T02:00', end: '2024-01-14T04:00' }),
        ex({ id: 'b', appliesTo: { kind: 'all' }, start: '2024-01-14T04:00', end: '2024-01-14T08:00' }),
      ],
    }
    expect(isGroupHandled(g, two, site)).toBe(true)
  })

  it('isGroupCovered looks at exclusions only, not at dismissals', () => {
    const [g] = groupSuggestions(spikes)
    const site = SITES[1]
    const base = defaultConfig()
    const ignored: ProjectConfig = { ...base, dismissedSuggestions: g.ids }
    expect(isGroupCovered(g, ignored, site)).toBe(false)
    const covered = { ...base, exclusions: [ex({ appliesTo: { kind: 'site', name: 'Nordic Loop' }, start: '2024-01-14T00:00', end: '2024-01-15T00:00' })] }
    expect(isGroupCovered(g, covered, site)).toBe(true)
  })

  describe('suggestionLists (to review / ignored)', () => {
    const ridgeHigh = sugg('Ridge Trail', 'high-day', '2024-01-14T00:00', '2024-01-15T00:00', 900)
    const ridgeZero = sugg('Ridge Trail', 'zero-run', '2024-03-01T00:00', '2024-03-06T00:00', 0)
    const base = defaultConfig()
    const ids = (gs: { ids: string[] }[]) => gs.map((g) => g.ids)
    /** A snapshot computed from `config` (only the fields suggestionLists reads). */
    const snapOf = (active: ExclusionSuggestion[], ignored: ExclusionSuggestion[], config: ProjectConfig = base) => ({
      exclusionSuggestions: active,
      ignoredExclusionSuggestions: ignored,
      config,
    })

    it('splits by the current dismissals, so ignore and restore apply before the engine recomputes', () => {
      // Snapshot: nothing ignored yet. The config already ignores the Nordic Loop spikes.
      const ignoredNow = { ...base, dismissedSuggestions: spikes.map((x) => x.id) }
      const a = suggestionLists(snapOf([...spikes, ridgeHigh, ridgeZero], []), ignoredNow, SITES)
      expect(ids(a.review)).toEqual([[ridgeHigh.id], [ridgeZero.id]])
      expect(ids(a.ignored)).toEqual([spikes.map((x) => x.id)])
      // Snapshot: the spikes are ignored. The config already restored them: back to review, in display order.
      const b = suggestionLists(snapOf([ridgeZero, ridgeHigh], spikes, ignoredNow), base, SITES)
      expect(ids(b.review)).toEqual([spikes.map((x) => x.id), [ridgeHigh.id], [ridgeZero.id]])
      expect(b.ignored).toEqual([])
      expect(b.review[0]).toMatchObject({ site: 'Nordic Loop', start: '2024-01-14T02:00', end: '2024-01-14T06:00', value: 2014 })
    })

    it('keeps ignored suggestions ignored while a rename or combine is pending (their ids are rewritten at once)', () => {
      const ridgeSite = { site: 'Ridge Trail', rawNames: ['Ridge Trail'] }
      const ignoredCfg: ProjectConfig = { ...base, dismissedSuggestions: [ridgeHigh.id] }
      const snap = snapOf([ridgeZero], [ridgeHigh], ignoredCfg)
      expect(ids(suggestionLists(snap, ignoredCfg, [ridgeSite]).ignored)).toEqual([[ridgeHigh.id]])
      // The rename moves the dismissed id to "Ridge Path"; the snapshot still says "Ridge Trail".
      const renamed = renameSite(ignoredCfg, 'Ridge Trail', 'Ridge Path', ['Ridge Trail'], ['Ridge Trail'])
      expect(renamed.dismissedSuggestions).toEqual(['anomaly:Ridge Path:high-day:2024-01-14T00:00'])
      const lists = suggestionLists(snap, renamed, [ridgeSite])
      expect(ids(lists.review)).toEqual([[ridgeZero.id]])
      expect(ids(lists.ignored)).toEqual([[ridgeHigh.id]])
      // Ignore still applies at once meanwhile.
      const alsoIgnored = { ...renamed, dismissedSuggestions: [...renamed.dismissedSuggestions, ridgeZero.id] }
      const after = suggestionLists(snap, alsoIgnored, [ridgeSite])
      expect(after.review).toEqual([])
      expect(ids(after.ignored)).toEqual([[ridgeHigh.id], [ridgeZero.id]])
      // Combining into another site: the same.
      const combined = combineSites(ignoredCfg, 'Ridge Trail', 'Nordic Loop', ['Ridge Trail']).config
      expect(combined.dismissedSuggestions).toEqual(['anomaly:Nordic Loop:high-day:2024-01-14T00:00'])
      expect(ids(suggestionLists(snap, combined, [ridgeSite]).ignored)).toEqual([[ridgeHigh.id]])
    })

    it('groups spike hours within each list only', () => {
      // Hours 3 and 4 ignored: 2 stays alone to review, 3–4 is one ignored row, 5 is alone to review.
      const c = { ...base, dismissedSuggestions: [spikes[1].id, spikes[2].id] }
      const lists = suggestionLists(snapOf(spikes, []), c, SITES)
      expect(ids(lists.review)).toEqual([[spikes[0].id], [spikes[3].id]])
      expect(ids(lists.ignored)).toEqual([[spikes[1].id, spikes[2].id]])
      expect(lists.ignored[0]).toMatchObject({ start: '2024-01-14T03:00', end: '2024-01-14T05:00' })
    })

    it('leaves out groups covered by whole-site exclusions from both lists', () => {
      const c = {
        ...base,
        dismissedSuggestions: [ridgeHigh.id],
        exclusions: [ex({ appliesTo: { kind: 'all' }, start: '2024-01-14T00:00', end: '2024-01-15T00:00' })],
      }
      const lists = suggestionLists(snapOf([...spikes, ridgeZero], [ridgeHigh]), c, SITES)
      expect(ids(lists.review)).toEqual([[ridgeZero.id]])
      expect(lists.ignored).toEqual([])
      // A counter exclusion on a combined site covers nothing; on a single-counter site it covers the whole site.
      const counter = (name: string) => ({
        ...c,
        exclusions: [ex({ appliesTo: { kind: 'counter', name }, start: '2024-01-14T00:00', end: '2024-01-15T00:00' })],
      })
      expect(ids(suggestionLists(snapOf(spikes, [ridgeHigh]), counter('Nordic Lop'), SITES).review)).toEqual([spikes.map((x) => x.id)])
      expect(suggestionLists(snapOf(spikes, [ridgeHigh]), counter('Ridge Trail'), SITES).ignored).toEqual([])
    })

    it('excluding an ignored high day also drops the ignored spike hours on that day', () => {
      const nordicHigh = sugg('Nordic Loop', 'high-day', '2024-01-14T00:00', '2024-01-15T00:00', 4000)
      const c: ProjectConfig = { ...base, dismissedSuggestions: [nordicHigh.id, ...spikes.map((x) => x.id)] }
      const snap = snapOf([], [...spikes, nordicHigh], c)
      const before = suggestionLists(snap, c, SITES)
      // Display order: the day (from 00:00) before its spike hours (from 02:00).
      expect(ids(before.ignored)).toEqual([[nordicHigh.id], spikes.map((x) => x.id)])
      const highGroup = before.ignored[0]
      const after = excludeIgnoredGroup(c, highGroup)
      expect(suggestionLists(snap, after, SITES)).toEqual({ review: [], ignored: [] })
    })
  })

  it('excludeIgnoredGroup adds the suggested exclusion and takes the group out of the ignored ones', () => {
    const [g] = groupSuggestions(spikes)
    const other = 'anomaly:Ridge Trail:zero-run:2024-03-01T00:00'
    const c: ProjectConfig = { ...defaultConfig(), dismissedSuggestions: [other, ...g.ids, 'merge:A|B'] }
    const next = excludeIgnoredGroup(c, g)
    expect(next.dismissedSuggestions).toEqual([other, 'merge:A|B'])
    expect(next.exclusions).toHaveLength(1)
    expect(next.exclusions[0]).toMatchObject(exclusionForGroup(g))
    expect(next.exclusions[0].source).toBe('suggestion')
    // Deleting that exclusion later offers the suggestion for review again (not as ignored).
    const deleted = removeExclusion(next, next.exclusions[0].id)
    const snap = { exclusionSuggestions: [], ignoredExclusionSuggestions: spikes, config: c }
    const lists = suggestionLists(snap, deleted, SITES)
    expect(lists.review.map((x) => x.ids)).toEqual([g.ids])
    expect(lists.ignored).toEqual([])
  })

  it('anyHourlyChart is true when a group has a profile with an hourly value', () => {
    const profile = (site: string, date: number, hours: (number | null)[]) => ({
      site,
      date,
      hours,
      coarseUsers: 0,
      coarseBins: 0,
      typical: null,
      typicalDays: 0,
    })
    const [g] = groupSuggestions(spikes)
    const [zero] = groupSuggestions([sugg('Nordic Loop', 'zero-run', '2024-01-14T00:00', '2024-01-17T00:00', 0)])
    const day = ms(2024, 1, 14)
    const filled = new Map([[profileKey('Nordic Loop', day), profile('Nordic Loop', day, Array.from({ length: 24 }, () => 3))]])
    const empty = new Map([[profileKey('Nordic Loop', day), profile('Nordic Loop', day, Array.from({ length: 24 }, () => null))]])
    expect(anyHourlyChart([g], filled)).toBe(true)
    expect(anyHourlyChart([g], empty)).toBe(false)
    expect(anyHourlyChart([g], new Map())).toBe(false)
    // Zero runs get no chart even when their day has a profile.
    expect(anyHourlyChart([zero], filled)).toBe(false)
    expect(anyHourlyChart([], filled)).toBe(false)
  })

  it('suggestionMarks marks the groups to review for the site, and only the shown ignored group', () => {
    const ridgeHigh = sugg('Ridge Trail', 'high-day', '2024-01-14T00:00', '2024-01-15T00:00', 900)
    const ridgeZero = sugg('Ridge Trail', 'zero-run', '2024-03-01T00:00', '2024-03-06T00:00', 0)
    const nordicHigh = sugg('Nordic Loop', 'high-day', '2024-02-01T00:00', '2024-02-02T00:00', 900)
    const lists = {
      review: groupSuggestions([...spikes, ridgeHigh]),
      ignored: groupSuggestions([nordicHigh, ridgeZero]),
    }
    const nordic = { id: spikes[0].id, start: ms(2024, 1, 14, 2), end: ms(2024, 1, 14, 6), label: 'Spike hours' }
    expect(suggestionMarks(lists, 'Nordic Loop', null)).toEqual([nordic])
    // A focused group to review changes nothing; an ignored one from another site isn't marked.
    expect(suggestionMarks(lists, 'Nordic Loop', spikes[0].id)).toEqual([nordic])
    expect(suggestionMarks(lists, 'Nordic Loop', ridgeZero.id)).toEqual([nordic])
    expect(suggestionMarks(lists, 'Nordic Loop', nordicHigh.id)).toEqual([
      nordic,
      { id: nordicHigh.id, start: ms(2024, 2, 1), end: ms(2024, 2, 2), label: 'Unusual high day (ignored)' },
    ])
    expect(suggestionMarks(lists, 'Ridge Trail', null)).toEqual([{ id: ridgeHigh.id, start: ms(2024, 1, 14), end: ms(2024, 1, 15), label: 'Unusual high day' }])
    expect(suggestionMarks(lists, null, null)).toEqual([])
  })
})

describe('timeline helpers', () => {
  it('turns picks into whole-day or whole-hour ranges in either order', () => {
    expect(dayRangeFromPicks(ms(2025, 2, 3, 15), ms(2025, 2, 1, 9))).toEqual({ start: ms(2025, 2, 1), end: ms(2025, 2, 4) })
    expect(dayRangeFromPicks(ms(2025, 2, 1, 1), ms(2025, 2, 1, 2))).toEqual({ start: ms(2025, 2, 1), end: ms(2025, 2, 2) })
    expect(hourRangeFromPicks(ms(2025, 2, 1, 5) + 20 * 60_000, ms(2025, 2, 1, 2) + 10 * 60_000)).toEqual({
      start: ms(2025, 2, 1, 2),
      end: ms(2025, 2, 1, 6),
    })
    expect(hourRangeFromPicks(ms(2025, 2, 1, 5), ms(2025, 2, 1, 5))).toEqual({ start: ms(2025, 2, 1, 5), end: ms(2025, 2, 1, 6) })
  })

  it('pads and clamps zoom windows', () => {
    const bounds = { start: ms(2022, 11, 1), end: ms(2025, 6, 3) }
    expect(zoomWindow({ start: ms(2024, 1, 14, 2), end: ms(2024, 1, 14, 6) }, bounds)).toEqual({ start: ms(2024, 1, 14) - 21 * D, end: ms(2024, 1, 15) + 21 * D })
    expect(zoomWindow({ start: ms(2022, 11, 2), end: ms(2022, 11, 3) }, bounds, 10).start).toBe(bounds.start)
    expect(zoomWindow({ start: ms(2025, 6, 1), end: ms(2025, 6, 2) }, bounds, 10).end).toBe(bounds.end)
  })
})

describe('form', () => {
  it('puts ranges into the form', () => {
    const f = formWithRange(emptyForm('all'), { start: ms(2025, 2, 1), end: ms(2025, 2, 4) })
    expect(f).toMatchObject({ startDate: '2025-02-01', endDate: '2025-02-03', includeHours: false })
    const h = formWithRange(emptyForm('all'), { start: ms(2024, 1, 14, 2), end: ms(2024, 1, 14, 6) })
    expect(h).toMatchObject({ startDate: '2024-01-14', endDate: '2024-01-14', includeHours: true, startHour: 2, endHour: 6 })
    // Whole days with hours switched on: start 00:00, end 24:00 on the last day.
    const w = formWithRange({ ...emptyForm('all'), includeHours: true }, { start: ms(2025, 2, 1), end: ms(2025, 2, 4) })
    expect(w).toMatchObject({ startDate: '2025-02-01', endDate: '2025-02-03', startHour: 0, endHour: 24 })
  })

  it('round-trips saved exclusions through the form', () => {
    const days = ex({ appliesTo: { kind: 'site', name: 'Ridge Trail' }, start: '2025-02-01T00:00', end: '2025-02-04T00:00', reason: 'Knocked over' })
    const f = formFromExclusion(days)
    expect(f).toMatchObject({ target: 'site:Ridge Trail', startDate: '2025-02-01', endDate: '2025-02-03', includeHours: false, reason: 'Knocked over' })
    expect(exclusionFromForm(f!, true)).toEqual({ appliesTo: days.appliesTo, start: days.start, end: days.end, reason: 'Knocked over', source: 'manual' })
    const hours = ex({ appliesTo: { kind: 'counter', name: 'Nordic Lop' }, start: '2024-01-14T22:00', end: '2024-01-15T03:00' })
    const g = formFromExclusion(hours)
    expect(g).toMatchObject({ includeHours: true, startDate: '2024-01-14', startHour: 22, endDate: '2024-01-15', endHour: 3, reason: '' })
    expect(exclusionFromForm(g!, true)).toEqual({ appliesTo: hours.appliesTo, start: hours.start, end: hours.end, source: 'manual' })
    expect(formFromExclusion({ ...hours, end: 'x' })).toBeNull()
  })

  it('validates ranges in plain language', () => {
    const base = { ...emptyForm('all'), startDate: '2025-02-03', endDate: '2025-02-01' }
    expect(formRange({ ...base, startDate: '' }, true).error).toBe('Choose the first day.')
    expect(formRange({ ...base, endDate: '' }, true).error).toBe('Choose the last day.')
    expect(formRange(base, true).error).toBe('The last day is before the first day.')
    const sameDay = { ...base, endDate: '2025-02-03', includeHours: true, startHour: 10, endHour: 8 }
    expect(formRange(sameDay, true).error).toBe('The end time must be after the start time.')
    // Hours are ignored where they are not allowed (whole days instead).
    expect(formRange(sameDay, false).range).toEqual({ start: ms(2025, 2, 3), end: ms(2025, 2, 4) })
    expect(formRange({ ...sameDay, endHour: 24 }, true).range).toEqual({ start: ms(2025, 2, 3, 10), end: ms(2025, 2, 4) })
  })

  it('builds whole-day exclusions when hours are off or not allowed, and trims the reason', () => {
    const f = { ...emptyForm('site:Valley Path'), startDate: '2025-02-01', endDate: '2025-02-01', includeHours: true, startHour: 3, endHour: 5, reason: '  ' }
    expect(exclusionFromForm(f, false)).toEqual({ appliesTo: { kind: 'site', name: 'Valley Path' }, start: '2025-02-01T00:00', end: '2025-02-02T00:00', source: 'manual' })
    expect(exclusionFromForm(f, true)).toMatchObject({ start: '2025-02-01T03:00', end: '2025-02-01T05:00' })
    expect(() => exclusionFromForm({ ...f, target: 'bad' }, true)).toThrow()
    expect(() => exclusionFromForm({ ...f, startDate: '' }, true)).toThrow('Choose the first day.')
  })
})

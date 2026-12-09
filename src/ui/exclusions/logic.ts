/**
 * Pure helpers for the Exclusions step (SPEC §7.4, A9): target labels and options, human date ranges, range
 * summaries, which exclusions affect a site, removed-user figures from the timelines, suggestion grouping and the
 * add/edit form. No React, no DOM: unit-tested in tests/unit/exclusions-logic.test.ts.
 *
 * Times are naive wall-clock ms (SPEC §3): only UTC accessors and src/lib/time.ts helpers are used.
 */
import { addExclusion, exclusionFromDays, exclusionFromMs, exclusionRangeMs, undismissSuggestions } from '../../lib/config'
import { formatTotal } from '../../lib/format'
import { compareNames, normalizeName } from '../../lib/names'
import { compareExclusionSuggestions, splitExclusionSuggestions } from '../../lib/suggest'
import { dayStart, formatDate, formatDateHuman, MONTH_SHORT, parseIsoLocal, parts } from '../../lib/time'
import {
  DAY_MS,
  HOUR_MS,
  type Exclusion,
  type ExclusionSuggestion,
  type ExclusionTarget,
  type Ms,
  type ProjectConfig,
  type SiteTimeline,
  type SuggestionDayProfile,
  type TimelineDay,
} from '../../lib/types'
import { plural } from '../../state/logic'

/** A site and the names in counter files mapped to it (SiteSummary / SiteSeries shape). */
export interface SiteRef {
  site: string
  rawNames: string[]
}

/** SiteRef plus what kind of bins the site holds (SiteSummary shape). */
export interface SiteDataRef extends SiteRef {
  hasCoarse: boolean
}

/** Half-open [start, end) in naive ms. */
export interface Range {
  start: Ms
  end: Ms
}

/* ================================================================== */
/* Targets                                                             */
/* ================================================================== */

export const EVERY_SITE_LABEL = 'Every site'

/** Select value for a target: "all", "site:<name>" or "counter:<name>". */
export function encodeTarget(t: ExclusionTarget): string {
  return t.kind === 'all' ? 'all' : `${t.kind}:${t.name}`
}

export function decodeTarget(v: string): ExclusionTarget | null {
  if (v === 'all') return { kind: 'all' }
  const i = v.indexOf(':')
  if (i < 0) return null
  const kind = v.slice(0, i)
  const name = v.slice(i + 1)
  if (!name) return null
  if (kind === 'site' || kind === 'counter') return { kind, name }
  return null
}

/** The site a name in a counter file belongs to, or null when no loaded site has it. */
export function siteOfRawName(rawName: string, sites: readonly SiteRef[]): string | null {
  const n = normalizeName(rawName)
  return sites.find((s) => s.rawNames.includes(n))?.site ?? null
}

/** "Every site", "Nordic Loop" or "Nordic Loop › Nordic Lop" (a counter within a combined site). */
export function targetLabel(t: ExclusionTarget, sites: readonly SiteRef[]): string {
  if (t.kind === 'all') return EVERY_SITE_LABEL
  const name = normalizeName(t.name)
  if (t.kind === 'site') return name
  const site = siteOfRawName(name, sites)
  return site === null ? `Counter “${name}”` : `${site} › ${name}`
}

export interface TargetOption {
  value: string
  label: string
  target: ExclusionTarget
}

/**
 * Target choices: "Every site", then each site (alphabetical) followed by its counters when it combines two or more
 * names in counter files ("Site › counter name").
 */
export function targetOptions(sites: readonly SiteRef[]): TargetOption[] {
  const out: TargetOption[] = [{ value: 'all', label: EVERY_SITE_LABEL, target: { kind: 'all' } }]
  const sorted = sites.slice().sort((a, b) => compareNames(a.site, b.site))
  for (const s of sorted) {
    const site: ExclusionTarget = { kind: 'site', name: s.site }
    out.push({ value: encodeTarget(site), label: s.site, target: site })
    if (s.rawNames.length < 2) continue
    for (const raw of s.rawNames.slice().sort(compareNames)) {
      const counter: ExclusionTarget = { kind: 'counter', name: raw }
      out.push({ value: encodeTarget(counter), label: `${s.site} › ${raw}`, target: counter })
    }
  }
  return out
}

/** True when an exclusion removes data from `site` (Every site, that site, or one of its counters). */
export function exclusionAffectsSite(ex: Pick<Exclusion, 'appliesTo'>, site: SiteRef): boolean {
  const t = ex.appliesTo
  if (!t) return false
  if (t.kind === 'all') return true
  if (t.kind === 'site') return normalizeName(t.name) === site.site
  return site.rawNames.includes(normalizeName(t.name))
}

/** Identity of an exclusion as far as removed figures go (id, target and range; not the reason). */
export function exclusionKey(ex: Pick<Exclusion, 'id' | 'appliesTo' | 'start' | 'end'>): string {
  const t = ex.appliesTo
  return `${ex.id}|${t?.kind ?? ''}|${t && t.kind !== 'all' ? t.name : ''}|${ex.start}|${ex.end}`
}

/** Sites a target removes data from. */
export function sitesForTarget(t: ExclusionTarget, sites: readonly SiteRef[]): SiteRef[] {
  return sites.filter((s) => exclusionAffectsSite({ appliesTo: t }, s))
}

/** Parsed ranges of the exclusions that affect `site` (malformed ones skipped). */
export function exclusionRangesForSite(exclusions: readonly Exclusion[], site: SiteRef): Range[] {
  const out: Range[] = []
  for (const ex of exclusions) {
    if (!exclusionAffectsSite(ex, site)) continue
    const r = exclusionRangeMs(ex)
    if (r) out.push(r)
  }
  return out.sort((a, b) => a.start - b.start)
}

/**
 * Whether hour-precision ranges make sense for a target (SPEC §7.4: sites with non-hourly data allow whole days
 * only), with a plain-language note for the form.
 */
export function hoursAllowedFor(
  t: ExclusionTarget,
  sites: readonly SiteDataRef[],
  rawNames: readonly { rawName: string; binHours: number[] }[],
): { allowed: boolean; note: string | null } {
  if (t.kind === 'site') {
    const s = sites.find((x) => x.site === normalizeName(t.name))
    if (s?.hasCoarse) return { allowed: false, note: `${s.site} has daily (not hourly) totals, so it can only be excluded in whole days.` }
    return { allowed: true, note: null }
  }
  if (t.kind === 'counter') {
    const r = rawNames.find((x) => x.rawName === normalizeName(t.name))
    if (r && r.binHours.some((h) => h !== 1)) {
      return { allowed: false, note: `“${r.rawName}” has daily (not hourly) totals, so it can only be excluded in whole days.` }
    }
    return { allowed: true, note: null }
  }
  const coarse = sites.filter((s) => s.hasCoarse).map((s) => s.site)
  if (coarse.length === 0) return { allowed: true, note: null }
  if (coarse.length === sites.length) return { allowed: false, note: 'No site has hourly data, so exclusions cover whole days.' }
  return {
    allowed: true,
    note: `${coarse.join(', ')} ${coarse.length === 1 ? 'has' : 'have'} daily totals: any day the range touches is removed there in full.`,
  }
}

/* ================================================================== */
/* Ranges as text                                                      */
/* ================================================================== */

function isMidnight(ms: Ms): boolean {
  return ((ms % DAY_MS) + DAY_MS) % DAY_MS === 0
}

function hhmm(ms: Ms): string {
  return `${String(parts(ms).hour).padStart(2, '0')}:00`
}

/** Days touched, whole hours, and whether both ends fall on midnight. */
export function rangeStats(r: Range): { days: number; hours: number; wholeDays: boolean } {
  return {
    days: Math.round((dayStart(r.end - 1) - dayStart(r.start)) / DAY_MS) + 1,
    hours: Math.round((r.end - r.start) / HOUR_MS),
    wholeDays: isMidnight(r.start) && isMidnight(r.end),
  }
}

/**
 * Human date range. Whole days show the inclusive last day: "Feb 1, 2025", "Feb 1–3, 2025",
 * "Feb 28 – Mar 2, 2025", "Dec 30, 2024 – Jan 2, 2025". Hour ranges show the end time (exclusive):
 * "Jan 14, 2024, 02:00–06:00", "Jan 14, 2024 22:00 – Jan 16, 2024 03:00" or "Mar 28, 2024 06:00 – May 17, 2024 24:00".
 */
export function formatRange(r: Range): string {
  const { wholeDays } = rangeStats(r)
  if (wholeDays) {
    const a = parts(r.start)
    const b = parts(r.end - DAY_MS)
    if (r.end - r.start <= DAY_MS) return formatDateHuman(r.start)
    if (a.year === b.year && a.month === b.month) return `${MONTH_SHORT[a.month - 1]} ${a.day}–${b.day}, ${a.year}`
    if (a.year === b.year) return `${MONTH_SHORT[a.month - 1]} ${a.day} – ${MONTH_SHORT[b.month - 1]} ${b.day}, ${a.year}`
    return `${formatDateHuman(r.start)} – ${formatDateHuman(r.end - DAY_MS)}`
  }
  if (dayStart(r.start) === dayStart(r.end - 1)) {
    const endLabel = isMidnight(r.end) ? '24:00' : hhmm(r.end)
    return `${formatDateHuman(r.start)}, ${hhmm(r.start)}–${endLabel}`
  }
  // An end at midnight reads as 24:00 on the last day, as in the form.
  const end = isMidnight(r.end) ? `${formatDateHuman(r.end - DAY_MS)} 24:00` : `${formatDateHuman(r.end)} ${hhmm(r.end)}`
  return `${formatDateHuman(r.start)} ${hhmm(r.start)} – ${end}`
}

/* ================================================================== */
/* Users in a range (from the whole-record timelines, A9)              */
/* ================================================================== */

export interface RangeUsers {
  users: number
  /** Days in the range with any recorded or excluded data. */
  daysWithData: number
  /** Days with data that the range covers only partly (hour-precision ends). */
  partialDays: number
}

/** First index whose date is ≥ t (days sorted by date). */
function lowerBound(days: readonly TimelineDay[], t: Ms): number {
  let lo = 0
  let hi = days.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (days[mid].date < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Users of one site's timeline inside a range.
 * - 'recorded': everything recorded on fully covered days (kept + already excluded), i.e. what excluding the range
 *   would remove. Partly covered days are only counted in `partialDays` (the timeline is daily, so their share is
 *   unknown).
 * - 'removed': users already removed by exclusions on the days the range touches (exact when no other exclusion
 *   removes data on the same days).
 */
export function usersInRange(days: readonly TimelineDay[], r: Range, mode: 'recorded' | 'removed'): RangeUsers {
  const out: RangeUsers = { users: 0, daysWithData: 0, partialDays: 0 }
  for (let i = lowerBound(days, dayStart(r.start)); i < days.length && days[i].date < r.end; i++) {
    const d = days[i]
    const overlap = Math.min(d.date + DAY_MS, r.end) - Math.max(d.date, r.start)
    if (overlap <= 0) continue
    const hasData = d.hoursCovered + d.excludedHours > 0 || d.value + d.excludedValue > 0
    if (!hasData) continue
    out.daysWithData++
    const full = overlap >= DAY_MS
    if (!full) out.partialDays++
    if (mode === 'removed') out.users += d.excludedValue
    else if (full) out.users += d.value + d.excludedValue
  }
  return out
}

function timelineOf(timelines: readonly SiteTimeline[], site: string): SiteTimeline | undefined {
  return timelines.find((t) => t.site === site)
}

/** Users a saved exclusion removes (summed over the sites it affects), or null for a malformed range. */
export function removedByExclusion(
  ex: Pick<Exclusion, 'appliesTo' | 'start' | 'end'>,
  sites: readonly SiteRef[],
  timelines: readonly SiteTimeline[],
): RangeUsers | null {
  const r = exclusionRangeMs(ex)
  if (!r) return null
  const total: RangeUsers = { users: 0, daysWithData: 0, partialDays: 0 }
  for (const s of sitesForTarget(ex.appliesTo, sites)) {
    const tl = timelineOf(timelines, s.site)
    if (!tl) continue
    const u = usersInRange(tl.days, r, 'removed')
    total.users += u.users
    total.daysWithData += u.daysWithData
    total.partialDays += u.partialDays
  }
  return total
}

/**
 * What a new (or edited) exclusion would remove. `users` is null when it can't be known from daily totals: a single
 * counter inside a combined site, or a range that covers part of a day with data.
 */
export function previewRemoval(
  t: ExclusionTarget,
  r: Range,
  sites: readonly SiteRef[],
  timelines: readonly SiteTimeline[],
): { users: number | null; daysWithData: number } {
  let users = 0
  let daysWithData = 0
  let unknown = false
  for (const s of sitesForTarget(t, sites)) {
    const tl = timelineOf(timelines, s.site)
    if (!tl) continue
    const u = usersInRange(tl.days, r, 'recorded')
    users += u.users
    daysWithData += u.daysWithData
    if (u.partialDays > 0) unknown = true
    if (t.kind === 'counter' && s.rawNames.length > 1) unknown = true
  }
  return { users: unknown ? null : users, daysWithData }
}

function usersText(users: number): string {
  return `${formatTotal(users)} ${Math.round(users) === 1 ? 'user' : 'users'} removed`
}

/**
 * "Feb 1–3, 2025 · 3 days · 72 hours · 1,234 users removed" (SPEC §7.4). Days are listed for whole-day ranges only.
 * `users` null → "users removed are counted when you save"; `daysWithData` 0 → "no data recorded in this range".
 */
export function rangeSummary(r: Range, users: number | null, daysWithData: number, withRange = true): string {
  const st = rangeStats(r)
  const out: string[] = []
  if (withRange) out.push(formatRange(r))
  if (st.wholeDays) out.push(plural(st.days, 'day'))
  out.push(plural(st.hours, 'hour'))
  if (daysWithData === 0) out.push('no data recorded in this range')
  else if (users === null) out.push('users removed are counted when you save')
  else out.push(usersText(users))
  return out.join(' · ')
}

/** Collapsed card summary: "2 exclusions · 1,234 users removed" or "None", plus suggestions waiting for review. */
export function cardSummary(exclusionCount: number, removedUsers: number, suggestionCount: number): string {
  const out = exclusionCount === 0 ? ['None'] : [plural(exclusionCount, 'exclusion'), usersText(removedUsers)]
  if (suggestionCount > 0) out.push(`${plural(suggestionCount, 'suggestion')} to review`)
  return out.join(' · ')
}

/* ================================================================== */
/* Suggested exclusions                                                */
/* ================================================================== */

/** One row in the suggestions list: a single suggestion, or consecutive spike hours at one site merged. */
export interface SuggestionGroup {
  /** Id of the first member (stable React key). */
  id: string
  ids: string[]
  site: string
  kind: ExclusionSuggestion['kind']
  /** Config strings of the whole (merged) half-open range. */
  start: string
  end: string
  value: number
  members: ExclusionSuggestion[]
}

/**
 * Group suggestions for display: spike hours at the same site whose ranges touch (one hour after the other) become
 * one row, so a single faulty night is reviewed (and excluded or ignored) once. Order is kept (first member).
 */
export function groupSuggestions(list: readonly ExclusionSuggestion[]): SuggestionGroup[] {
  const out: SuggestionGroup[] = []
  const lastSpike = new Map<string, SuggestionGroup>()
  for (const s of list) {
    if (s.kind === 'spike-hour') {
      const g = lastSpike.get(s.site)
      if (g && g.end === s.start) {
        g.end = s.end
        g.value += s.value
        g.ids.push(s.id)
        g.members.push(s)
        continue
      }
    }
    const g: SuggestionGroup = { id: s.id, ids: [s.id], site: s.site, kind: s.kind, start: s.start, end: s.end, value: s.value, members: [s] }
    out.push(g)
    if (s.kind === 'spike-hour') lastSpike.set(s.site, g)
  }
  return out
}

/** Parsed range of a group (null if malformed). */
export function groupRange(g: Pick<SuggestionGroup, 'start' | 'end'>): Range | null {
  const start = parseIsoLocal(g.start)
  const end = parseIsoLocal(g.end)
  return start !== null && end !== null && end > start ? { start, end } : null
}

/** "Spike hour", "Spike hours", "Unusual high day", "Zero counts for 5 days". */
export function suggestionKindLabel(g: Pick<SuggestionGroup, 'kind' | 'start' | 'end' | 'ids'>): string {
  if (g.kind === 'spike-hour') return g.ids.length > 1 ? 'Spike hours' : 'Spike hour'
  if (g.kind === 'high-day') return 'Unusual high day'
  const r = groupRange(g)
  const days = r ? Math.max(1, Math.round((r.end - r.start) / DAY_MS)) : 0
  return `Zero counts for ${days} days`
}

/** "512 users in one hour", "1,834 users in 4 hours", "3,120 users that day", "No users recorded". */
export function suggestionValueText(g: Pick<SuggestionGroup, 'kind' | 'value' | 'ids'>): string {
  const users = `${formatTotal(g.value)} ${Math.round(g.value) === 1 ? 'user' : 'users'}`
  if (g.kind === 'spike-hour') return `${users} in ${g.ids.length === 1 ? 'one hour' : `${g.ids.length} hours`}`
  if (g.kind === 'high-day') return `${users} that day`
  return 'No users recorded'
}

/** First sentence of a text (up to the first ".", "!" or "?" followed by a space or the end). */
export function firstSentence(s: string): string {
  const m = /^(.+?[.!?])(?=\s|$)/s.exec(s.trim())
  return m ? m[1] : s.trim()
}

/** The full explanation shown for a group. */
export function suggestionExplanation(g: SuggestionGroup): string {
  const first = g.members[0]?.reason ?? ''
  if (g.members.length < 2) return first
  const rest = first
    .trim()
    .slice(firstSentence(first).length)
    .trim()
    .replace('exclude it: the hour is then', 'exclude them: the hours are then')
  return `${groupReason(g)}${rest ? ` ${rest}` : ''}`
}

/** The short reason stored with an exclusion created from a suggestion (the headline sentence). */
export function groupReason(g: SuggestionGroup): string {
  if (g.members.length < 2) return firstSentence(g.members[0]?.reason ?? suggestionKindLabel(g))
  const r = groupRange(g)
  return `Unusual spikes: ${formatTotal(g.value)} users in ${g.members.length} hours in a row${r ? ` (${formatRange(r)})` : ''}.`
}

/** The exclusion "Exclude" creates for a group: the whole range at its site, source "suggestion". */
export function exclusionForGroup(g: SuggestionGroup): Omit<Exclusion, 'id'> {
  return { appliesTo: { kind: 'site', name: g.site }, start: g.start, end: g.end, reason: groupReason(g), source: 'suggestion' }
}

/**
 * True when a group no longer needs review in the current (possibly not yet recomputed) config: every member was
 * dismissed, or the range is covered by exclusions that remove the whole site (same rule as the engine).
 */
export function isGroupHandled(g: SuggestionGroup, config: Pick<ProjectConfig, 'exclusions' | 'dismissedSuggestions'>, site: SiteRef | undefined): boolean {
  const dismissed = new Set(config.dismissedSuggestions ?? [])
  if (g.ids.every((id) => dismissed.has(id))) return true
  return isGroupCovered(g, config, site)
}

/** True when the group's range is covered by exclusions that remove the whole site (same rule as the engine). */
export function isGroupCovered(g: SuggestionGroup, config: Pick<ProjectConfig, 'exclusions'>, site: SiteRef | undefined): boolean {
  const r = groupRange(g)
  if (!r) return false
  const ranges: Range[] = []
  for (const ex of config.exclusions ?? []) {
    const t = ex.appliesTo
    const whole =
      t?.kind === 'all' ||
      (t?.kind === 'site' && normalizeName(t.name) === g.site) ||
      (t?.kind === 'counter' && site !== undefined && site.rawNames.length === 1 && site.rawNames[0] === normalizeName(t.name))
    if (!whole) continue
    const er = exclusionRangeMs(ex)
    if (er) ranges.push(er)
  }
  ranges.sort((a, b) => a.start - b.start)
  let cur = r.start
  for (const x of ranges) {
    if (x.start > cur) break
    if (x.end > cur) cur = x.end
    if (cur >= r.end) return true
  }
  return cur >= r.end
}

/** The suggestions to review and the ignored ones, as rows (groups). */
export interface SuggestionLists {
  review: SuggestionGroup[]
  ignored: SuggestionGroup[]
}

/** The snapshot fields suggestionLists reads (a Snapshot fits). */
export interface SuggestionSource {
  exclusionSuggestions: readonly ExclusionSuggestion[]
  ignoredExclusionSuggestions: readonly ExclusionSuggestion[]
  /** The config the lists were computed from. */
  config: Pick<ProjectConfig, 'siteAliases'>
}

/**
 * Suggestion rows under the current (possibly not yet recomputed) config. The snapshot's two lists are pooled and
 * split again by config.dismissedSuggestions, so a suggestion moves between the lists as soon as the user ignores or
 * restores it. Suggestion ids carry the site name, and a rename or combine rewrites the dismissed ids at once
 * (config.ts moveDismissedAnomalies). While such a change is pending (site aliases differ from the snapshot's), the
 * snapshot's ignored suggestions stay ignored, so they don't flash back up for review; Ignore still applies at once.
 * Spike hours are grouped within each list (a group is all ignored or all to review). Groups whose range is covered
 * by exclusions that remove the whole site are left out of both lists.
 */
export function suggestionLists(
  snap: SuggestionSource,
  config: Pick<ProjectConfig, 'exclusions' | 'dismissedSuggestions' | 'siteAliases'>,
  sites: readonly SiteRef[],
): SuggestionLists {
  const sameNaming = JSON.stringify(snap.config.siteAliases ?? {}) === JSON.stringify(config.siteAliases ?? {})
  const pooled = [...snap.exclusionSuggestions, ...snap.ignoredExclusionSuggestions].sort(compareExclusionSuggestions)
  const keepIgnored = sameNaming ? [] : snap.ignoredExclusionSuggestions.map((x) => x.id)
  const split = splitExclusionSuggestions(pooled, { dismissedSuggestions: [...(config.dismissedSuggestions ?? []), ...keepIgnored] })
  const siteOf = (g: SuggestionGroup) => sites.find((s) => s.site === g.site)
  return {
    review: groupSuggestions(split.active).filter((g) => !isGroupHandled(g, config, siteOf(g))),
    ignored: groupSuggestions(split.ignored).filter((g) => !isGroupCovered(g, config, siteOf(g))),
  }
}

/**
 * Timeline marks for a site: every group to review, plus the ignored group the user asked to see (focusId, "Show on
 * timeline"), labelled "(ignored)". Other ignored groups aren't marked.
 */
export function suggestionMarks(
  lists: SuggestionLists,
  site: string | null,
  focusId: string | null,
): { id: string; start: Ms; end: Ms; label: string }[] {
  const mark = (g: SuggestionGroup, label: string) => {
    const r = groupRange(g)
    return r ? [{ id: g.id, start: r.start, end: r.end, label }] : []
  }
  return [
    ...lists.review.filter((g) => g.site === site).flatMap((g) => mark(g, suggestionKindLabel(g))),
    ...lists.ignored.filter((g) => g.site === site && g.id === focusId).flatMap((g) => mark(g, `${suggestionKindLabel(g)} (ignored)`)),
  ]
}

/**
 * Exclude an ignored group: the same exclusion as from the list to review, and its ids leave dismissedSuggestions,
 * so deleting the exclusion later offers the suggestion for review again (SPEC §6.4).
 */
export function excludeIgnoredGroup(config: ProjectConfig, g: SuggestionGroup): ProjectConfig {
  return addExclusion(undismissSuggestions(config, g.ids), exclusionForGroup(g))
}

/* ================================================================== */
/* Hourly view of suggested days                                       */
/* ================================================================== */

/** Lookup key of a SuggestionDayProfile (site and day). */
export function profileKey(site: string, date: Ms): string {
  return `${site}\u0000${date}`
}

/**
 * Days (00:00, ascending, distinct) a group's members start on, which get an hourly chart: high days and spike hours.
 * Zero runs get none (every hour is 0 by definition). Matches the days the engine profiles (suggestionDayProfiles).
 */
export function groupDays(g: Pick<SuggestionGroup, 'kind' | 'members'>): Ms[] {
  if (g.kind !== 'high-day' && g.kind !== 'spike-hour') return []
  const days = new Set<Ms>()
  for (const m of g.members) {
    const start = parseIsoLocal(m.start)
    if (start !== null) days.add(dayStart(start))
  }
  return [...days].sort((a, b) => a - b)
}

/** True when any of the groups draws an hourly chart (a profile with at least one hourly value). */
export function anyHourlyChart(groups: readonly SuggestionGroup[], profiles: ReadonlyMap<string, SuggestionDayProfile>): boolean {
  return groups.some((g) => groupDays(g).some((d) => profiles.get(profileKey(g.site, d))?.hours.some((v) => v !== null) ?? false))
}

/**
 * Hours 0–23 of `date` inside the range, for the chart to set apart (every hour when the range covers the whole day,
 * e.g. the middle day of a long run of spike hours), or null when the range covers none of them. The caller passes a
 * range only for spike hours: a high day is suggested whole, so no hour of it stands out.
 */
export function highlightedHours(r: Range, date: Ms): boolean[] | null {
  const out = Array.from({ length: 24 }, (_, h) => {
    const start = date + h * HOUR_MS
    return start < r.end && start + HOUR_MS > r.start
  })
  return out.some(Boolean) ? out : null
}

/* ================================================================== */
/* Timeline helpers                                                    */
/* ================================================================== */

/** Whole-day range from two picked instants (either order): first day 00:00 to the day after the last day. */
export function dayRangeFromPicks(a: Ms, b: Ms): Range {
  return { start: dayStart(Math.min(a, b)), end: dayStart(Math.max(a, b)) + DAY_MS }
}

/** Whole-hour range from two picked instants (either order), at least one hour. */
export function hourRangeFromPicks(a: Ms, b: Ms): Range {
  const start = Math.floor(Math.min(a, b) / HOUR_MS) * HOUR_MS
  const end = Math.max(start + HOUR_MS, Math.ceil(Math.max(a, b) / HOUR_MS) * HOUR_MS)
  return { start, end }
}

/** Zoom window around a range, padded by whole days and clamped to the record bounds. */
export function zoomWindow(r: Range, bounds: Range, padDays = 21): Range {
  const start = Math.max(bounds.start, dayStart(r.start) - padDays * DAY_MS)
  const end = Math.min(bounds.end, dayStart(r.end - 1) + DAY_MS + padDays * DAY_MS)
  return end > start ? { start, end } : { ...bounds }
}

/* ================================================================== */
/* Add / edit form                                                     */
/* ================================================================== */

export interface FormValues {
  /** encodeTarget() value. */
  target: string
  /** "YYYY-MM-DD" (first day). */
  startDate: string
  /** "YYYY-MM-DD" (last day, included). */
  endDate: string
  includeHours: boolean
  /** 0–23: start time on the first day. */
  startHour: number
  /** 1–24: end time (exclusive) on the last day; 24 = end of that day. */
  endHour: number
  reason: string
}

export function emptyForm(target: string): FormValues {
  return { target, startDate: '', endDate: '', includeHours: false, startHour: 0, endHour: 24, reason: '' }
}

/** Put a range into the form. Whole-day ranges keep the current hours setting; other ranges switch hours on. */
export function formWithRange(f: FormValues, r: Range): FormValues {
  const st = rangeStats(r)
  if (st.wholeDays && !f.includeHours) {
    return { ...f, startDate: formatDate(r.start), endDate: formatDate(r.end - DAY_MS), startHour: 0, endHour: 24 }
  }
  const endAtMidnight = isMidnight(r.end)
  return {
    ...f,
    includeHours: true,
    startDate: formatDate(r.start),
    startHour: parts(r.start).hour,
    endDate: formatDate(endAtMidnight ? r.end - DAY_MS : r.end),
    endHour: endAtMidnight ? 24 : parts(r.end).hour,
  }
}

/** Form values for editing a saved exclusion (null when its range is malformed). */
export function formFromExclusion(ex: Exclusion): FormValues | null {
  const r = exclusionRangeMs(ex)
  if (!r) return null
  return formWithRange({ ...emptyForm(encodeTarget(ex.appliesTo)), reason: ex.reason ?? '' }, r)
}

/** The range the form describes, or a plain-language problem. Hours are ignored when not allowed. */
export function formRange(f: FormValues, hoursAllowed: boolean): { range: Range; error?: undefined } | { range?: undefined; error: string } {
  const a = f.startDate ? parseIsoLocal(f.startDate) : null
  const b = f.endDate ? parseIsoLocal(f.endDate) : null
  if (a === null) return { error: 'Choose the first day.' }
  if (b === null) return { error: 'Choose the last day.' }
  if (b < a) return { error: 'The last day is before the first day.' }
  if (!f.includeHours || !hoursAllowed) return { range: { start: a, end: b + DAY_MS } }
  const start = a + f.startHour * HOUR_MS
  const end = b + f.endHour * HOUR_MS
  if (end <= start) return { error: 'The end time must be after the start time.' }
  return { range: { start, end } }
}

/** The exclusion the form creates (throws when the form is incomplete; check formRange first). */
export function exclusionFromForm(f: FormValues, hoursAllowed: boolean): Omit<Exclusion, 'id'> {
  const target = decodeTarget(f.target)
  if (!target) throw new Error('Choose what to exclude.')
  const res = formRange(f, hoursAllowed)
  if (!res.range) throw new Error(res.error)
  const reason = f.reason.trim() || undefined
  const whole = !f.includeHours || !hoursAllowed
  return whole ? exclusionFromDays(target, f.startDate, f.endDate, reason) : exclusionFromMs(target, res.range.start, res.range.end, reason)
}

export const START_HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }))
export const END_HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) => {
  const h = i + 1
  return { value: String(h), label: h === 24 ? '24:00 (end of day)' : `${String(h).padStart(2, '0')}:00` }
})

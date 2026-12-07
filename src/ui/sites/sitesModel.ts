/**
 * Pure helpers for the Sites step (SPEC §7.3). No React, no DOM: unit-tested in ./sitesModel.test.ts.
 *
 * Rows are derived from the CURRENT config (state.config) and the latest snapshot's raw-name data, so a rename,
 * combine or separate shows at once, before the engine has recomputed. Snapshot-only facts (device overlap hours,
 * timelines) are used only where the snapshot still describes the same site.
 */
import type { Snapshot } from '../../engine/protocol'
import { combineSites, isSiteRemoved, siteOf, siteSettings } from '../../lib/config'
import { compareNames, normalizeName } from '../../lib/names'
import { dayStart } from '../../lib/time'
import type {
  AnalysisResult,
  DeviceOverlapPolicy,
  MergeSuggestion,
  Ms,
  ProjectConfig,
  RawNameInfo,
  SiteSettings,
  TimelineDay,
} from '../../lib/types'
import type { AppActions } from '../../state/api'
import { plural } from '../../state/logic'

/* ================================================================== */
/* Copy                                                                */
/* ================================================================== */

export const HALVE_LABEL = 'Divide counts by 2'
export const HALVE_HELP = 'Use when the counter sees each visitor twice, e.g. on an out-and-back trail'
export const INCLUDE_LABEL = 'Include in All-sites totals'
export const INCLUDE_HELP = 'To approximate area visits, include only counters at separate entry points'
export const OVERLAP_LABEL = 'Overlapping counters'
export const OVERLAP_HELP =
  'Two counters in this site recorded the same hours. Choose whether they stood at the same spot or at different spots.'

export const OVERLAP_OPTIONS: { value: DeviceOverlapPolicy; label: string }[] = [
  { value: 'one', label: 'Same location: use one counter' },
  { value: 'sum', label: 'Different locations: add counts together' },
]

export function overlapLabel(p: DeviceOverlapPolicy): string {
  return OVERLAP_OPTIONS.find((o) => o.value === p)?.label ?? p
}

/** "“Ridge Trail”" — curly quotes for names in prose. */
export function q(name: string): string {
  return `“${name}”`
}

/** "“A”", "“A” and “B”", "“A”, “B” and “C”". */
export function nameList(names: string[]): string {
  const qs = names.map(q)
  if (qs.length <= 1) return qs.join('')
  return `${qs.slice(0, -1).join(', ')} and ${qs[qs.length - 1]}`
}

/** "12,345 hours", "540 days" or "80 readings", by the widths of the bins. */
export function amountText(binCount: number, binHours: number[]): string {
  if (binHours.length === 0 || (binHours.length === 1 && binHours[0] === 1)) return plural(binCount, 'hour')
  if (binHours.length === 1 && binHours[0] === 24) return plural(binCount, 'day')
  return plural(binCount, 'reading')
}

/* ================================================================== */
/* Rows                                                                */
/* ================================================================== */

export interface CounterRow {
  info: RawNameInfo
  /** Site under the current config. */
  site: string
  isNew: boolean
  /** True when this is the only counter (with or without data) in its current site. */
  alone: boolean
  /** True when its current site is removed from the results. */
  removed: boolean
}

export interface SiteRow {
  site: string
  /** Every loaded raw name mapped here under the current config (sorted). */
  rawNames: string[]
  settings: SiteSettings
  serials: string[]
  first: Ms | null
  last: Ms | null
  binCount: number
  /** Bin widths in hours over its counters (for amountText). */
  binHours: number[]
  /** Hours where ≥ 2 devices overlapped (from the snapshot; 0 while the snapshot describes a different site). */
  deviceOverlapHours: number
  /** Stable React key that survives a rename (the sorted raw names). */
  key: string
}

/** Raw names grouped by their site under `config` (all loaded raw names, including ones with no data). */
export function rawNamesBySite(rawNames: Pick<RawNameInfo, 'rawName'>[], config: ProjectConfig): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const r of rawNames) {
    const s = siteOf(config, r.rawName)
    let list = out.get(s)
    if (!list) out.set(s, (list = []))
    list.push(r.rawName)
  }
  for (const list of out.values()) list.sort(compareNames)
  return out
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const s = new Set(a)
  return b.every((x) => s.has(x))
}

/**
 * Site rows under the current config. Sites with no surviving bins are left out (SPEC §7.3: their config entries are
 * kept but they don't appear), and so are removed sites (see deriveRemovedSiteRows). Sorted by name.
 */
export function deriveSiteRows(snapshot: Pick<Snapshot, 'rawNames' | 'sites'>, config: ProjectConfig): SiteRow[] {
  return deriveRows(snapshot, config, false)
}

/** Rows of the sites removed from the results that have data in the loaded files (the "Removed sites" list). */
export function deriveRemovedSiteRows(snapshot: Pick<Snapshot, 'rawNames' | 'sites'>, config: ProjectConfig): SiteRow[] {
  return deriveRows(snapshot, config, true)
}

function deriveRows(snapshot: Pick<Snapshot, 'rawNames' | 'sites'>, config: ProjectConfig, removed: boolean): SiteRow[] {
  const groups = rawNamesBySite(snapshot.rawNames, config)
  const info = new Map(snapshot.rawNames.map((r) => [r.rawName, r]))
  const rows: SiteRow[] = []
  for (const [site, names] of groups) {
    if (isSiteRemoved(config, site) !== removed) continue
    let binCount = 0
    let first: Ms | null = null
    let last: Ms | null = null
    const serials = new Set<string>()
    const hours = new Set<number>()
    for (const n of names) {
      const r = info.get(n)
      if (!r) continue
      binCount += r.binCount
      if (r.first !== null && (first === null || r.first < first)) first = r.first
      if (r.last !== null && (last === null || r.last > last)) last = r.last
      for (const s of r.serials) serials.add(s)
      for (const h of r.binHours) hours.add(h)
    }
    if (binCount === 0) continue
    const snap = snapshot.sites.find((s) => s.site === site)
    const sameSite = !!snap && sameSet(snap.rawNames, names)
    rows.push({
      site,
      rawNames: names,
      settings: siteSettings(config, site),
      serials: [...serials].sort(),
      first,
      last,
      binCount,
      binHours: [...hours].sort((a, b) => a - b),
      deviceOverlapHours: sameSite && snap ? snap.deviceOverlapHours : 0,
      key: names.join('\u0000'),
    })
  }
  return rows.sort((a, b) => compareNames(a.site, b.site))
}

/** Counter rows (every loaded raw name), in the snapshot's order (alphabetical). */
export function deriveCounterRows(
  snapshot: Pick<Snapshot, 'rawNames'>,
  config: ProjectConfig,
  newCounterNames: string[],
): CounterRow[] {
  const groups = rawNamesBySite(snapshot.rawNames, config)
  const isNew = new Set(newCounterNames.map(normalizeName))
  return snapshot.rawNames.map((info) => {
    const site = siteOf(config, info.rawName)
    return {
      info,
      site,
      isNew: isNew.has(normalizeName(info.rawName)),
      alone: (groups.get(site)?.length ?? 0) <= 1,
      removed: isSiteRemoved(config, site),
    }
  })
}

/* ================================================================== */
/* Summary line                                                        */
/* ================================================================== */

/** "3 sites · 1 combined · 2 divided by 2 · 1 not in All sites · 1 removed · 1 suggestion to review". */
export function sitesSummary(rows: Pick<SiteRow, 'rawNames' | 'settings'>[], suggestions: number, removed = 0): string {
  const parts = [plural(rows.length, 'site')]
  const combined = rows.filter((r) => r.rawNames.length > 1).length
  const halved = rows.filter((r) => r.settings.halve).length
  const left = rows.filter((r) => !r.settings.includeInAll).length
  if (combined) parts.push(`${combined} combined`)
  if (halved) parts.push(`${halved} divided by 2`)
  if (left) parts.push(`${left} not in All sites`)
  if (removed) parts.push(`${removed} removed`)
  if (suggestions) parts.push(plural(suggestions, 'suggestion') + ' to review')
  return parts.join(' · ')
}

/* ================================================================== */
/* Combine                                                             */
/* ================================================================== */

export interface SettingDiff {
  label: string
  /** Value in the site being combined (it will be dropped). */
  from: string
  /** Value in the target site (it will be kept). */
  into: string
}

const onOff = (v: boolean) => (v ? 'On' : 'Off')

/** Settings that differ between two sites (the ones combineSites reports through settingsDiffered). */
export function settingsDifferences(from: SiteSettings, into: SiteSettings): SettingDiff[] {
  const out: SettingDiff[] = []
  if (from.halve !== into.halve) out.push({ label: HALVE_LABEL, from: onOff(from.halve), into: onOff(into.halve) })
  if (from.includeInAll !== into.includeInAll) {
    out.push({ label: INCLUDE_LABEL, from: onOff(from.includeInAll), into: onOff(into.includeInAll) })
  }
  if (from.deviceOverlap !== into.deviceOverlap) {
    out.push({ label: OVERLAP_LABEL, from: overlapLabel(from.deviceOverlap), into: overlapLabel(into.deviceOverlap) })
  }
  return out
}

/** Exclusions scoped to the whole of `site` (they become counter-scoped when the site is combined into another). */
export function siteScopedExclusions(config: ProjectConfig, site: string): number {
  const s = normalizeName(site)
  return config.exclusions.filter((e) => e.appliesTo.kind === 'site' && normalizeName(e.appliesTo.name) === s).length
}

/** Exclusions that mention `site` (site-scoped) or one of `rawNames` (counter-scoped). */
export function relatedExclusions(config: ProjectConfig, site: string, rawNames: string[]): number {
  const s = normalizeName(site)
  const raws = new Set(rawNames.map(normalizeName))
  return config.exclusions.filter((e) => {
    if (e.appliesTo.kind === 'site') return normalizeName(e.appliesTo.name) === s
    if (e.appliesTo.kind === 'counter') return raws.has(normalizeName(e.appliesTo.name))
    return false
  }).length
}

/** Plain-language result of a combine, for the status message. */
export function combineMessage(from: string, into: string, fromRawNames: string[], converted: number): string {
  let msg = `Combined ${q(from)} into ${q(into)}. ${q(into)} keeps its name and settings.`
  if (converted > 0) {
    const ranges = converted === 1 ? '1 excluded date range' : `${converted} excluded date ranges`
    const counters = fromRawNames.length === 1 ? 'its counter' : 'its counters'
    msg +=
      ` ${ranges} for ${q(from)} now ${converted === 1 ? 'applies' : 'apply'} only to ${counters} ` +
      `(${nameList(fromRawNames)}), so ${converted === 1 ? 'it doesn’t' : 'they don’t'} remove data from the rest of ${q(into)}.`
  }
  return msg
}

/** Plain-language result of removing a site from the results. */
export function removeMessage(site: string): string {
  return `Removed ${q(site)} from the results. Its counter files are unchanged, and you can restore it under “Removed sites”.`
}

/** Plain-language result of restoring a removed site. */
export function restoreMessage(site: string): string {
  return `Restored ${q(site)}. Its data is back in the results, with the settings it had before.`
}

/**
 * Plain-language result of a separate. `remainingSite` is where the other counters of the old site ended up (it
 * differs from `fromSite` when the separated name was the site's own name, so the rest was renamed).
 */
export function separateMessage(rawName: string, fromSite: string, remainingSite: string | null, exclusions: number): string {
  let msg = `${q(rawName)} is now a separate site, with default settings.`
  if (remainingSite !== null && remainingSite !== fromSite) {
    msg += ` The other counters stay together as ${q(remainingSite)}, with the settings ${q(fromSite)} had.`
  }
  if (exclusions > 0) msg += ' Excluded date ranges were not changed: check them in Exclusions.'
  return msg
}

/* ================================================================== */
/* Applying config operations                                          */
/* ================================================================== */

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * Run an immutable config operation through actions.updateConfig. Operations such as renameSite and assignCounter
 * throw on name conflicts; the error is caught here (the config is left unchanged, so nothing is marked dirty) and
 * returned, so the caller can show it where the user is working. Returns null on success.
 */
export function applyConfigOp(actions: Pick<AppActions, 'updateConfig'>, op: (c: ProjectConfig) => ProjectConfig): string | null {
  let error = null as string | null
  actions.updateConfig((c) => {
    try {
      return op(c)
    } catch (e) {
      error = messageOf(e)
      return c
    }
  })
  return error
}

/** Combine site `from` into `into` (SPEC §7.3). Returns the error (if any) and how many exclusions were converted. */
export function applyCombine(
  actions: Pick<AppActions, 'updateConfig'>,
  from: string,
  into: string,
  rawNamesOfFrom: string[],
): { error: string | null; converted: number } {
  let converted = 0
  const error = applyConfigOp(actions, (c) => {
    const res = combineSites(c, from, into, rawNamesOfFrom)
    converted = res.convertedExclusions
    return res.config
  })
  return { error, converted }
}

/* ================================================================== */
/* Merge suggestions                                                   */
/* ================================================================== */

export interface EvidenceName {
  rawName: string
  serials: string[]
  first: Ms | null
  last: Ms | null
  binCount: number
  binHours: number[]
  /** Daily totals for this name alone (null when it shares its site with other names, so they can't be separated). */
  days: TimelineDay[] | null
}

export interface MergeView {
  suggestion: MergeSuggestion
  names: [EvidenceName, EvidenceName]
  /** Shared day domain [first day, last day] (00:00) for aligned sparklines; null without dates. */
  domain: [Ms, Ms] | null
  involvesNew: boolean
  /** Site to combine away and the target, under the current config (null when the pair is already one site). */
  fromSite: string | null
  intoSite: string
  /** Raw names currently in fromSite (passed to combineSites). */
  fromRawNames: string[]
}

/** The snapshot parts merge views read (only the timelines of the analysis). */
export type MergeInput = Pick<Snapshot, 'rawNames' | 'mergeSuggestions'> & { analysis: Pick<AnalysisResult, 'timelines'> }

function evidenceFor(snapshot: Pick<MergeInput, 'rawNames' | 'analysis'>, rawName: string): EvidenceName {
  const info = snapshot.rawNames.find((r) => r.rawName === rawName)
  if (!info) return { rawName, serials: [], first: null, last: null, binCount: 0, binHours: [], days: null }
  // Timelines are per site (snapshot config). They describe this raw name only when it is alone in that site.
  const alone = snapshot.rawNames.filter((r) => r.site === info.site).length === 1
  const tl = alone ? snapshot.analysis.timelines.find((t) => t.site === info.site) : undefined
  return {
    rawName,
    serials: info.serials,
    first: info.first,
    last: info.last,
    binCount: info.binCount,
    binHours: info.binHours,
    days: tl ? tl.days : null,
  }
}

/** Merge suggestions with their evidence. Ones involving new counter names come first (SPEC §7.2), then by id. */
export function deriveMergeViews(
  snapshot: MergeInput,
  config: ProjectConfig,
  newCounterNames: string[],
): MergeView[] {
  const isNew = new Set(newCounterNames.map(normalizeName))
  const groups = rawNamesBySite(snapshot.rawNames, config)
  const views: MergeView[] = []
  for (const s of snapshot.mergeSuggestions) {
    if (config.dismissedSuggestions.includes(s.id)) continue
    const siteA = siteOf(config, s.a)
    const siteB = siteOf(config, s.b)
    // Hidden while either name is in a removed site (the engine leaves those out too once it has recomputed).
    if (isSiteRemoved(config, siteA) || isSiteRemoved(config, siteB)) continue
    let intoSite = siteOf(config, s.into)
    let fromSite: string | null
    if (siteA === siteB) {
      fromSite = null // already one site (the snapshot is catching up)
      intoSite = siteA
    } else if (intoSite === siteA) fromSite = siteB
    else if (intoSite === siteB) fromSite = siteA
    else {
      // `into` no longer names either site (renamed since the snapshot): combine b's site into a's.
      intoSite = siteA
      fromSite = siteB
    }
    const a = evidenceFor(snapshot, s.a)
    const b = evidenceFor(snapshot, s.b)
    const firsts = [a.first, b.first].filter((x): x is Ms => x !== null)
    const lasts = [a.last, b.last].filter((x): x is Ms => x !== null)
    const domain: [Ms, Ms] | null =
      firsts.length && lasts.length ? [dayStart(Math.min(...firsts)), dayStart(Math.max(...lasts))] : null
    views.push({
      suggestion: s,
      names: [a, b],
      domain,
      involvesNew: isNew.has(normalizeName(s.a)) || isNew.has(normalizeName(s.b)),
      fromSite,
      intoSite,
      fromRawNames: fromSite !== null ? (groups.get(fromSite) ?? [fromSite]) : [],
    })
  }
  return views.sort((x, y) => Number(y.involvesNew) - Number(x.involvesNew) || (x.suggestion.id < y.suggestion.id ? -1 : 1))
}

/* ================================================================== */
/* Sparkline geometry                                                  */
/* ================================================================== */

/**
 * SVG path data for a daily sparkline on a shared domain. Consecutive covered days form one segment; a missing day
 * (no row, or no covered hours) breaks the line. Returns the line path and a closed area path.
 */
export function sparklinePaths(
  days: Pick<TimelineDay, 'date' | 'value' | 'hoursCovered'>[],
  domain: [Ms, Ms],
  yMax: number,
  width: number,
  height: number,
): { line: string; area: string } {
  const [d0, d1] = domain
  const span = Math.max(1, Math.round((d1 - d0) / 86_400_000))
  const x = (ms: Ms) => (((dayStart(ms) - d0) / 86_400_000) * width) / span
  const top = 1
  const bottom = height - 1
  const y = (v: number) => (yMax > 0 ? bottom - (Math.max(0, v) / yMax) * (bottom - top) : bottom)
  const fmt = (n: number) => (Math.round(n * 10) / 10).toString()
  let line = ''
  let area = ''
  let seg: { x: number; y: number }[] = []
  let prevDay: Ms | null = null
  const flush = () => {
    if (seg.length === 0) return
    if (seg.length === 1) {
      // A lone day: a short tick so it stays visible.
      const p = seg[0]
      line += `M${fmt(p.x - 0.75)} ${fmt(p.y)}H${fmt(p.x + 0.75)}`
      area += `M${fmt(p.x - 0.75)} ${fmt(bottom)}V${fmt(p.y)}H${fmt(p.x + 0.75)}V${fmt(bottom)}Z`
    } else {
      line += `M${seg.map((p) => `${fmt(p.x)} ${fmt(p.y)}`).join('L')}`
      area += `M${fmt(seg[0].x)} ${fmt(bottom)}L${seg.map((p) => `${fmt(p.x)} ${fmt(p.y)}`).join('L')}L${fmt(seg[seg.length - 1].x)} ${fmt(bottom)}Z`
    }
    seg = []
  }
  for (const d of days) {
    const day = dayStart(d.date)
    if (day < d0 || day > d1) continue
    if (d.hoursCovered <= 0) {
      flush()
      prevDay = null
      continue
    }
    if (prevDay !== null && day - prevDay > 86_400_000) flush()
    seg.push({ x: x(day), y: y(d.value) })
    prevDay = day
  }
  flush()
  return { line, area }
}

/** Largest daily value over the given day lists (0 when none). */
export function maxDaily(lists: (Pick<TimelineDay, 'value' | 'hoursCovered'>[] | null)[]): number {
  let m = 0
  for (const l of lists) if (l) for (const d of l) if (d.hoursCovered > 0 && d.value > m) m = d.value
  return m
}

/** Horizontal position (0..width) of a day within a shared domain. */
export function domainX(ms: Ms, domain: [Ms, Ms], width: number): number {
  const span = Math.max(1, domain[1] - domain[0])
  return Math.min(width, Math.max(0, ((dayStart(ms) - domain[0]) / span) * width))
}

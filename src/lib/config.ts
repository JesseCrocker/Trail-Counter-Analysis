/**
 * Project config defaults, validation and immutable edit operations (SPEC §4, §7.3, §7.4).
 * OWNER: config/pipeline implementer. All operations return NEW objects; never mutate inputs.
 *
 * Alias invariant (SPEC §4 "values are final site names (single-level)"): after validateConfig and after every
 * operation here, every alias key and value is normalised, no alias maps a name to itself, and no alias value is
 * itself an alias key. validateConfig repairs configs that break this (chains are collapsed, loops are broken);
 * the edit operations below keep it by construction. siteOf follows chains defensively, so a hand-built config
 * that breaks the invariant resolves exactly as validateConfig would repair it.
 */
import { compareNames, normalizeName } from './names'
import { daysInMonth, formatIsoMinute, isValidDate, makeMs, MONTH_LONG } from './time'
import {
  CONFIG_FORMAT,
  CONFIG_FORMAT_VERSION,
  DAY_MS,
  DEFAULT_SITE_SETTINGS,
  HOUR_MS,
  type DeviceOverlapPolicy,
  type Exclusion,
  type ExclusionTarget,
  type Ms,
  type ProjectConfig,
  type ProjectFileEntry,
  type RawNameInfo,
  type SeasonConfig,
  type SeasonPreset,
  type SiteSettings,
  type WeekStart,
} from './types'

/** Preset windows (weekStart is kept from the current config when switching presets). */
export const SEASON_PRESETS: Record<Exclude<SeasonPreset, 'custom'>, Pick<SeasonConfig, 'startMonth' | 'startDay' | 'endMonth' | 'endDay'>> = {
  calendar: { startMonth: 1, startDay: 1, endMonth: 12, endDay: 31 },
  winter: { startMonth: 11, startDay: 1, endMonth: 5, endDay: 31 },
  summer: { startMonth: 5, startDay: 1, endMonth: 10, endDay: 31 },
}

export const DEFAULT_PROJECT_NAME = 'Trail counts'

const SEASON_PRESET_NAMES: readonly SeasonPreset[] = ['calendar', 'winter', 'summer', 'custom']
const WEEK_STARTS: readonly WeekStart[] = ['season', 'iso']
const OVERLAP_POLICIES: readonly DeviceOverlapPolicy[] = ['one', 'sum']

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

/** Assign an own data property, safe for keys such as "__proto__". */
function setOwn<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true })
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function defaultSeason(): SeasonConfig {
  return { preset: 'calendar', ...SEASON_PRESETS.calendar, weekStart: 'season' }
}

function quote(s: string): string {
  return `"${s}"`
}

/** Shallow-copy every collection so a draft can be edited without touching the input. */
function draft(config: ProjectConfig): ProjectConfig {
  return {
    ...config,
    files: config.files.slice(),
    knownCounterNames: config.knownCounterNames.slice(),
    siteAliases: { ...config.siteAliases },
    sites: { ...config.sites },
    exclusions: config.exclusions.slice(),
    season: { ...config.season },
    dismissedSuggestions: config.dismissedSuggestions.slice(),
  }
}

/* ------------------------------------------------------------------ */
/* Defaults                                                            */
/* ------------------------------------------------------------------ */

export function defaultConfig(): ProjectConfig {
  return {
    format: CONFIG_FORMAT,
    formatVersion: CONFIG_FORMAT_VERSION,
    projectName: DEFAULT_PROJECT_NAME,
    files: [],
    knownCounterNames: [],
    siteAliases: {},
    sites: {},
    exclusions: [],
    season: defaultSeason(),
    dismissedSuggestions: [],
  }
}

function isDefaultSettings(s: SiteSettings): boolean {
  return (
    s.halve === DEFAULT_SITE_SETTINGS.halve &&
    s.includeInAll === DEFAULT_SITE_SETTINGS.includeInAll &&
    s.deviceOverlap === DEFAULT_SITE_SETTINGS.deviceOverlap &&
    !s.notes &&
    !s.removed
  )
}

/** True when nothing user-meaningful has been configured (aliases, non-default site settings, exclusions, season, name, dismissals). Files/knownCounterNames are ignored. */
export function isDefaultConfig(config: ProjectConfig): boolean {
  if (config.projectName !== DEFAULT_PROJECT_NAME) return false
  for (const [k, v] of Object.entries(config.siteAliases ?? {})) {
    if (normalizeName(k) !== normalizeName(String(v))) return false
  }
  for (const s of Object.values(config.sites ?? {})) {
    if (!isDefaultSettings({ ...DEFAULT_SITE_SETTINGS, ...s })) return false
  }
  if ((config.exclusions ?? []).length > 0) return false
  if ((config.dismissedSuggestions ?? []).length > 0) return false
  const d = defaultSeason()
  const s = config.season
  return (
    !!s &&
    s.preset === d.preset &&
    s.startMonth === d.startMonth &&
    s.startDay === d.startDay &&
    s.endMonth === d.endMonth &&
    s.endDay === d.endDay &&
    s.weekStart === d.weekStart
  )
}

/* ------------------------------------------------------------------ */
/* Aliases                                                             */
/* ------------------------------------------------------------------ */

interface AliasResolution {
  site: string
  /** Names forming a loop that was broken while resolving (null when none). */
  cycle: string[] | null
}

function resolveAliasInfo(aliases: Record<string, string>, name: string): AliasResolution {
  if (!hasOwn(aliases, name)) return { site: name, cycle: null }
  const first = aliases[name]
  if (typeof first !== 'string' || first === name) return { site: name, cycle: null }
  if (!hasOwn(aliases, first)) return { site: first, cycle: null } // the normal, single-level case
  const path: string[] = []
  const at = new Map<string, number>()
  let cur = name
  for (;;) {
    if (!hasOwn(aliases, cur)) return { site: cur, cycle: null }
    const next = aliases[cur]
    if (typeof next !== 'string' || next === cur) return { site: cur, cycle: null }
    at.set(cur, path.length)
    path.push(cur)
    const seen = at.get(next)
    if (seen !== undefined) {
      const cycle = path.slice(seen)
      // Deterministic loop breaker: every member goes to the alphabetically first member.
      const site = cycle.reduce((a, b) => (compareNames(a, b) <= 0 ? a : b))
      return { site, cycle }
    }
    cur = next
  }
}

/**
 * Final site for a name under an alias map, following chains and breaking loops deterministically (all members of
 * a loop resolve to its alphabetically first member). For a valid config this is a single lookup.
 */
export function resolveAlias(aliases: Record<string, string>, name: string): string {
  return resolveAliasInfo(aliases, name).site
}

/** Final site for a raw counter name (normalised lookup; identity when no alias). */
export function siteOf(config: ProjectConfig, rawName: string): string {
  return resolveAlias(config.siteAliases ?? {}, normalizeName(rawName))
}

/* ------------------------------------------------------------------ */
/* Site settings                                                       */
/* ------------------------------------------------------------------ */

function cleanSettings(s: Partial<SiteSettings> | undefined): SiteSettings {
  const out: SiteSettings = { ...DEFAULT_SITE_SETTINGS }
  if (!s) return out
  if (typeof s.halve === 'boolean') out.halve = s.halve
  if (typeof s.includeInAll === 'boolean') out.includeInAll = s.includeInAll
  if (s.deviceOverlap === 'one' || s.deviceOverlap === 'sum') out.deviceOverlap = s.deviceOverlap
  if (typeof s.notes === 'string' && s.notes !== '') out.notes = s.notes
  if (s.removed === true) out.removed = true
  return out
}

/** Settings for a site (defaults when missing). */
export function siteSettings(config: ProjectConfig, site: string): SiteSettings {
  const sites = config.sites ?? {}
  const key = normalizeName(site)
  return cleanSettings(hasOwn(sites, key) ? sites[key] : undefined)
}

export function setSiteSettings(config: ProjectConfig, site: string, patch: Partial<SiteSettings>): ProjectConfig {
  const key = normalizeName(site)
  const next = draft(config)
  const merged: Partial<SiteSettings> = { ...siteSettings(config, key) }
  for (const k of ['halve', 'includeInAll', 'deviceOverlap', 'notes', 'removed'] as const) {
    if (patch[k] !== undefined) (merged as Record<string, unknown>)[k] = patch[k]
  }
  setOwn(next.sites, key, cleanSettings(merged))
  return next
}

/** True when the user removed this site from the results (SPEC §5 step 4a). */
export function isSiteRemoved(config: ProjectConfig, site: string): boolean {
  return siteSettings(config, site).removed === true
}

/**
 * Remove a site from the results, or restore it (SPEC §7.3). Only the site's settings entry changes: the counter
 * files, aliases, exclusions and other settings are kept, so restoring brings back exactly what was there. The flag
 * belongs to the site name, so data for this site in counter files added later is left out too.
 */
export function setSiteRemoved(config: ProjectConfig, site: string, removed: boolean): ProjectConfig {
  return setSiteSettings(config, site, { removed })
}

/**
 * Drop a site's settings entry so the site has default settings. Used when a counter is given a brand-new site name
 * (SPEC §7.3), so a leftover entry for that name (e.g. a removed site that no longer has counters) doesn't apply.
 */
export function resetSiteSettings(config: ProjectConfig, site: string): ProjectConfig {
  const d = draft(config)
  delete d.sites[normalizeName(site)]
  return d
}

/**
 * Removed sites that have data in the loaded files (SPEC §5 step 4a): each with its counters and how many bins they
 * hold, sorted by name. Reads `rawNames` from processData (any config) and decides removal and site membership by
 * `config`, so the UI can call it with the current config before the engine has recomputed.
 */
export function removedSitesOf(
  rawNames: readonly Pick<RawNameInfo, 'rawName' | 'binCount'>[],
  config: ProjectConfig,
): { site: string; rawNames: string[]; binCount: number }[] {
  const out = new Map<string, { site: string; rawNames: string[]; binCount: number }>()
  for (const r of rawNames) {
    const st = siteOf(config, r.rawName)
    if (!isSiteRemoved(config, st)) continue
    let e = out.get(st)
    if (!e) out.set(st, (e = { site: st, rawNames: [], binCount: 0 }))
    e.rawNames.push(r.rawName)
    e.binCount += r.binCount
  }
  return [...out.values()]
    .filter((e) => e.binCount > 0)
    .map((e) => ({ ...e, rawNames: e.rawNames.sort(compareNames) }))
    .sort((a, b) => compareNames(a.site, b.site))
}

/* ------------------------------------------------------------------ */
/* Site / counter operations (SPEC §7.3)                               */
/* ------------------------------------------------------------------ */

/** Alias keys (raw names other than `site` itself) currently pointing at `site`. */
function membersByAlias(aliases: Record<string, string>, site: string): string[] {
  const out: string[] = []
  for (const [k, v] of Object.entries(aliases)) if (v === site && k !== site) out.push(k)
  return out
}

/**
 * Rename site `from` to `to` inside a draft: alias targets, the sites entry and site-scoped exclusions.
 * Does not add aliases for raw names equal to `from` (callers decide).
 */
function renameInDraft(d: ProjectConfig, from: string, to: string): void {
  for (const [k, v] of Object.entries(d.siteAliases)) {
    if (v !== from) continue
    if (k === to) delete d.siteAliases[k]
    else setOwn(d.siteAliases, k, to)
  }
  const hadEntry = hasOwn(d.sites, from)
  const entry = hadEntry ? d.sites[from] : undefined
  delete d.sites[to] // a stale entry for `to` must not leak onto the renamed site
  if (hadEntry && entry) {
    delete d.sites[from]
    setOwn(d.sites, to, entry)
  }
  d.exclusions = d.exclusions.map((ex) =>
    ex.appliesTo.kind === 'site' && normalizeName(ex.appliesTo.name) === from ? { ...ex, appliesTo: { kind: 'site', name: to } } : ex,
  )
  moveDismissedAnomalies(d, from, to)
}

/** Id of an exclusion suggestion (suggest.ts): "anomaly:<site>:<kind>:<YYYY-MM-DD[THH:mm]>". */
const ANOMALY_ID = /^anomaly:(.+):(high-day|zero-run|spike-hour):(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?)$/

/**
 * Point the dismissed exclusion suggestions of site `from` at site `to`. Their ids carry the site name, so without
 * this a rename or combine would bring every ignored suggestion back for review (SPEC §6.4: Ignore persists).
 */
function moveDismissedAnomalies(d: ProjectConfig, from: string, to: string): void {
  if (d.dismissedSuggestions.length === 0) return
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of d.dismissedSuggestions) {
    const m = ANOMALY_ID.exec(id)
    const next = m && m[1] === from ? `anomaly:${to}:${m[2]}:${m[3]}` : id
    if (seen.has(next)) continue
    seen.add(next)
    out.push(next)
  }
  d.dismissedSuggestions = out
}

/**
 * When raw name `raw` is also the name of a site holding other raw names and `raw` is about to leave that site,
 * the remaining site can no longer be called `raw` (that name now belongs to a counter assigned elsewhere). It is
 * renamed after its alphabetically first remaining raw name, keeping its settings and site-scoped exclusions.
 */
function detachSiteName(d: ProjectConfig, raw: string): void {
  if (hasOwn(d.siteAliases, raw)) return // `raw` is not a final site name
  const others = membersByAlias(d.siteAliases, raw)
  if (others.length === 0) return
  others.sort(compareNames)
  renameInDraft(d, raw, others[0])
}

function assertNotForeignRawName(aliases: Record<string, string>, name: string, allowedSite: string | null): void {
  if (!hasOwn(aliases, name)) return
  const target = aliases[name]
  if (target === name || target === allowedSite) return
  throw new Error(`"${name}" is the name in a counter file of a counter in site "${target}". Choose a different site name.`)
}

/** Reassign one raw counter name to a site (existing or new). Removes the alias when site === rawName. */
export function assignCounter(config: ProjectConfig, rawName: string, site: string): ProjectConfig {
  const raw = normalizeName(rawName)
  const target = normalizeName(site)
  if (!raw) throw new Error('Counter name cannot be empty.')
  if (!target) throw new Error('Site name cannot be empty.')
  const d = draft(config)
  if (siteOf(config, raw) === target) return d
  if (target !== raw) assertNotForeignRawName(d.siteAliases, target, null)
  detachSiteName(d, raw)
  if (target === raw) delete d.siteAliases[raw]
  else setOwn(d.siteAliases, raw, target)
  return d
}

export interface CombineResult {
  config: ProjectConfig
  /** True when halve/includeInAll/deviceOverlap differed (UI must have confirmed). */
  settingsDiffered: boolean
  /** Number of B's site-scoped exclusions converted to counter-scoped ones. */
  convertedExclusions: number
}

function uniqueIds(existing: Iterable<string>): (prefix: string) => string {
  const used = new Set(existing)
  return (prefix) => {
    let id = newId(prefix)
    while (used.has(id)) id = newId(prefix)
    used.add(id)
    return id
  }
}

/**
 * Combine site `from` into site `into` (SPEC §7.3): every raw name currently mapped to `from` (pass them in
 * `rawNamesOfFrom`, which includes `from` itself if it is a raw name) is aliased to `into`; `into`'s settings win;
 * `from`'s sites entry is removed; `from`'s site-scoped exclusions become counter-scoped exclusions, one per raw
 * name of `from` (same range/reason/source).
 *
 * Aliases of raw names not currently loaded that point at `from` are also redirected to `into` (they apply to
 * future files) and get counter-scoped copies of `from`'s exclusions too. The first converted copy keeps the
 * original exclusion id.
 */
export function combineSites(config: ProjectConfig, from: string, into: string, rawNamesOfFrom: string[]): CombineResult {
  const f = normalizeName(from)
  const i = siteOf(config, into)
  const d = draft(config)
  if (!f || !i || f === i) return { config: d, settingsDiffered: false, convertedExclusions: 0 }

  const a = siteSettings(config, f)
  const b = siteSettings(config, i)
  const settingsDiffered = a.halve !== b.halve || a.includeInAll !== b.includeInAll || a.deviceOverlap !== b.deviceOverlap

  const listed = [...new Set(rawNamesOfFrom.map(normalizeName).filter((s) => s !== ''))]
  const aliased = membersByAlias(config.siteAliases, f).filter((k) => !listed.includes(k))
  aliased.sort(compareNames)
  const members = [...listed, ...aliased]
  if (members.length === 0) members.push(f)

  for (const [k, v] of Object.entries(d.siteAliases)) if (v === f) setOwn(d.siteAliases, k, i)
  for (const r of listed) {
    if (r === i) delete d.siteAliases[r]
    else setOwn(d.siteAliases, r, i)
  }
  delete d.siteAliases[i]
  delete d.sites[f]

  const nextId = uniqueIds(config.exclusions.map((e) => e.id))
  let convertedExclusions = 0
  const exclusions: Exclusion[] = []
  for (const ex of d.exclusions) {
    if (ex.appliesTo.kind === 'site' && normalizeName(ex.appliesTo.name) === f) {
      convertedExclusions++
      members.forEach((m, idx) => {
        exclusions.push({ ...ex, id: idx === 0 ? ex.id : nextId('ex'), appliesTo: { kind: 'counter', name: m } })
      })
    } else {
      exclusions.push(ex)
    }
  }
  d.exclusions = exclusions
  moveDismissedAnomalies(d, f, i)
  return { config: d, settingsDiffered, convertedExclusions }
}

/**
 * Split one raw name out into its own site named after it (default settings). Exclusions untouched.
 *
 * Special case: when `rawName` is itself the name of a combined site, the other raw names stay together in a site
 * renamed after the alphabetically first of them, which keeps the combined site's settings and site-scoped
 * exclusions; `rawName` is left alone in a site with default settings.
 */
export function separateCounter(config: ProjectConfig, rawName: string): ProjectConfig {
  const raw = normalizeName(rawName)
  const d = draft(config)
  if (!raw) return d
  if (hasOwn(d.siteAliases, raw)) {
    delete d.siteAliases[raw]
    delete d.sites[raw]
    return d
  }
  if (membersByAlias(d.siteAliases, raw).length > 0) {
    detachSiteName(d, raw)
    delete d.sites[raw]
  }
  return d
}

/**
 * Rename a site: rewrite alias targets (and add an alias for raw names identical to `from`), move the sites entry,
 * rewrite site-scoped exclusions. Throws Error('A site named "<to>" already exists') when `to` is an existing site
 * name in `existingSites` (UI should offer Combine instead).
 *
 * Also throws when `to` is the name in a counter file of a counter assigned to a different site (the name would
 * be ambiguous), and when `to` is empty.
 */
export function renameSite(config: ProjectConfig, from: string, to: string, existingSites: string[], rawNamesOfFrom: string[]): ProjectConfig {
  const f = normalizeName(from)
  const t = normalizeName(to)
  if (!t) throw new Error('Site name cannot be empty.')
  const d = draft(config)
  if (f === t) return d
  if (existingSites.some((s) => normalizeName(s) === t)) throw new Error(`A site named "${t}" already exists`)
  assertNotForeignRawName(d.siteAliases, t, f)
  renameInDraft(d, f, t)
  if (rawNamesOfFrom.some((r) => normalizeName(r) === f) && !hasOwn(d.siteAliases, f)) setOwn(d.siteAliases, f, t)
  return d
}

/* ------------------------------------------------------------------ */
/* Exclusions (SPEC §4, §7.4)                                          */
/* ------------------------------------------------------------------ */

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

/** Random id like "ex_k3j9x2". */
export function newId(prefix: string): string {
  const buf = new Uint8Array(16)
  let out = ''
  while (out.length < 6) {
    crypto.getRandomValues(buf)
    for (const b of buf) {
      // 252 = 7 * 36: rejecting larger bytes keeps every character equally likely.
      if (b < 252 && out.length < 6) out += ID_ALPHABET[b % 36]
    }
  }
  return `${prefix}_${out}`
}

const WHOLE_HOUR_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):00$/
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** Parse a config "YYYY-MM-DDTHH:00" string (whole hour, real calendar date, year ≥ 1900) into naive ms. */
export function parseWholeHour(s: unknown): Ms | null {
  if (typeof s !== 'string') return null
  const m = WHOLE_HOUR_RE.exec(s)
  if (!m) return null
  const [y, mo, d, h] = [m[1], m[2], m[3], m[4]].map(Number)
  if (y < 1900 || !isValidDate(y, mo, d, h, 0)) return null
  return makeMs(y, mo, d, h)
}

function parseDateOnly(s: string): Ms {
  const m = DATE_RE.exec(typeof s === 'string' ? s.trim() : '')
  if (m) {
    const [y, mo, d] = [m[1], m[2], m[3]].map(Number)
    if (y >= 1900 && isValidDate(y, mo, d)) return makeMs(y, mo, d)
  }
  throw new Error(`"${s}" is not a valid date (expected YYYY-MM-DD).`)
}

function cleanTarget(t: ExclusionTarget): ExclusionTarget {
  return t.kind === 'all' ? { kind: 'all' } : { kind: t.kind, name: normalizeName(t.name) }
}

export function addExclusion(config: ProjectConfig, ex: Omit<Exclusion, 'id'>): ProjectConfig {
  const d = draft(config)
  const id = uniqueIds(config.exclusions.map((e) => e.id))('ex')
  d.exclusions.push({ ...ex, id, appliesTo: cleanTarget(ex.appliesTo) })
  return d
}

export function updateExclusion(config: ProjectConfig, id: string, patch: Partial<Omit<Exclusion, 'id'>>): ProjectConfig {
  const d = draft(config)
  d.exclusions = d.exclusions.map((ex) => {
    if (ex.id !== id) return ex
    const next: Exclusion = { ...ex }
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'id') continue
      if (v === undefined) {
        // Only optional fields can be cleared; required ones (appliesTo/start/end) are left as they were.
        if (k === 'reason' || k === 'source') delete next[k]
      } else (next as unknown as Record<string, unknown>)[k] = k === 'appliesTo' ? cleanTarget(v as ExclusionTarget) : v
    }
    return next
  })
  return d
}

export function removeExclusion(config: ProjectConfig, id: string): ProjectConfig {
  const d = draft(config)
  d.exclusions = d.exclusions.filter((ex) => ex.id !== id)
  return d
}

/**
 * Whole-day exclusion: [startDate T00:00, (endDateInclusive + 1 day) T00:00). Dates "YYYY-MM-DD".
 * The two dates may be given in either order. Throws on a malformed date. `source` is "manual".
 */
export function exclusionFromDays(target: ExclusionTarget, startDate: string, endDateInclusive: string, reason?: string): Omit<Exclusion, 'id'> {
  const a = parseDateOnly(startDate)
  const b = parseDateOnly(endDateInclusive)
  const start = Math.min(a, b)
  const end = Math.max(a, b) + DAY_MS
  const ex: Omit<Exclusion, 'id'> = { appliesTo: cleanTarget(target), start: formatIsoMinute(start), end: formatIsoMinute(end), source: 'manual' }
  if (reason !== undefined) ex.reason = reason
  return ex
}

/**
 * Hour-precision exclusion from naive ms (floored/ceiled to whole hours). The two instants may be given in either
 * order; an empty range becomes the single hour containing `start`. Throws on non-finite input. `source` is "manual".
 */
export function exclusionFromMs(target: ExclusionTarget, start: Ms, endExclusive: Ms, reason?: string): Omit<Exclusion, 'id'> {
  if (!Number.isFinite(start) || !Number.isFinite(endExclusive)) throw new Error('Exclusion times must be valid.')
  const s = Math.floor(Math.min(start, endExclusive) / HOUR_MS) * HOUR_MS
  let e = Math.ceil(Math.max(start, endExclusive) / HOUR_MS) * HOUR_MS
  if (e <= s) e = s + HOUR_MS
  const ex: Omit<Exclusion, 'id'> = { appliesTo: cleanTarget(target), start: formatIsoMinute(s), end: formatIsoMinute(e), source: 'manual' }
  if (reason !== undefined) ex.reason = reason
  return ex
}

/** Parsed half-open range in ms, or null if malformed (not whole-hour "YYYY-MM-DDTHH:00", or start ≥ end). */
export function exclusionRangeMs(ex: Pick<Exclusion, 'start' | 'end'>): { start: Ms; end: Ms } | null {
  const start = parseWholeHour(ex?.start)
  const end = parseWholeHour(ex?.end)
  if (start === null || end === null || start >= end) return null
  return { start, end }
}

/* ------------------------------------------------------------------ */
/* Season, suggestions                                                 */
/* ------------------------------------------------------------------ */

export function setSeason(config: ProjectConfig, season: SeasonConfig): ProjectConfig {
  const d = draft(config)
  d.season = { ...season }
  return d
}

export function dismissSuggestion(config: ProjectConfig, id: string): ProjectConfig {
  const d = draft(config)
  if (!d.dismissedSuggestions.includes(id)) d.dismissedSuggestions.push(id)
  return d
}

/**
 * Take ids out of dismissedSuggestions, so those suggestions are offered for review again (restoring an ignored
 * suggestion). Returns the same config when none of the ids is dismissed.
 */
export function undismissSuggestions(config: ProjectConfig, ids: Iterable<string>): ProjectConfig {
  const drop = new Set(ids)
  if (!config.dismissedSuggestions.some((id) => drop.has(id))) return config
  const d = draft(config)
  d.dismissedSuggestions = d.dismissedSuggestions.filter((id) => !drop.has(id))
  return d
}

/** Max day for a month in any year (Feb 29 allowed). */
function maxDay(month: number): number {
  return daysInMonth(2000, month)
}

function boundaryErrors(which: 'start' | 'end', month: unknown, day: unknown): string[] {
  if (typeof month !== 'number' || !Number.isInteger(month) || month < 1 || month > 12) {
    return [`The season ${which} month must be a whole number from 1 to 12.`]
  }
  const max = maxDay(month)
  if (typeof day !== 'number' || !Number.isInteger(day) || day < 1) {
    return [`The season ${which} day must be a whole number from 1 to ${max}.`]
  }
  if (day > max) {
    return [`${MONTH_LONG[month - 1]} has only ${max} days, so the season can't ${which} on ${MONTH_LONG[month - 1]} ${day}.`]
  }
  return []
}

/** Validate a season config; returns error messages (empty = valid). */
export function seasonErrors(season: SeasonConfig): string[] {
  if (!isPlainObject(season)) return ['The season settings are missing.']
  const errors: string[] = []
  if (!SEASON_PRESET_NAMES.includes(season.preset)) errors.push('The season type must be calendar, winter, summer or custom.')
  if (!WEEK_STARTS.includes(season.weekStart)) errors.push('Week numbering must be "season" (weeks from season start) or "iso" (ISO weeks).')
  errors.push(...boundaryErrors('start', season.startMonth, season.startDay))
  errors.push(...boundaryErrors('end', season.endMonth, season.endDay))
  return errors
}

/* ------------------------------------------------------------------ */
/* Validation (SPEC §4)                                                */
/* ------------------------------------------------------------------ */

export type ValidateResult = { ok: true; config: ProjectConfig; warnings: string[] } | { ok: false; errors: string[] }

const KNOWN_KEYS = new Set([
  'format',
  'formatVersion',
  'projectName',
  'savedAt',
  'appVersion',
  'files',
  'knownCounterNames',
  'siteAliases',
  'sites',
  'exclusions',
  'season',
  'dismissedSuggestions',
])

/** Deepest nesting kept for unknown (preserved) keys; deeper values are dropped with a warning. */
export const MAX_UNKNOWN_DEPTH = 64

/** Nesting depth of a JSON-like value, measured without recursion (safe for hostile input). Stops early past `limit`. */
function jsonDepth(v: unknown, limit: number): number {
  let max = 0
  const stack: [unknown, number][] = [[v, 1]]
  while (stack.length > 0) {
    const [x, d] = stack.pop()!
    if (x === null || typeof x !== 'object') continue
    if (d > max) max = d
    if (max > limit) return max
    for (const child of Object.values(x as Record<string, unknown>)) stack.push([child, d + 1])
  }
  return max
}

/**
 * Copy of an unknown top-level value for round-tripping, or `undefined` when it can't be kept safely
 * (nested deeper than MAX_UNKNOWN_DEPTH, or not cloneable).
 */
function cloneUnknown(v: unknown): unknown {
  if (jsonDepth(v, MAX_UNKNOWN_DEPTH) > MAX_UNKNOWN_DEPTH) return undefined
  try {
    return structuredClone(v)
  } catch {
    return undefined
  }
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function validateFiles(input: unknown, warnings: string[]): ProjectFileEntry[] {
  if (input === undefined) return []
  if (!Array.isArray(input)) {
    warnings.push('The list of data files was not in the expected format and was ignored.')
    return []
  }
  const out: ProjectFileEntry[] = []
  input.forEach((f, i) => {
    if (!isPlainObject(f) || typeof f.path !== 'string' || f.path.trim() === '') {
      warnings.push(`Data file entry ${i + 1} was ignored because it has no file path.`)
      return
    }
    out.push({
      path: f.path,
      originalName: typeof f.originalName === 'string' && f.originalName !== '' ? f.originalName : basename(f.path),
      sha256: typeof f.sha256 === 'string' ? f.sha256.trim().toLowerCase() : '',
      size: typeof f.size === 'number' && Number.isFinite(f.size) && f.size >= 0 ? f.size : 0,
      addedAt: typeof f.addedAt === 'string' ? f.addedAt : '',
    })
  })
  return out
}

function validateStringList(input: unknown, what: string, normalise: boolean, warnings: string[]): string[] {
  if (input === undefined) return []
  if (!Array.isArray(input)) {
    warnings.push(`The ${what} list was not in the expected format and was ignored.`)
    return []
  }
  const out: string[] = []
  const seen = new Set<string>()
  let skipped = 0
  for (const v of input) {
    if (typeof v !== 'string') {
      skipped++
      continue
    }
    const s = normalise ? normalizeName(v) : v
    if (s === '') {
      skipped++
      continue
    }
    if (seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  if (skipped > 0) warnings.push(`${skipped} unreadable ${skipped === 1 ? 'entry' : 'entries'} in the ${what} list ${skipped === 1 ? 'was' : 'were'} ignored.`)
  return out
}

function validateAliases(input: unknown, warnings: string[]): Record<string, string> {
  if (input === undefined) return {}
  if (!isPlainObject(input)) {
    warnings.push('The counter-to-site assignments were not in the expected format and were ignored; every counter is its own site.')
    return {}
  }
  const raw: Record<string, string> = {}
  for (const [k0, v0] of Object.entries(input)) {
    const k = normalizeName(k0)
    if (typeof v0 !== 'string' || k === '' || normalizeName(v0) === '') {
      warnings.push(`The site assignment for counter ${quote(k0)} was unreadable and was ignored; that counter is its own site.`)
      continue
    }
    const v = normalizeName(v0)
    if (k === v) continue
    if (hasOwn(raw, k)) {
      if (raw[k] !== v) warnings.push(`Counter ${quote(k)} was assigned to two sites (${quote(raw[k])} and ${quote(v)}); ${quote(raw[k])} was kept.`)
      continue
    }
    setOwn(raw, k, v)
  }
  const out: Record<string, string> = {}
  const resolved = resolveAllAliases(raw)
  // Each loop is reported once (its members share one resolution object).
  const cycles = new Set<AliasResolution>()
  let chained = 0
  for (const k of Object.keys(raw)) {
    const res = resolved.get(k)!
    const { site, cycle } = res
    if (cycle) {
      cycles.add(res)
    } else if (site !== raw[k]) {
      chained++
      if (chained <= MAX_ALIAS_WARNINGS) {
        warnings.push(`Counter ${quote(k)} was assigned to ${quote(raw[k])}, which is itself assigned to ${quote(site)}; it now goes directly to site ${quote(site)}.`)
      }
    }
    if (site !== k) setOwn(out, k, site)
  }
  if (chained > MAX_ALIAS_WARNINGS) {
    const more = chained - MAX_ALIAS_WARNINGS
    warnings.push(`${more} more ${more === 1 ? 'counter was' : 'counters were'} assigned to a site that was itself assigned elsewhere; each now goes directly to the final site.`)
  }
  let loops = 0
  for (const { cycle, site } of cycles) {
    loops++
    if (loops > MAX_ALIAS_WARNINGS) continue
    const members = [...cycle!].sort(compareNames)
    const shown = members.length > MAX_LOOP_NAMES ? `${members.slice(0, MAX_LOOP_NAMES).map(quote).join(', ')} and ${members.length - MAX_LOOP_NAMES} more` : members.map(quote).join(', ')
    warnings.push(`The site assignments for ${shown} pointed at each other in a loop; they were all put in site ${quote(site)}.`)
  }
  if (loops > MAX_ALIAS_WARNINGS) {
    const more = loops - MAX_ALIAS_WARNINGS
    warnings.push(`${more} more ${more === 1 ? 'loop' : 'loops'} of site assignments ${more === 1 ? 'was' : 'were'} broken the same way.`)
  }
  return out
}

/** Warnings of one kind listed individually before the rest are summarised in one line. */
const MAX_ALIAS_WARNINGS = 20
/** Names listed in one loop warning. */
const MAX_LOOP_NAMES = 10

/**
 * resolveAliasInfo for every key of `aliases` in linear time: each chain is walked once and every name on it gets
 * the result (a later walk stops at the first name already resolved), so a long chain or loop in a crafted project
 * file can't make loading quadratic. Names on a loop, and names leading into one, share one result object.
 */
function resolveAllAliases(aliases: Record<string, string>): Map<string, AliasResolution> {
  const memo = new Map<string, AliasResolution>()
  for (const start of Object.keys(aliases)) {
    if (memo.has(start)) continue
    const path: string[] = []
    const at = new Map<string, number>()
    let cur = start
    let res: AliasResolution
    for (;;) {
      const known = memo.get(cur)
      if (known) {
        res = known
        break
      }
      if (!hasOwn(aliases, cur)) {
        res = { site: cur, cycle: null }
        break
      }
      const next = aliases[cur]
      if (typeof next !== 'string' || next === cur) {
        res = { site: cur, cycle: null }
        break
      }
      at.set(cur, path.length)
      path.push(cur)
      const seen = at.get(next)
      if (seen !== undefined) {
        const cycle = path.slice(seen)
        res = { site: cycle.reduce((a, b) => (compareNames(a, b) <= 0 ? a : b)), cycle }
        break
      }
      cur = next
    }
    for (const p of path) memo.set(p, res)
  }
  return memo
}

function validateSites(input: unknown, warnings: string[]): Record<string, SiteSettings> {
  if (input === undefined) return {}
  if (!isPlainObject(input)) {
    warnings.push('The site settings were not in the expected format and were ignored; default settings are used.')
    return {}
  }
  const out: Record<string, SiteSettings> = {}
  for (const [k0, v] of Object.entries(input)) {
    const k = normalizeName(k0)
    if (k === '' || !isPlainObject(v)) {
      warnings.push(`The settings for site ${quote(k0)} were unreadable; default settings are used.`)
      continue
    }
    if (hasOwn(out, k)) {
      warnings.push(`Site ${quote(k)} had settings listed twice; the first were kept.`)
      continue
    }
    const s: SiteSettings = { ...DEFAULT_SITE_SETTINGS }
    if (hasOwn(v, 'halve')) {
      if (typeof v.halve === 'boolean') s.halve = v.halve
      else warnings.push(`"Divide counts by 2" for site ${quote(k)} was unreadable; it is off.`)
    }
    if (hasOwn(v, 'includeInAll')) {
      if (typeof v.includeInAll === 'boolean') s.includeInAll = v.includeInAll
      else warnings.push(`"Include in All-sites totals" for site ${quote(k)} was unreadable; it is on.`)
    }
    if (hasOwn(v, 'deviceOverlap')) {
      if (OVERLAP_POLICIES.includes(v.deviceOverlap as DeviceOverlapPolicy)) s.deviceOverlap = v.deviceOverlap as DeviceOverlapPolicy
      else warnings.push(`The overlap setting for site ${quote(k)} was unreadable; the counter with the most data is used.`)
    }
    if (typeof v.notes === 'string' && v.notes !== '') s.notes = v.notes
    if (hasOwn(v, 'removed')) {
      if (v.removed === true) s.removed = true
      else if (v.removed !== false) warnings.push(`Whether site ${quote(k)} is removed from the results was unreadable; it is included.`)
    }
    setOwn(out, k, s)
  }
  return out
}

function validateExclusions(input: unknown, warnings: string[]): Exclusion[] {
  if (input === undefined) return []
  if (!Array.isArray(input)) {
    warnings.push('The excluded date ranges were not in the expected format and were ignored.')
    return []
  }
  const out: Exclusion[] = []
  const usedIds = new Set<string>()
  input.forEach((e, i) => {
    const label = `Excluded range ${i + 1}${isPlainObject(e) && typeof e.reason === 'string' && e.reason ? ` (${quote(e.reason)})` : ''}`
    if (!isPlainObject(e)) {
      warnings.push(`${label} was ignored because it is not in the expected format.`)
      return
    }
    const t = e.appliesTo
    let appliesTo: ExclusionTarget
    if (isPlainObject(t) && t.kind === 'all') appliesTo = { kind: 'all' }
    else if (isPlainObject(t) && (t.kind === 'site' || t.kind === 'counter') && typeof t.name === 'string' && normalizeName(t.name) !== '') {
      appliesTo = { kind: t.kind, name: normalizeName(t.name) }
    } else {
      warnings.push(`${label} was ignored because it doesn't say which site or counter it applies to.`)
      return
    }
    const start = parseWholeHour(e.start)
    const end = parseWholeHour(e.end)
    if (start === null || end === null) {
      const bad = start === null ? e.start : e.end
      warnings.push(`${label} was ignored because ${quote(String(bad))} is not a whole-hour date and time like 2025-02-01T00:00.`)
      return
    }
    if (start >= end) {
      warnings.push(`${label} was ignored because it ends before or when it starts.`)
      return
    }
    let id = typeof e.id === 'string' && e.id.trim() !== '' ? e.id : ''
    while (id === '' || usedIds.has(id)) id = newId('ex')
    usedIds.add(id)
    const ex: Exclusion = { id, appliesTo, start: e.start as string, end: e.end as string }
    if (typeof e.reason === 'string') ex.reason = e.reason
    if (e.source === 'manual' || e.source === 'suggestion') ex.source = e.source
    out.push(ex)
  })
  return out
}

function validateSeason(input: unknown, warnings: string[]): SeasonConfig {
  if (input === undefined) return defaultSeason()
  if (!isPlainObject(input)) {
    warnings.push('The season settings were unreadable; the calendar year is used.')
    return defaultSeason()
  }
  let weekStart: WeekStart = 'season'
  if (hasOwn(input, 'weekStart')) {
    if (WEEK_STARTS.includes(input.weekStart as WeekStart)) weekStart = input.weekStart as WeekStart
    else warnings.push('The week numbering setting was unreadable; weeks are counted from the season start.')
  }
  const fields = ['startMonth', 'startDay', 'endMonth', 'endDay'] as const
  const anyNumbers = fields.some((f) => hasOwn(input, f))
  let preset: SeasonPreset
  if (SEASON_PRESET_NAMES.includes(input.preset as SeasonPreset)) preset = input.preset as SeasonPreset
  else {
    if (hasOwn(input, 'preset')) warnings.push('The season type was unreadable; it is treated as a custom season.')
    preset = anyNumbers ? 'custom' : 'calendar'
  }
  const base = preset === 'custom' ? SEASON_PRESETS.calendar : SEASON_PRESETS[preset]
  const season: SeasonConfig = { preset, ...base, weekStart }
  for (const f of fields) if (hasOwn(input, f)) (season as unknown as Record<string, unknown>)[f] = input[f]
  const errors = seasonErrors(season)
  if (errors.length > 0) {
    warnings.push(`The season dates were invalid (${errors.join(' ')}), so the calendar year is used instead.`)
    return { ...defaultSeason(), weekStart }
  }
  if (preset !== 'custom') {
    const p = SEASON_PRESETS[preset]
    if (fields.some((f) => p[f] !== season[f])) {
      warnings.push(`The season dates didn't match the ${preset} season, so they are kept as a custom season.`)
      season.preset = 'custom'
    }
  }
  return season
}

/**
 * Validate + normalise an unknown JSON value into a ProjectConfig (fills defaults, normalises alias keys with
 * normalizeName, collapses alias chains to final targets, validates season days incl. Feb 29, validates exclusion
 * strings as whole-hour "YYYY-MM-DDTHH:00" with start < end, preserves unknown top-level keys).
 * Rejects wrong `format`, unknown future `formatVersion`, or non-object input.
 *
 * A JSON string is parsed first. Everything below the top level is repaired rather than rejected: unreadable
 * entries (e.g. an invalid exclusion) are dropped or reset to defaults, each with a plain-language warning.
 * A missing `formatVersion` is read as version 1 with a warning. Site names (alias values, `sites` keys,
 * exclusion targets) are normalised with normalizeName as well.
 */
export function validateConfig(input: unknown): ValidateResult {
  let value = input
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return { ok: false, errors: ['The project settings file (config.json) is not valid JSON, so it could not be read.'] }
    }
  }
  if (!isPlainObject(value)) {
    return { ok: false, errors: ['The project settings file (config.json) does not contain project settings.'] }
  }
  if (value.format !== CONFIG_FORMAT) {
    return {
      ok: false,
      errors: ['This config.json is not a TrailCount project file (its "format" is missing or different).'],
    }
  }
  const warnings: string[] = []
  const v = value.formatVersion
  if (v === undefined) {
    warnings.push('The project file has no format version; it was read as version 1.')
  } else if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
    return { ok: false, errors: ['The project file has an invalid format version, so it could not be read.'] }
  } else if (v > CONFIG_FORMAT_VERSION) {
    return {
      ok: false,
      errors: [`This project was saved by a newer version of the app (format version ${v}). Open it with the latest version.`],
    }
  }

  let projectName = DEFAULT_PROJECT_NAME
  if (hasOwn(value, 'projectName')) {
    if (typeof value.projectName === 'string' && value.projectName.trim() !== '') projectName = value.projectName.trim()
    else warnings.push(`The project name was empty or unreadable; it is now ${quote(DEFAULT_PROJECT_NAME)}.`)
  }

  const config: ProjectConfig = {
    format: CONFIG_FORMAT,
    formatVersion: CONFIG_FORMAT_VERSION,
    projectName,
    files: [],
    knownCounterNames: [],
    siteAliases: {},
    sites: {},
    exclusions: [],
    season: defaultSeason(),
    dismissedSuggestions: [],
  }
  if (typeof value.savedAt === 'string') config.savedAt = value.savedAt
  if (typeof value.appVersion === 'string') config.appVersion = value.appVersion
  config.files = validateFiles(value.files, warnings)
  config.knownCounterNames = validateStringList(value.knownCounterNames, 'known counter names', true, warnings)
  config.siteAliases = validateAliases(value.siteAliases, warnings)
  config.sites = validateSites(value.sites, warnings)
  config.exclusions = validateExclusions(value.exclusions, warnings)
  config.season = validateSeason(value.season, warnings)
  config.dismissedSuggestions = validateStringList(value.dismissedSuggestions, 'dismissed suggestions', false, warnings)

  // Re-insert in a stable order (known keys first), then unknown keys verbatim.
  const ordered = {} as ProjectConfig
  for (const k of KNOWN_KEYS) if (hasOwn(config, k)) setOwn(ordered as Record<string, unknown>, k, config[k])
  for (const [k, val] of Object.entries(value)) {
    if (KNOWN_KEYS.has(k)) continue
    const copy = cloneUnknown(val)
    if (copy === undefined && val !== undefined) {
      warnings.push(`The setting "${k.slice(0, 40)}" in this project file is not used by this app and could not be kept (it is too deeply nested or not plain data), so it was left out.`)
      continue
    }
    setOwn(ordered as Record<string, unknown>, k, copy)
  }
  return { ok: true, config: ordered, warnings }
}

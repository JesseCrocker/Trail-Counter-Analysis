/**
 * Suggestions (SPEC §6.4, §7.5). OWNER: suggestions/project/export implementer. Nothing is applied automatically.
 * Suggestions whose id is in config.dismissedSuggestions are omitted (exclusion suggestions the user ignored are
 * still available through findExclusionSuggestions / splitExclusionSuggestions, so they can be listed and restored).
 * Exclusion suggestions already fully covered by an existing exclusion are omitted.
 *
 * All functions are pure and synchronous. Timestamps are naive wall-clock ms (SPEC §3); only UTC accessors are used.
 */
import { isSiteRemoved } from './config'
import { compareNames, isFactoryDerivedName, looseKey, normalizeName } from './names'
import { dayStart, formatDateHuman, formatIsoMinute, hourOfDay, parseIsoLocal, parts } from './time'
import {
  DAY_MS,
  HOUR_MS,
  type Bin,
  type ExclusionSuggestion,
  type MergeSuggestion,
  type Ms,
  type ProcessedData,
  type ProjectConfig,
  type RawNameInfo,
  type SeasonSuggestion,
  type SiteSeries,
  type SuggestionDayProfile,
} from './types'

/* ================================================================== */
/* Small numeric / formatting helpers                                  */
/* ================================================================== */

/** Median of an ascending-sorted, non-empty array. */
function medianSorted(sorted: ArrayLike<number>): number {
  const n = sorted.length
  const mid = n >> 1
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function sortAsc(xs: number[]): number[] {
  return xs.slice().sort((a, b) => a - b)
}

/** First index in an ascending array whose value is ≥ v. */
function lowerBoundValue(sorted: number[], v: number): number {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid] < v) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Median absolute deviation of an ascending-sorted, non-empty array around its median `m`, in linear time: the
 * deviations below m (walking left from the split) and above m (walking right) are each ascending, so they are
 * merged until the middle position is reached.
 */
function madSorted(sorted: number[], m: number): number {
  const n = sorted.length
  let left = lowerBoundValue(sorted, m) - 1 // values < m, walk downwards
  let right = left + 1 // values ≥ m, walk upwards
  const want = n >> 1 // index of the upper middle deviation
  let prev = 0
  let cur = 0
  for (let k = 0; k <= want; k++) {
    const dl = left >= 0 ? m - sorted[left] : Infinity
    const dr = right < n ? sorted[right] - m : Infinity
    prev = cur
    if (dl <= dr) {
      cur = dl
      left--
    } else {
      cur = dr
      right++
    }
  }
  return n % 2 === 1 ? cur : (prev + cur) / 2
}

/** Median and median absolute deviation of a non-empty array. */
export function medianAndMad(xs: number[]): { median: number; mad: number } {
  const sorted = sortAsc(xs)
  const m = medianSorted(sorted)
  return { median: m, mad: madSorted(sorted, m) }
}

/**
 * Percentile of an ascending-sorted, non-empty array using linear interpolation between closest ranks
 * (position (n − 1)·p, the same definition as spreadsheet PERCENTILE.INC).
 */
export function percentileSorted(sorted: ArrayLike<number>, p: number): number {
  const pos = (sorted.length - 1) * p
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/** "1,234" for whole numbers, "12.5" for fractional (halved) values. */
function fmtNum(v: number): string {
  return v.toLocaleString('en-US', { maximumFractionDigits: 1 })
}

function p2(n: number): string {
  return String(n).padStart(2, '0')
}

/* ================================================================== */
/* Merge suggestions                                                    */
/* ================================================================== */

/**
 * Whole words that distinguish two different counters rather than being typos: directional, positional and ordinal
 * words, and small number words. Numbers, ordinals like "2nd", roman numerals and single letters ("Loop A" /
 * "Loop B", "N" / "S") are recognised separately.
 */
const DISTINGUISHING_WORDS = new Set([
  'north',
  'south',
  'east',
  'west',
  'northeast',
  'northwest',
  'southeast',
  'southwest',
  'upper',
  'lower',
  'inner',
  'outer',
  'left',
  'right',
  'old',
  'new',
  'top',
  'bottom',
  'front',
  'back',
  'main',
  'middle',
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
])

/** Roman numerals 1–39 (i, ii, iv, ix, xiv, …). Kept small so ordinary words such as "mix" or "dim" don't match. */
const ROMAN = /^(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})$/

/** Lower-case word/number tokens. "Loop2" → ["loop", "2"]; "2nd Loop" → ["2nd", "loop"]. */
function nameTokens(name: string): string[] {
  return name.toLowerCase().match(/\d+(?:st|nd|rd|th)(?!\p{L})|\d+|\p{L}+/gu) ?? []
}

function isDistinguishingToken(tok: string): boolean {
  return /^\d/.test(tok) || tok.length === 1 || ROMAN.test(tok) || DISTINGUISHING_WORDS.has(tok)
}

/**
 * True when two names differ only in numbers or in whole distinguishing words (SPEC §6.4 rule 2 exception), e.g.
 * "Trail 1" / "Trail 2", "East Loop" / "West Loop", "Lake Path" / "Lake Path II".
 */
export function differOnlyInLabels(a: string, b: string): boolean {
  const ta = nameTokens(a)
  const tb = nameTokens(b)
  if (ta.join(' ') === tb.join(' ')) return false
  const fa = ta.filter((t) => !isDistinguishingToken(t))
  const fb = tb.filter((t) => !isDistinguishingToken(t))
  return fa.join(' ') === fb.join(' ')
}

/** Levenshtein edit distance over code points, giving up early (returning max + 1) once it exceeds `max`. */
export function levenshtein(a: string, b: string, max = Infinity): number {
  const s = Array.from(a)
  const t = Array.from(b)
  if (Math.abs(s.length - t.length) > max) return max + 1
  let prev = Array.from({ length: t.length + 1 }, (_, j) => j)
  for (let i = 1; i <= s.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      cur.push(v)
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    prev = cur
  }
  return prev[t.length]
}

/** Comparison form for spelling distance: whitespace-normalised and lower case. */
function spellingForm(name: string): string {
  return normalizeName(name).toLowerCase()
}

function sameSerialSet(a: RawNameInfo, b: RawNameInfo): boolean {
  const sa = new Set(a.serials)
  const sb = new Set(b.serials)
  if (sa.size !== sb.size) return false
  for (const s of sa) if (!sb.has(s)) return false
  return true
}

function overlapInTime(a: RawNameInfo, b: RawNameInfo): boolean {
  if (a.first === null || a.last === null || b.first === null || b.last === null) return false
  return a.first <= b.last && b.first <= a.last
}

function aliasSite(config: ProjectConfig, rawName: string): string {
  const key = normalizeName(rawName)
  const aliases = config.siteAliases ?? {}
  return Object.prototype.hasOwnProperty.call(aliases, key) ? aliases[key] : key
}

/** Id of a merge suggestion: "merge:<a>|<b>" with a < b (code-unit order). */
export function mergeSuggestionId(x: string, y: string): string {
  const [a, b] = x < y ? [x, y] : [y, x]
  return `merge:${a}|${b}`
}

/**
 * Merge suggestions over data.rawNames (SPEC §6.4):
 * 1. names equal after case/whitespace/punctuation normalisation (looseKey) → 'normalised-equal';
 * 2. Levenshtein distance ≤ 2 (on lower-cased, whitespace-normalised names, both ≥ 5 characters), except names that
 *    differ only in numbers / roman numerals / single letters / whole directional or ordinal words, and suppressed
 *    when the two names' [first, last] ranges overlap while their serial sets differ → 'similar-spelling';
 * 3. a serial shared by both names → 'same-serial' (with the "same location" caution).
 * When several rules match, the reason is the first of 1, 2, 3 and a shared serial is mentioned in the message.
 * Rules 1–2 never apply to a pair involving a factory-derived name ("FRESH FROM FACTORY" or "FRESH FROM FACTORY
 * (<serial>)", SPEC §2.7): it says nothing about the counter's location, so only rule 3 can link it to another name.
 * Pairs already mapped to the same site, raw names with no surviving bins, and dismissed ids are skipped.
 * `into` is the site (of the two) holding more bins; ties go to the larger raw total, then the alphabetically first.
 * Exception: when exactly one of the two sites has a factory-default name, `into` is the other (real) name.
 * Sorted by id.
 */
export function suggestMerges(data: ProcessedData, config: ProjectConfig): MergeSuggestion[] {
  const dismissed = new Set(config.dismissedSuggestions ?? [])
  const byName = new Map<string, RawNameInfo>()
  // A removed site's counters are left out: the user chose to drop that data, not to tidy its name (SPEC §6.4).
  for (const info of data.rawNames) {
    if (info.binCount > 0 && !byName.has(info.rawName) && !isSiteRemoved(config, info.site)) byName.set(info.rawName, info)
  }
  const infos = [...byName.values()].sort((x, y) => (x.rawName < y.rawName ? -1 : x.rawName > y.rawName ? 1 : 0))

  const siteBins = new Map<string, number>()
  const siteTotal = new Map<string, number>()
  for (const info of infos) {
    siteBins.set(info.site, (siteBins.get(info.site) ?? 0) + info.binCount)
    siteTotal.set(info.site, (siteTotal.get(info.site) ?? 0) + info.rawTotal)
  }

  // Factory-derived names take part in rule 3 only (SPEC §6.4).
  const factory = new Set(infos.filter((x) => isFactoryDerivedName(x.rawName)).map((x) => x.rawName))

  const out: MergeSuggestion[] = []
  for (let i = 0; i < infos.length; i++) {
    for (let j = i + 1; j < infos.length; j++) {
      const A = infos[i]
      const B = infos[j]
      const a = A.rawName
      const b = B.rawName
      if (A.site === B.site || aliasSite(config, a) === aliasSite(config, b)) continue
      const id = mergeSuggestionId(a, b)
      if (dismissed.has(id)) continue

      const sharedSerials = A.serials.filter((s) => B.serials.includes(s))
      const nameRules = !factory.has(a) && !factory.has(b)
      let reason: MergeSuggestion['reason'] | null = null
      if (nameRules && looseKey(a) !== '' && looseKey(a) === looseKey(b)) {
        reason = 'normalised-equal'
      } else {
        const fa = spellingForm(a)
        const fb = spellingForm(b)
        const similar =
          nameRules &&
          Array.from(fa).length >= 5 &&
          Array.from(fb).length >= 5 &&
          levenshtein(fa, fb, 2) <= 2 &&
          !differOnlyInLabels(a, b) &&
          !(overlapInTime(A, B) && !sameSerialSet(A, B))
        if (similar) reason = 'similar-spelling'
        else if (sharedSerials.length > 0) reason = 'same-serial'
      }
      if (!reason) continue

      const serialNote =
        sharedSerials.length > 0
          ? ` Both names were recorded by the same counter (serial ${sharedSerials.join(', ')}).`
          : ''
      let message: string
      if (reason === 'normalised-equal') {
        message =
          `"${a}" and "${b}" look like the same name written differently (only capital letters, spaces or ` +
          `punctuation differ). Combine them if they are the same counter location.${serialNote}`
      } else if (reason === 'similar-spelling') {
        message =
          `"${a}" and "${b}" are spelled almost the same, so one may be a typo. Combine them if they are the same ` +
          `counter location.${serialNote}`
      } else {
        message =
          `Same device used under two names: combine only if it stayed at the same location. Counter ` +
          `${sharedSerials.join(', ')} recorded data as "${a}" and as "${b}".`
      }

      out.push({ id, a: a < b ? a : b, b: a < b ? b : a, reason, message, into: pickInto(A, B, siteBins, siteTotal) })
    }
  }
  return out.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
}

function pickInto(A: RawNameInfo, B: RawNameInfo, siteBins: Map<string, number>, siteTotal: Map<string, number>): string {
  // A counter's factory-default name is a placeholder, never the trail: prefer the real name as the target
  // (e.g. combine "FRESH FROM FACTORY (AB12CD)" into "North Trail", whichever holds more data).
  const fa = isFactoryDerivedName(A.site)
  const fb = isFactoryDerivedName(B.site)
  if (fa !== fb) return fa ? B.site : A.site
  const ba = siteBins.get(A.site) ?? 0
  const bb = siteBins.get(B.site) ?? 0
  if (ba !== bb) return ba > bb ? A.site : B.site
  const ta = siteTotal.get(A.site) ?? 0
  const tb = siteTotal.get(B.site) ?? 0
  if (ta !== tb) return ta > tb ? A.site : B.site
  return compareNames(A.site, B.site) <= 0 ? A.site : B.site
}

/* ================================================================== */
/* Exclusion suggestions                                                */
/* ================================================================== */

/** Days of context on each side for the high-day baseline. */
export const HIGH_DAY_WINDOW_DAYS = 45
/** Minimum number of other complete days in the baseline. */
export const HIGH_DAY_MIN_BASELINE = 14
/** Days of context on each side of a zero run. */
export const ZERO_RUN_WINDOW_DAYS = 30
export const ZERO_RUN_MIN_DAYS = 3
/** Minimum median daily total around a zero run for it to look suspicious. */
export const ZERO_RUN_MIN_MEDIAN = 5
export const SPIKE_FACTOR = 10
export const SPIKE_FLOOR = 20

interface DayAgg {
  day: Ms
  total: number
  /** Covered hours (sum of bin widths). */
  hours: number
  /** Earliest bin start on this day. */
  first: Ms
  /** Latest bin end of bins starting on this day. */
  end: Ms
}

function aggregateDays(bins: Bin[]): DayAgg[] {
  const map = new Map<Ms, DayAgg>()
  for (const b of bins) {
    const day = dayStart(b.start)
    const end = b.start + b.hours * HOUR_MS
    const a = map.get(day)
    if (!a) {
      map.set(day, { day, total: b.value, hours: b.hours, first: b.start, end })
    } else {
      a.total += b.value
      a.hours += b.hours
      if (b.start < a.first) a.first = b.start
      if (end > a.end) a.end = end
    }
  }
  return [...map.values()].sort((x, y) => x.day - y.day)
}

const isComplete = (d: DayAgg): boolean => d.hours >= 24

/** First index in `days` (sorted by day) whose day is ≥ `t`. */
function lowerBound(days: DayAgg[], t: Ms): number {
  let lo = 0
  let hi = days.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (days[mid].day < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

function hourFloor(ms: Ms): Ms {
  return Math.floor(ms / HOUR_MS) * HOUR_MS
}

function hourCeil(ms: Ms): Ms {
  return Math.ceil(ms / HOUR_MS) * HOUR_MS
}

/** Exclusion ranges (ms) that apply to every bin of the site. */
function siteWideExclusionRanges(site: SiteSeries, config: ProjectConfig): { start: Ms; end: Ms }[] {
  const ranges: { start: Ms; end: Ms }[] = []
  for (const ex of config.exclusions ?? []) {
    const t = ex?.appliesTo
    if (!t) continue
    const applies =
      t.kind === 'all' ||
      (t.kind === 'site' && t.name === site.site) ||
      // A counter-scoped exclusion removes only that raw name's bins, so it covers the whole site only when the site
      // has that single raw name.
      (t.kind === 'counter' && site.rawNames.length === 1 && normalizeName(t.name) === site.rawNames[0])
    if (!applies) continue
    const s = parseIsoLocal(ex.start)
    const e = parseIsoLocal(ex.end)
    if (s === null || e === null || e <= s) continue
    ranges.push({ start: s, end: e })
  }
  return ranges.sort((x, y) => x.start - y.start)
}

/** True when the union of `ranges` (sorted by start) covers all of [start, end). */
function isCovered(ranges: { start: Ms; end: Ms }[], start: Ms, end: Ms): boolean {
  let cur = start
  for (const r of ranges) {
    if (r.start > cur) break
    if (r.end > cur) cur = r.end
    if (cur >= end) return true
  }
  return cur >= end
}

function suggestionId(site: string, kind: ExclusionSuggestion['kind'], start: string): string {
  return `anomaly:${site}:${kind}:${start}`
}

/** Anomalies for one site, before dismissal / coverage filtering. */
export function siteAnomalies(site: SiteSeries): ExclusionSuggestion[] {
  const out: ExclusionSuggestion[] = []
  const bins = site.bins

  /* ---- Spike hours: hourly value > max(10 × P99 of the site's hourly values, 20) ---- */
  const hourly = bins.filter((b) => b.hours === 1)
  const spikeByDay = new Map<Ms, number>()
  if (hourly.length > 0) {
    const p99 = percentileSorted(Float64Array.from(hourly, (b) => b.value).sort(), 0.99)
    const threshold = Math.max(SPIKE_FACTOR * p99, SPIKE_FLOOR)
    const usual = p99 > 0 ? `99% of its hours have ${fmtNum(p99)} users or fewer` : 'almost every hour has no users at all'
    for (const b of hourly) {
      if (!(b.value > threshold)) continue
      const day = dayStart(b.start)
      spikeByDay.set(day, (spikeByDay.get(day) ?? 0) + b.value)
      const start = formatIsoMinute(b.start)
      const h = hourOfDay(b.start)
      out.push({
        id: suggestionId(site.site, 'spike-hour', start),
        site: site.site,
        kind: 'spike-hour',
        start,
        end: formatIsoMinute(b.start + HOUR_MS),
        value: b.value,
        reason:
          `Unusual spike: ${fmtNum(b.value)} users in one hour (${formatDateHuman(b.start)}, ${p2(h)}:00–${p2(h + 1)}:00). ` +
          `That is far above this site's usual busy hours (${usual}). ` +
          `This is often a counter fault. If it isn't real use, exclude it: the hour is then treated as missing, not zero.`,
      })
    }
  }

  const days = aggregateDays(bins)
  const complete = days.filter(isComplete)

  /* ---- Unusual high days ---- */
  // `win` holds the totals of complete[lo..hi), sorted: every complete day within ±45 days of the current one.
  const win: number[] = []
  let lo = 0
  let hi = 0
  for (let k = 0; k < complete.length; k++) {
    const d = complete[k]
    while (hi < complete.length && complete[hi].day <= d.day + HIGH_DAY_WINDOW_DAYS * DAY_MS) {
      const v = complete[hi++].total
      win.splice(lowerBoundValue(win, v), 0, v)
    }
    while (complete[lo].day < d.day - HIGH_DAY_WINDOW_DAYS * DAY_MS) {
      win.splice(lowerBoundValue(win, complete[lo++].total), 1)
    }
    if (win.length - 1 < HIGH_DAY_MIN_BASELINE) continue
    const others = win.slice()
    others.splice(lowerBoundValue(others, d.total), 1) // the day itself is not part of its baseline
    const median = medianSorted(others)
    const mad = madSorted(others, median)
    const threshold = Math.max(5 * median, median + 10 * mad, median + 20)
    if (!(d.total > threshold)) continue
    // Don't report the same event twice: if this day's spike hours explain the excess, only the spikes are reported.
    const spikes = spikeByDay.get(d.day) ?? 0
    if (spikes > 0 && d.total - spikes <= threshold) continue
    const startMs = hourFloor(d.first)
    const start = formatIsoMinute(startMs)
    out.push({
      id: suggestionId(site.site, 'high-day', start),
      site: site.site,
      kind: 'high-day',
      start,
      end: formatIsoMinute(hourCeil(d.end)),
      value: d.total,
      reason:
        `Unusually high day: ${fmtNum(d.total)} users on ${formatDateHuman(d.day)}, compared with a typical ` +
        `${fmtNum(median)} on nearby days. This can be a real event, such as a race, but it can also be a counter ` +
        `fault. If it isn't real use, exclude it: the day is then treated as missing, not zero.`,
    })
  }

  /* ---- Zero runs: ≥ 3 consecutive complete days with total 0 ---- */
  const zero = (d: DayAgg) => isComplete(d) && d.total === 0
  let i = 0
  while (i < days.length) {
    if (!zero(days[i])) {
      i++
      continue
    }
    let j = i
    while (j + 1 < days.length && zero(days[j + 1]) && days[j + 1].day - days[j].day === DAY_MS) j++
    const runLen = j - i + 1
    if (runLen >= ZERO_RUN_MIN_DAYS) {
      const runStart = days[i].day
      const runEnd = days[j].day
      // Complete days in [runStart − 30 d, runStart) and (runEnd, runEnd + 30 d].
      const around: number[] = []
      const from = lowerBound(complete, runStart - ZERO_RUN_WINDOW_DAYS * DAY_MS)
      const to = lowerBound(complete, runEnd + ZERO_RUN_WINDOW_DAYS * DAY_MS + 1)
      for (let q = from; q < to; q++) {
        const d = complete[q]
        if (d.day < runStart || d.day > runEnd) around.push(d.total)
      }
      if (around.length > 0) {
        const median = medianSorted(sortAsc(around))
        if (median >= ZERO_RUN_MIN_MEDIAN) {
          const startMs = hourFloor(days[i].first)
          const start = formatIsoMinute(startMs)
          out.push({
            id: suggestionId(site.site, 'zero-run', start),
            site: site.site,
            kind: 'zero-run',
            start,
            end: formatIsoMinute(hourCeil(days[j].end)),
            value: 0,
            reason:
              `No users recorded for ${runLen} days in a row (${formatDateHuman(runStart)} – ${formatDateHuman(runEnd)}), ` +
              `while nearby days typically have ${fmtNum(median)}. The counter may have stopped working or been ` +
              `covered (for example by snow). If so, exclude these days: they are then treated as missing, not zero. ` +
              `If the trail was really closed, keep them.`,
          })
        }
      }
    }
    i = j + 1
  }

  return out
}

const KIND_ORDER: Record<ExclusionSuggestion['kind'], number> = { 'spike-hour': 0, 'high-day': 1, 'zero-run': 2 }

/** Display order of exclusion suggestions: site name, then start, then kind (spike hour, high day, zero run). */
export function compareExclusionSuggestions(x: ExclusionSuggestion, y: ExclusionSuggestion): number {
  return (
    compareNames(x.site, y.site) || (x.start < y.start ? -1 : x.start > y.start ? 1 : 0) || KIND_ORDER[x.kind] - KIND_ORDER[y.kind]
  )
}

/**
 * Every exclusion suggestion for every site (SPEC §6.4), dismissed or not, computed on SiteSeries.bins (kept bins,
 * values after halving):
 * - high days: complete days with total > max(5 × median, median + 10 × MAD, median + 20), median/MAD over the
 *   site's other complete days within ±45 days (≥ 14 needed). A high day is skipped when removing its spike hours
 *   (reported separately) would bring it to or below the threshold;
 * - zero runs: ≥ 3 consecutive complete days with total 0 where the median daily total of the complete days in the
 *   30 days before and after the run is ≥ 5;
 * - spike hours: hourly value > max(10 × the site's 99th-percentile hourly value, 20).
 * Ranges are whole-hour, half-open config strings covering the affected bins. Suggestions whose range is fully
 * covered by existing exclusions that apply to the whole site are omitted. config.dismissedSuggestions is not read,
 * so the result depends only on the processed data and the exclusions; splitExclusionSuggestions sorts it into the
 * suggestions to review and the ignored ones.
 * Sorted by compareExclusionSuggestions.
 */
export function findExclusionSuggestions(data: ProcessedData, config: ProjectConfig): ExclusionSuggestion[] {
  const out: ExclusionSuggestion[] = []
  const sites = data.sites.slice().sort((a, b) => compareNames(a.site, b.site))
  for (const site of sites) {
    const ranges = siteWideExclusionRanges(site, config)
    for (const s of siteAnomalies(site)) {
      const start = parseIsoLocal(s.start)
      const end = parseIsoLocal(s.end)
      if (start !== null && end !== null && isCovered(ranges, start, end)) continue
      out.push(s)
    }
  }
  return out.sort(compareExclusionSuggestions)
}

/**
 * Split suggestions (as findExclusionSuggestions returns them) into those to review and those the user ignored
 * (id in config.dismissedSuggestions). Both keep the input order.
 */
export function splitExclusionSuggestions(
  all: readonly ExclusionSuggestion[],
  config: Pick<ProjectConfig, 'dismissedSuggestions'>,
): { active: ExclusionSuggestion[]; ignored: ExclusionSuggestion[] } {
  const dismissed = new Set(config.dismissedSuggestions ?? [])
  const active: ExclusionSuggestion[] = []
  const ignored: ExclusionSuggestion[] = []
  for (const s of all) (dismissed.has(s.id) ? ignored : active).push(s)
  return { active, ignored }
}

/**
 * Exclusion suggestions to review (SPEC §6.4): findExclusionSuggestions without the ones whose id is dismissed.
 * Sorted by site name, then start, then kind.
 */
export function suggestExclusions(data: ProcessedData, config: ProjectConfig): ExclusionSuggestion[] {
  return splitExclusionSuggestions(findExclusionSuggestions(data, config), config).active
}

/* ================================================================== */
/* Hourly view of suggested days                                        */
/* ================================================================== */

/** Days of context on each side for the typical day drawn with a suggestion (same window as the high-day baseline). */
export const TYPICAL_DAY_WINDOW_DAYS = HIGH_DAY_WINDOW_DAYS
/** Minimum number of other fully hourly days for a typical day. */
export const TYPICAL_DAY_MIN_DAYS = 7

interface HourGrid {
  hours: (number | null)[]
  /** Hours with an hourly record. */
  filled: number
  coarseUsers: number
  coarseBins: number
}

function emptyGrid(): HourGrid {
  return { hours: Array.from({ length: 24 }, () => null), filled: 0, coarseUsers: 0, coarseBins: 0 }
}

/** First index in `bins` (sorted by start) whose start is ≥ t. */
function lowerBoundBin(bins: Bin[], t: Ms): number {
  let lo = 0
  let hi = bins.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (bins[mid].start < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Per-hour grids of the days in [from, to] (day starts), from bins sorted by start. A bin belongs to its start's day. */
function hourGrids(bins: Bin[], from: Ms, to: Ms): Map<Ms, HourGrid> {
  const grids = new Map<Ms, HourGrid>()
  for (let i = lowerBoundBin(bins, from); i < bins.length && bins[i].start < to + DAY_MS; i++) {
    const b = bins[i]
    const day = dayStart(b.start)
    let g = grids.get(day)
    if (!g) grids.set(day, (g = emptyGrid()))
    if (b.hours === 1) {
      const h = hourOfDay(b.start)
      if (g.hours[h] === null) g.filled++
      g.hours[h] = (g.hours[h] ?? 0) + b.value
    } else {
      g.coarseUsers += b.value
      g.coarseBins++
    }
  }
  return grids
}

/**
 * Hour-by-hour profiles of the days the high-day and spike-hour suggestions touch (SPEC §6.4), one per site and day
 * (the day of each suggestion's start), computed on SiteSeries.bins (kept bins, values after halving). Zero runs get
 * none: every hour of them is 0 by definition. Each profile carries a typical day: for each hour, the median over the
 * site's other days within ±45 days that have all 24 hours recorded hourly, when there are at least 7 such days.
 * Sorted by site name, then date.
 */
export function suggestionDayProfiles(data: ProcessedData, suggestions: readonly ExclusionSuggestion[]): SuggestionDayProfile[] {
  const wanted = new Map<string, Set<Ms>>()
  for (const s of suggestions) {
    if (s.kind !== 'high-day' && s.kind !== 'spike-hour') continue
    const start = parseIsoLocal(s.start)
    if (start === null) continue
    let days = wanted.get(s.site)
    if (!days) wanted.set(s.site, (days = new Set()))
    days.add(dayStart(start))
  }

  const out: SuggestionDayProfile[] = []
  const span = TYPICAL_DAY_WINDOW_DAYS * DAY_MS
  for (const site of data.sites) {
    const wantedDays = wanted.get(site.site)
    if (!wantedDays) continue
    const days = [...wantedDays].sort((a, b) => a - b)
    const grids = hourGrids(site.bins, days[0] - span, days[days.length - 1] + span)
    const full = [...grids.entries()]
      .filter(([, g]) => g.filled === 24)
      .map(([d]) => d)
      .sort((a, b) => a - b)
    for (const date of days) {
      const g = grids.get(date) ?? emptyGrid()
      const near: HourGrid[] = []
      for (let i = lowerBoundValue(full, date - span); i < full.length && full[i] <= date + span; i++) {
        if (full[i] !== date) near.push(grids.get(full[i]) as HourGrid)
      }
      const typical =
        near.length >= TYPICAL_DAY_MIN_DAYS
          ? Array.from({ length: 24 }, (_, h) => medianSorted(sortAsc(near.map((n) => n.hours[h] as number))))
          : null
      out.push({
        site: site.site,
        date,
        hours: g.hours,
        coarseUsers: g.coarseUsers,
        coarseBins: g.coarseBins,
        typical,
        typicalDays: near.length,
      })
    }
  }
  return out.sort((x, y) => compareNames(x.site, y.site) || x.date - y.date)
}

/* ================================================================== */
/* Season preset suggestion                                             */
/* ================================================================== */

/** Share of users that must fall inside the suggested window. */
export const SEASON_SHARE = 0.8
/** Summer only: at most this share of the days with data may fall in Nov–Apr ("little off-season data"). */
export const SUMMER_MAX_OFFSEASON_DAY_SHARE = 0.2

/** Id stored in dismissedSuggestions when the user ignores a season suggestion. */
export function seasonSuggestionId(preset: SeasonSuggestion['preset']): string {
  return `season:${preset}`
}

const WINTER_MONTHS = new Set([11, 12, 1, 2, 3, 4, 5])
const SUMMER_MONTHS = new Set([5, 6, 7, 8, 9, 10])

/**
 * Suggest a season preset when the calendar preset is in use (SPEC §7.5). Over all sites' kept bins (values after
 * halving; a bin counts toward the month of its start):
 * - winter: ≥ 80% of users fall in Nov–May AND the data spans a New Year (some year Y has data in Dec Y and Jan Y+1),
 *   so the calendar year would split a winter in two;
 * - summer: ≥ 80% of users fall in May–Oct AND fewer than 20% of the days with data fall in Nov–Apr (the counters
 *   mostly run in summer, so calendar-year coverage would look partial).
 * Winter is checked first. Returns null for other presets, no users, or when "season:<preset>" was dismissed.
 */
export function suggestSeasonPreset(data: ProcessedData, config: ProjectConfig): SeasonSuggestion | null {
  if (config.season?.preset !== 'calendar') return null
  const dismissed = new Set(config.dismissedSuggestions ?? [])

  let total = 0
  let winterUsers = 0
  let summerUsers = 0
  const monthsWithData = new Set<number>() // year * 12 + (month - 1)
  const daysWithData = new Set<Ms>()
  for (const site of data.sites) {
    let lastDay = NaN
    let month = 0
    for (const b of site.bins) {
      const day = dayStart(b.start)
      if (day !== lastDay) {
        // Consecutive bins usually share a day, so calendar parts are worked out once per day.
        const p = parts(day)
        month = p.month
        lastDay = day
        monthsWithData.add(p.year * 12 + p.month - 1)
        daysWithData.add(day)
      }
      total += b.value
      if (WINTER_MONTHS.has(month)) winterUsers += b.value
      if (SUMMER_MONTHS.has(month)) summerUsers += b.value
    }
  }
  if (!(total > 0)) return null

  const pct = (share: number) => `${Math.floor(share * 100)}%`

  const winterShare = winterUsers / total
  let spansNewYear = false
  for (const ym of monthsWithData) {
    // ym % 12 === 11 is December; ym + 1 is January of the next year.
    if (ym % 12 === 11 && monthsWithData.has(ym + 1)) {
      spansNewYear = true
      break
    }
  }
  if (winterShare >= SEASON_SHARE && spansNewYear && !dismissed.has(seasonSuggestionId('winter'))) {
    return {
      preset: 'winter',
      message:
        `Most of your counts (${pct(winterShare)}) fall between November and May, and your data runs across New Year. ` +
        `The Winter season (Nov 1 – May 31) keeps each winter together instead of splitting it at January 1.`,
    }
  }

  const summerShare = summerUsers / total
  let offSeasonDays = 0
  for (const d of daysWithData) {
    const m = parts(d).month
    if (m >= 11 || m <= 4) offSeasonDays++
  }
  const offShare = offSeasonDays / daysWithData.size
  if (
    summerShare >= SEASON_SHARE &&
    offShare < SUMMER_MAX_OFFSEASON_DAY_SHARE &&
    !dismissed.has(seasonSuggestionId('summer'))
  ) {
    return {
      preset: 'summer',
      message:
        `Most of your counts (${pct(summerShare)}) fall between May and October, and there is little data from ` +
        `November to April. The Summer season (May 1 – Oct 31) reports each summer on its own and measures coverage ` +
        `over the months your counters actually run.`,
    }
  }
  return null
}

/**
 * Processing pipeline (SPEC §5). OWNER: config/pipeline implementer. Pure + synchronous.
 *
 * Decisions this module makes where SPEC §5 leaves room (all covered by tests):
 *
 * - Download-time ordering. A log whose `downloadedAt` is null (missing or not sane) is the least trusted: for the
 *   VALUE rule it ranks below every log with a sane time (so it never overrides one), and for the NAME rule it ranks
 *   after every log with a sane time (so it never names a bin another log also holds). Ties are broken as SPEC §5
 *   says: value → later file in canonical order, then higher log index; name → earlier file, then lower log index.
 * - Mixed bin widths for one device (e.g. a daily log and an hourly log covering the same day, or n-hour bins on
 *   different start hours). Bins with the same start and width are deduplicated as usual. Bins that overlap in time
 *   without matching exactly are a device-level conflict: the bin from the most recent download (value rule) keeps
 *   the overlapping time and every bin overlapping it is dropped, counted in the 'dedupe-conflict' issue. In FileStats
 *   such a bin is a conflict when an earlier bin (canonical order) overlapped it. The surviving bin is named by the
 *   earliest download among all bins that overlapped it.
 * - Device spans for the 'sum' coverage rule are per site and measured BEFORE exclusions (first to last deduplicated
 *   bin of that device in that site), so excluding part of one counter makes those site-hours missing rather than
 *   silently undercounted.
 * - Mixed widths across devices in one site: bins overlapping in time form a cluster. 'one' keeps bins greedily in
 *   device priority order (most bins in the site, then smaller key) and drops lower-priority bins that overlap kept
 *   ones. 'sum' turns the cluster into a single bin spanning it (e.g. a daily bin plus 24 hourly bins of another
 *   counter become one daily bin with the summed value) if the coverage rule holds for every hour; clusters wider
 *   than 24 h (badly misaligned counters) are dropped as missing.
 * - Excluded bins (SiteSeries.excluded) are combined with the same policy but without the coverage rule.
 * - 'gap' issues are computed over all deduplicated bins of a site (kept or excluded), i.e. they report time when no
 *   counter at the site recorded anything.
 * - Parser issues are passed through as kind 'parse' (with site/counter attached), except 'quarantined',
 *   'empty-log' and 'missing-serial', which this module re-reports as 'quarantined', 'empty-log' and 'no-serial'.
 * - Removed sites (SPEC §5 step 4a) are dropped AFTER device dedupe, when bins are mapped to sites, so removing a site
 *   takes away exactly the bins that site showed and no other site changes. Their counters stay in `rawNames` (with
 *   their bin counts) so the UI can list them for restoring. Every other issue about a removed site is dropped and
 *   replaced by one 'removed-site' note saying how much data is left out.
 */
import { exclusionRangeMs, isSiteRemoved, siteOf, siteSettings } from './config'
import { compareNames, normalizeName } from './names'
import { formatDateHuman, parts } from './time'
import {
  DAY_MS,
  HOUR_MS,
  MIN_SANE_MS,
  type Bin,
  type CounterLog,
  type DeviceOverlapPolicy,
  type FileStats,
  type Ms,
  type ParsedFile,
  type ProcessedData,
  type ProjectConfig,
  type QualityIssue,
  type RawNameInfo,
  type SiteSeries,
} from './types'

/* ------------------------------------------------------------------ */
/* Internal types                                                      */
/* ------------------------------------------------------------------ */

interface LogRef {
  file: ParsedFile
  /** Index into the unique-file list (= FileStats index). */
  fileIdx: number
  log: CounterLog
  /** Canonical position (file order, then log index). */
  ord: number
  deviceKey: string
  rawName: string
  site: string
  /** Higher wins the value rule. */
  vRank: number
  /** Lower wins the name rule. */
  nRank: number
}

/** A deduplicated device-level bin. */
interface Slot {
  start: Ms
  hours: number
  value: number
  /** First value seen in canonical order. */
  first: number
  /** Other distinct values seen (null = no conflict). */
  others: number[] | null
  vRank: number
  nRank: number
  nameLog: LogRef
  /** Dropped by a mixed-width conflict (pass 2) after already being counted. */
  counted: boolean
}

interface DevAcc {
  key: string
  all: Slot[]
  kept: Slot[]
  excluded: Slot[]
  spanStart: Ms
  spanEnd: Ms
  prio: number
}

interface SiteAcc {
  site: string
  devices: Map<string, DevAcc>
}

interface Item {
  s: Slot
  d: number
}

/* ------------------------------------------------------------------ */
/* Formatting helpers (plain language)                                 */
/* ------------------------------------------------------------------ */

function p2(n: number): string {
  return String(n).padStart(2, '0')
}

function fmtInstant(ms: Ms): string {
  const p = parts(ms)
  return p.hour === 0 && p.minute === 0 ? formatDateHuman(ms) : `${formatDateHuman(ms)} ${p2(p.hour)}:${p2(p.minute)}`
}

/** Human description of the half-open span [from, to). */
function fmtSpan(from: Ms, to: Ms): string {
  if (from % DAY_MS === 0 && to % DAY_MS === 0) {
    const last = to - DAY_MS
    return last <= from ? formatDateHuman(from) : `${formatDateHuman(from)} – ${formatDateHuman(last)}`
  }
  return `${fmtInstant(from)} to ${fmtInstant(to)}`
}

/** Range of bin starts [first, last] as text. */
function fmtStarts(first: Ms, last: Ms): string {
  return first === last ? fmtInstant(first) : `${fmtInstant(first)} – ${fmtInstant(last)}`
}

function fmtDuration(hours: number): string {
  const d = Math.floor(hours / 24)
  const h = hours % 24
  const ds = d > 0 ? `${d} ${d === 1 ? 'day' : 'days'}` : ''
  const hs = h > 0 ? `${h} ${h === 1 ? 'hour' : 'hours'}` : ''
  return [ds, hs].filter(Boolean).join(' ') || '0 hours'
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
}

function strip(issue: QualityIssue): QualityIssue {
  for (const k of Object.keys(issue) as (keyof QualityIssue)[]) if (issue[k] === undefined) delete issue[k]
  return issue
}

/* ------------------------------------------------------------------ */
/* Exclusion matching                                                  */
/* ------------------------------------------------------------------ */

type Range = [Ms, Ms]

function mergeRanges(ranges: Range[]): Range[] {
  if (ranges.length <= 1) return ranges.slice()
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0])
  const out: Range[] = [[sorted[0][0], sorted[0][1]]]
  for (let i = 1; i < sorted.length; i++) {
    const last = out[out.length - 1]
    const r = sorted[i]
    if (r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else out.push([r[0], r[1]])
  }
  return out
}

/** SPEC §4 overlap rule against merged, sorted ranges: binStart < end && binStart + hours·HOUR_MS > start. */
function overlapsAny(ranges: Range[], start: Ms, end: Ms): boolean {
  let lo = 0
  let hi = ranges.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ranges[mid][1] > start) hi = mid
    else lo = mid + 1
  }
  return lo < ranges.length && ranges[lo][0] < end
}

/* ------------------------------------------------------------------ */
/* Pipeline                                                            */
/* ------------------------------------------------------------------ */

function saneDownload(l: CounterLog): Ms | null {
  const t = l.downloadedAt
  return typeof t === 'number' && Number.isFinite(t) && t >= MIN_SANE_MS ? t : null
}

function validBinHours(h: number): boolean {
  return Number.isInteger(h) && h >= 1 && h <= 24 && 24 % h === 0
}

/**
 * @param files parsed files in CANONICAL order (config.files order, then load order). Unrecognised files are ignored.
 * @param config project config (aliases, sites, exclusions; season is NOT applied here)
 */
export function processData(files: ParsedFile[], config: ProjectConfig): ProcessedData {
  const issues: QualityIssue[] = []
  const siteCache = new Map<string, string>()
  const site = (raw: string): string => {
    let s = siteCache.get(raw)
    if (s === undefined) {
      s = siteOf(config, raw)
      siteCache.set(raw, s)
    }
    return s
  }
  const removedCache = new Map<string, boolean>()
  const isRemoved = (st: string): boolean => {
    let r = removedCache.get(st)
    if (r === undefined) {
      r = isSiteRemoved(config, st)
      removedCache.set(st, r)
    }
    return r
  }

  /* ---- Step 1: unique recognised files, logs in canonical order ---- */
  const unique: ParsedFile[] = []
  const firstById = new Map<string, ParsedFile>()
  for (const f of files) {
    if (!f.recognised) {
      issues.push(
        strip({
          kind: 'rejected-file',
          level: 'error',
          message: `"${f.name}" isn't a recognised counter file, so it was not used.`,
          fileId: f.id,
          fileName: f.name,
        }),
      )
      continue
    }
    const prev = firstById.get(f.id)
    if (prev) {
      issues.push(
        strip({
          kind: 'duplicate-file',
          level: 'info',
          message: `"${f.name}" has exactly the same contents as "${prev.name}", so it was only used once.`,
          fileId: f.id,
          fileName: f.name,
        }),
      )
      continue
    }
    firstById.set(f.id, f)
    unique.push(f)
  }

  const refs: LogRef[] = []
  const fileStats: FileStats[] = []
  const noSerialNames = new Set<string>()
  const rawInfo = new Map<string, RawNameInfo & { serialSet: Set<string>; fileSet: Set<string>; hoursSet: Set<number> }>()
  const rawEntry = (raw: string) => {
    let e = rawInfo.get(raw)
    if (!e) {
      e = {
        rawName: raw,
        site: site(raw),
        serials: [],
        fileIds: [],
        first: null,
        last: null,
        binCount: 0,
        rawTotal: 0,
        binHours: [],
        serialSet: new Set(),
        fileSet: new Set(),
        hoursSet: new Set(),
      }
      rawInfo.set(raw, e)
    }
    return e
  }

  unique.forEach((f, fileIdx) => {
    const stats: FileStats = {
      fileId: f.id,
      bins: 0,
      newBins: 0,
      duplicateBins: 0,
      conflictBins: 0,
      quarantinedBins: 0,
      counters: [],
    }
    fileStats.push(stats)
    for (const pi of f.issues) {
      if (pi.kind === 'not-recognised') continue
      issues.push(
        strip({
          kind: 'parse',
          level: pi.level,
          message: pi.message,
          fileId: f.id,
          fileName: f.name,
          logIndex: pi.logIndex,
          firstLine: pi.firstLine,
          lastLine: pi.lastLine,
          from: pi.from,
          to: pi.to,
          count: pi.count,
        }),
      )
    }
    const logs = f.logs.slice().sort((a, b) => a.index - b.index)
    for (const log of logs) {
      const raw = normalizeName(log.rawName)
      const s = site(raw)
      for (const pi of log.issues) {
        if (pi.kind === 'quarantined' || pi.kind === 'empty-log' || pi.kind === 'missing-serial') continue
        issues.push(
          strip({
            kind: 'parse',
            level: pi.level,
            message: pi.message,
            site: s,
            rawName: raw,
            fileId: f.id,
            fileName: f.name,
            logIndex: pi.logIndex ?? log.index,
            firstLine: pi.firstLine,
            lastLine: pi.lastLine,
            from: pi.from,
            to: pi.to,
            count: pi.count,
          }),
        )
      }
      if (log.rejected) continue
      if (!validBinHours(log.binHours)) {
        issues.push(
          strip({
            kind: 'other',
            level: 'warning',
            message: `"${raw}" in "${f.name}" uses a time step of ${log.binHours} hours, which isn't supported, so its data was not used.`,
            site: s,
            rawName: raw,
            fileId: f.id,
            fileName: f.name,
            logIndex: log.index,
          }),
        )
        continue
      }
      const serial = log.serial !== null && log.serial.trim() !== '' ? log.serial.trim() : null
      const deviceKey = serial ?? `name:${s}`
      // The warning is about how downloads are deduplicated, so it only matters for logs with data.
      if (serial === null && log.bins.length > 0) noSerialNames.add(raw)
      const info = rawEntry(raw)
      info.fileSet.add(f.id)
      if (serial !== null) info.serialSet.add(serial)
      if (log.bins.length > 0) info.hoursSet.add(log.binHours)

      // FileStats per-counter summary (grouped by raw name + serial within the file).
      let c = stats.counters.find((x) => x.rawName === raw && x.serial === serial)
      if (!c) {
        c = { rawName: raw, serial, first: null, last: null, bins: 0 }
        stats.counters.push(c)
      }
      if (log.bins.length > 0) {
        let lo = Infinity
        let hi = -Infinity
        for (const b of log.bins) {
          if (b.start < lo) lo = b.start
          if (b.start > hi) hi = b.start
        }
        c.first = c.first === null ? lo : Math.min(c.first, lo)
        c.last = c.last === null ? hi : Math.max(c.last, hi)
        c.bins += log.bins.length
      }
      stats.bins += log.bins.length
      stats.quarantinedBins += log.quarantined.length

      if (log.quarantined.length > 0) {
        let lo = Infinity
        let hi = -Infinity
        let l1 = Infinity
        let l2 = -Infinity
        for (const q of log.quarantined) {
          if (q.start < lo) lo = q.start
          if (q.start > hi) hi = q.start
          if (q.line > 0 && q.line < l1) l1 = q.line
          if (q.line > l2) l2 = q.line
        }
        const n = log.quarantined.length
        issues.push(
          strip({
            kind: 'quarantined',
            level: 'warning',
            message:
              `${plural(n, 'reading', 'readings')} for "${raw}" in "${f.name}" ${n === 1 ? 'has a date' : 'have dates'} ` +
              `before 2005 or after the download time (${fmtStarts(lo, hi)}), probably because the counter clock was reset. ` +
              `${n === 1 ? 'It is' : 'They are'} left out of all results.`,
            site: s,
            rawName: raw,
            fileId: f.id,
            fileName: f.name,
            logIndex: log.index,
            firstLine: Number.isFinite(l1) ? l1 : undefined,
            lastLine: l2 > 0 ? l2 : undefined,
            from: lo,
            to: hi,
            count: n,
          }),
        )
      }
      if (log.bins.length === 0 && log.quarantined.length === 0) {
        issues.push(
          strip({
            kind: 'empty-log',
            level: 'info',
            message:
              `"${raw}" in "${f.name}" contains no data` +
              (log.noDataCollected ? ' (the counter reported that it had not collected any)' : '') +
              '. Nothing from it is used.',
            site: s,
            rawName: raw,
            fileId: f.id,
            fileName: f.name,
            logIndex: log.index,
          }),
        )
      }
      if (log.bins.length === 0) continue
      refs.push({ file: f, fileIdx, log, ord: refs.length, deviceKey, rawName: raw, site: s, vRank: 0, nRank: 0 })
    }
  })

  for (const raw of noSerialNames) {
    const s = site(raw)
    issues.push(
      strip({
        kind: 'no-serial',
        level: 'warning',
        message:
          `Counter "${raw}" has no serial number in its file, so repeated downloads are matched by its site ("${s}") ` +
          `instead of by device. Two counters without serial numbers in the same site would be treated as one counter.`,
        site: s,
        rawName: raw,
      }),
    )
  }

  /* ---- Ranks for the value and name rules ---- */
  {
    const known = (r: LogRef) => (saneDownload(r.log) === null ? 0 : 1)
    const dl = (r: LogRef) => saneDownload(r.log) ?? 0
    const byValue = refs.slice().sort((a, b) => known(a) - known(b) || dl(a) - dl(b) || a.ord - b.ord)
    byValue.forEach((r, i) => (r.vRank = i))
    const byName = refs.slice().sort((a, b) => known(b) - known(a) || dl(a) - dl(b) || a.ord - b.ord)
    byName.forEach((r, i) => (r.nRank = i))
  }

  /* ---- Step 3: device-level dedupe (before site mapping) ---- */
  const byDevice = new Map<string, LogRef[]>()
  for (const r of refs) {
    let list = byDevice.get(r.deviceKey)
    if (!list) byDevice.set(r.deviceKey, (list = []))
    list.push(r)
  }

  const survivorsByDevice = new Map<string, Slot[]>()
  for (const [deviceKey, logs] of byDevice) {
    const res = dedupeDevice(logs, fileStats)
    survivorsByDevice.set(deviceKey, res.survivors)
    if (res.conflicts > 0) {
      const named = res.conflictName
      const serial = deviceKey.startsWith('name:') ? null : deviceKey
      const unit = res.conflictAllHourly ? ['hour', 'hours'] : ['time period', 'time periods']
      issues.push(
        strip({
          kind: 'dedupe-conflict',
          level: 'warning',
          message:
            `Counter "${named}"${serial ? ` (serial ${serial})` : ''}: ${plural(res.conflicts, unit[0], unit[1])} ` +
            `had different counts in different downloads (${fmtStarts(res.conflictFrom, res.conflictTo)}). ` +
            `The count from the most recent download was used.`,
          site: site(named),
          rawName: named,
          from: res.conflictFrom,
          to: res.conflictTo,
          count: res.conflicts,
        }),
      )
    }
  }

  /* ---- Steps 4–5: map to sites, apply exclusions ---- */
  const exclusionRanges: { kind: 'all' | 'site' | 'counter'; name: string; range: Range }[] = []
  for (const ex of config.exclusions ?? []) {
    const r = exclusionRangeMs(ex)
    if (!r || !ex.appliesTo) {
      issues.push(
        strip({
          kind: 'other',
          level: 'warning',
          message: `An excluded range${ex?.reason ? ` ("${ex.reason}")` : ''} has invalid dates and was ignored.`,
        }),
      )
      continue
    }
    const name = ex.appliesTo.kind === 'all' ? '' : normalizeName(ex.appliesTo.name ?? '')
    exclusionRanges.push({ kind: ex.appliesTo.kind, name, range: [r.start, r.end] })
  }
  const rangeCache = new Map<string, Range[]>()
  const rangesFor = (s: string, raw: string): Range[] => {
    const key = `${s}\u0000${raw}`
    let r = rangeCache.get(key)
    if (!r) {
      r = mergeRanges(
        exclusionRanges
          .filter((e) => e.kind === 'all' || (e.kind === 'site' && e.name === s) || (e.kind === 'counter' && e.name === raw))
          .map((e) => e.range),
      )
      rangeCache.set(key, r)
    }
    return r
  }

  const sitesAcc = new Map<string, SiteAcc>()
  const removedAcc = new Map<string, { hours: number; first: Ms; last: Ms }>()
  for (const [deviceKey, survivors] of survivorsByDevice) {
    for (const s of survivors) {
      const raw = s.nameLog.rawName
      const st = s.nameLog.site
      const info = rawEntry(raw)
      info.binCount++
      info.rawTotal += s.value
      if (info.first === null || s.start < info.first) info.first = s.start
      if (info.last === null || s.start > info.last) info.last = s.start

      // Step 4a: a removed site keeps its counters listed but contributes nothing.
      if (isRemoved(st)) {
        const end = s.start + s.hours * HOUR_MS
        const r = removedAcc.get(st)
        if (!r) removedAcc.set(st, { hours: s.hours, first: s.start, last: end })
        else {
          r.hours += s.hours
          if (s.start < r.first) r.first = s.start
          if (end > r.last) r.last = end
        }
        continue
      }

      let sa = sitesAcc.get(st)
      if (!sa) sitesAcc.set(st, (sa = { site: st, devices: new Map() }))
      let dev = sa.devices.get(deviceKey)
      if (!dev) {
        dev = { key: deviceKey, all: [], kept: [], excluded: [], spanStart: s.start, spanEnd: s.start + s.hours * HOUR_MS, prio: 0 }
        sa.devices.set(deviceKey, dev)
      }
      dev.all.push(s)
      const end = s.start + s.hours * HOUR_MS
      if (s.start < dev.spanStart) dev.spanStart = s.start
      if (end > dev.spanEnd) dev.spanEnd = end
      const ranges = rangesFor(st, raw)
      if (ranges.length > 0 && overlapsAny(ranges, s.start, end)) dev.excluded.push(s)
      else dev.kept.push(s)
    }
  }

  /* ---- Steps 6–8: combine devices, halve, output ---- */
  const rawNamesBySite = new Map<string, string[]>()
  for (const info of rawInfo.values()) {
    let list = rawNamesBySite.get(info.site)
    if (!list) rawNamesBySite.set(info.site, (list = []))
    list.push(info.rawName)
  }

  const siteNames = [...sitesAcc.keys()].sort(compareNames)
  const sites: SiteSeries[] = []
  for (const name of siteNames) {
    const sa = sitesAcc.get(name) as SiteAcc
    const settings = siteSettings(config, name)
    const factor = settings.halve ? 0.5 : 1
    const devs = [...sa.devices.values()].sort((a, b) => b.all.length - a.all.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    devs.forEach((d, i) => (d.prio = i))

    let bins: Bin[]
    let excluded: Bin[]
    let overlapHours = 0
    let union: Slot[]
    if (devs.length === 1) {
      const d = devs[0]
      bins = d.kept.map((s) => ({ start: s.start, hours: s.hours, value: s.value * factor }))
      excluded = d.excluded.map((s) => ({ start: s.start, hours: s.hours, value: s.value * factor }))
      union = d.all
    } else {
      const toItems = (pick: (d: DevAcc) => Slot[]): Item[] => {
        const items: Item[] = []
        for (const d of devs) for (const s of pick(d)) items.push({ s, d: d.prio })
        items.sort((a, b) => a.s.start - b.s.start || a.d - b.d)
        return items
      }
      const allItems = toItems((d) => d.all)
      overlapHours = countOverlapHours(allItems)
      union = allItems.map((it) => it.s)
      const keptRes = combine(toItems((d) => d.kept), settings.deviceOverlap, devs, true)
      const exclRes = combine(toItems((d) => d.excluded), settings.deviceOverlap, devs, false)
      bins = keptRes.bins.map((b) => ({ start: b.start, hours: b.hours, value: b.value * factor }))
      excluded = exclRes.bins.map((b) => ({ start: b.start, hours: b.hours, value: b.value * factor }))
      if (overlapHours > 0) {
        const primary = devs[0].key
        const primaryLabel = primary.startsWith('name:') ? 'the counter without a serial number' : `serial ${primary}`
        issues.push(
          strip({
            kind: 'device-overlap',
            level: settings.deviceOverlap === 'one' ? 'warning' : 'info',
            message:
              `${plural(overlapHours, 'hour', 'hours')} where two counters overlap at site "${name}". ` +
              (settings.deviceOverlap === 'one'
                ? `Only the counter with the most data (${primaryLabel}) was used for those hours. If the counters are at ` +
                  `different spots, change this site's overlap setting to add their counts together.`
                : 'Their counts were added together.'),
            site: name,
            count: overlapHours,
          }),
        )
      }
      if (keptRes.droppedHours > 0) {
        issues.push(
          strip({
            kind: 'device-overlap-gap',
            level: 'warning',
            message:
              `${plural(keptRes.droppedHours, 'hour', 'hours')} at site "${name}" (${fmtSpan(keptRes.dropFrom, keptRes.dropTo)}) ` +
              `${keptRes.droppedHours === 1 ? 'was' : 'were'} left out because not every counter there has usable data ` +
              `for ${keptRes.droppedHours === 1 ? 'it' : 'them'} (some were missing or excluded). Adding only some of the ` +
              `counters would undercount, so ${keptRes.droppedHours === 1 ? 'this hour is' : 'these hours are'} treated as missing, not zero.`,
            site: name,
            from: keptRes.dropFrom,
            to: keptRes.dropTo,
            count: keptRes.droppedHours,
          }),
        )
      }
    }

    // Gaps (> 1 day) inside the site's record, over all deduplicated bins of every device.
    let maxEnd = -Infinity
    for (const s of union) {
      if (maxEnd !== -Infinity && s.start - maxEnd > DAY_MS) {
        const hours = Math.round((s.start - maxEnd) / HOUR_MS)
        // Whole missing days read inclusively ("Mar 5 to Mar 6"); otherwise the end is when data resumes.
        const wholeDays = maxEnd % DAY_MS === 0 && s.start % DAY_MS === 0
        const until = wholeDays ? formatDateHuman(s.start - DAY_MS) : fmtInstant(s.start)
        issues.push(
          strip({
            kind: 'gap',
            level: 'info',
            message: `No data at "${name}" from ${fmtInstant(maxEnd)} to ${until} (${fmtDuration(hours)}) — treated as missing, not zero.`,
            site: name,
            from: maxEnd,
            to: s.start,
            count: hours,
          }),
        )
      }
      const end = s.start + s.hours * HOUR_MS
      if (end > maxEnd) maxEnd = end
    }

    let hasHourly = false
    let hasCoarse = false
    for (const b of bins) {
      if (b.hours === 1) hasHourly = true
      else hasCoarse = true
      if (hasHourly && hasCoarse) break
    }
    if (!(hasHourly && hasCoarse)) {
      for (const b of excluded) {
        if (b.hours === 1) hasHourly = true
        else hasCoarse = true
      }
    }

    sites.push({
      site: name,
      rawNames: (rawNamesBySite.get(name) ?? []).slice().sort(compareNames),
      devices: devs.map((d) => d.key).sort(),
      settings,
      bins,
      excluded,
      deviceOverlapHours: overlapHours,
      hasHourly,
      hasCoarse,
    })
  }

  const rawNames: RawNameInfo[] = [...rawInfo.values()]
    .map((e) => ({
      rawName: e.rawName,
      site: e.site,
      serials: [...e.serialSet].sort(),
      fileIds: unique.filter((f) => e.fileSet.has(f.id)).map((f) => f.id),
      first: e.first,
      last: e.last,
      binCount: e.binCount,
      rawTotal: e.rawTotal,
      binHours: [...e.hoursSet].sort((a, b) => a - b),
    }))
    .sort((a, b) => compareNames(a.rawName, b.rawName))

  // Issues about a removed site are noise once the user chose to leave it out: one note per removed site replaces them.
  const kept = issues.filter((i) => i.site === undefined || !isRemoved(i.site))
  for (const name of [...removedAcc.keys()].sort(compareNames)) {
    const r = removedAcc.get(name) as { hours: number; first: Ms; last: Ms }
    kept.push(
      strip({
        kind: 'removed-site',
        level: 'info',
        message:
          `Site "${name}" is removed (your choice in Sites), so its ${plural(r.hours, 'hour', 'hours')} of data ` +
          `(${fmtSpan(r.first, r.last)}) ${r.hours === 1 ? 'is' : 'are'} left out of every result. The counter files are ` +
          `unchanged: restore the site in Sites to use this data again.`,
        site: name,
        from: r.first,
        to: r.last,
        count: r.hours,
      }),
    )
  }

  return { sites, rawNames, fileStats, issues: kept }
}


/* ------------------------------------------------------------------ */
/* Device dedupe                                                       */
/* ------------------------------------------------------------------ */

interface DedupeResult {
  survivors: Slot[]
  conflicts: number
  conflictFrom: Ms
  conflictTo: Ms
  conflictName: string
  conflictAllHourly: boolean
}

/** True when the device's bins are not all on one grid (same width and phase), so bins can partly overlap. */
function isMultiGrid(logs: LogRef[]): boolean {
  let sig: string | null = null
  for (const r of logs) {
    const h = r.log.binHours
    if (h === 1) {
      if (sig === null) sig = '1:0'
      else if (sig !== '1:0') return true
      continue
    }
    const w = h * HOUR_MS
    for (const b of r.log.bins) {
      const s = `${h}:${(((b.start % w) + w) % w) / HOUR_MS}`
      if (sig === null) sig = s
      else if (s !== sig) return true
    }
  }
  return false
}

function dedupeDevice(logs: LogRef[], fileStats: FileStats[]): DedupeResult {
  const multiGrid = isMultiGrid(logs)
  let conflicts = 0
  let conflictFrom = Infinity
  let conflictTo = -Infinity
  let conflictName = logs[0].rawName
  let conflictAllHourly = true
  const noteConflict = (s: Slot) => {
    if (conflicts === 0 || s.start < conflictFrom) conflictName = s.nameLog.rawName
    conflicts++
    if (s.start < conflictFrom) conflictFrom = s.start
    if (s.start > conflictTo) conflictTo = s.start
    if (s.hours !== 1) conflictAllHourly = false
  }

  // Fast path: one log, one grid, strictly increasing starts → nothing to deduplicate.
  if (logs.length === 1 && !multiGrid) {
    const r = logs[0]
    const bins = r.log.bins
    let increasing = true
    for (let i = 1; i < bins.length; i++) {
      if (!(bins[i].start > bins[i - 1].start)) {
        increasing = false
        break
      }
    }
    if (increasing) {
      const h = r.log.binHours
      const survivors: Slot[] = new Array(bins.length)
      for (let i = 0; i < bins.length; i++) {
        const b = bins[i]
        const start = Math.floor(b.start / HOUR_MS) * HOUR_MS
        survivors[i] = { start, hours: h, value: b.count, first: b.count, others: null, vRank: r.vRank, nRank: r.nRank, nameLog: r, counted: false }
      }
      fileStats[r.fileIdx].newBins += bins.length
      return { survivors, conflicts: 0, conflictFrom: 0, conflictTo: 0, conflictName, conflictAllHourly }
    }
  }

  // Pass 1 (canonical order): exact (start, width) dedupe + FileStats classification.
  const slots = new Map<number, Slot>()
  const seenHours = multiGrid ? new Set<number>() : null
  for (const r of logs) {
    const h = r.log.binHours
    const stats = fileStats[r.fileIdx]
    let nNew = 0
    let nDup = 0
    let nConf = 0
    for (const b of r.log.bins) {
      const hi = Math.floor(b.start / HOUR_MS)
      const key = hi * 32 + h
      const s = slots.get(key)
      if (s === undefined) {
        let overlapped = false
        if (seenHours) {
          for (let i = 0; i < h; i++) {
            if (seenHours.has(hi + i)) {
              overlapped = true
              break
            }
          }
        }
        if (overlapped) nConf++
        else nNew++
        slots.set(key, { start: hi * HOUR_MS, hours: h, value: b.count, first: b.count, others: null, vRank: r.vRank, nRank: r.nRank, nameLog: r, counted: false })
      } else {
        if (b.count === s.first || (s.others !== null && s.others.includes(b.count))) {
          nDup++
        } else {
          nConf++
          if (s.others === null) {
            s.others = [b.count]
            s.counted = true
            noteConflict(s)
          } else s.others.push(b.count)
        }
        if (r.vRank > s.vRank) {
          s.vRank = r.vRank
          s.value = b.count
        }
        if (r.nRank < s.nRank) {
          s.nRank = r.nRank
          s.nameLog = r
        }
      }
      if (seenHours) for (let i = 0; i < h; i++) seenHours.add(hi + i)
    }
    stats.newBins += nNew
    stats.duplicateBins += nDup
    stats.conflictBins += nConf
  }

  let survivors = [...slots.values()]
  if (multiGrid) {
    // Pass 2: resolve partial overlaps — the most recent download keeps the overlapping time.
    survivors.sort((a, b) => b.vRank - a.vRank || a.start - b.start)
    const occ = new Map<number, Slot>()
    const accepted: Slot[] = []
    const dropped: Slot[] = []
    for (const s of survivors) {
      const hi = s.start / HOUR_MS
      let free = true
      for (let i = 0; i < s.hours; i++) {
        if (occ.has(hi + i)) {
          free = false
          break
        }
      }
      if (free) {
        accepted.push(s)
        for (let i = 0; i < s.hours; i++) occ.set(hi + i, s)
      } else dropped.push(s)
    }
    // Name rule: a kept bin takes the earliest-downloaded name among every bin that overlapped it.
    for (const d of dropped) {
      if (!d.counted) {
        d.counted = true
        noteConflict(d)
      }
      const hi = d.start / HOUR_MS
      for (let i = 0; i < d.hours; i++) {
        const o = occ.get(hi + i)
        if (o && d.nRank < o.nRank) {
          o.nRank = d.nRank
          o.nameLog = d.nameLog
        }
      }
    }
    survivors = accepted
    survivors.sort((a, b) => a.start - b.start)
  } else {
    let sorted = true
    for (let i = 1; i < survivors.length; i++) {
      if (survivors[i].start < survivors[i - 1].start) {
        sorted = false
        break
      }
    }
    if (!sorted) survivors.sort((a, b) => a.start - b.start)
  }
  return { survivors, conflicts, conflictFrom, conflictTo, conflictName, conflictAllHourly }
}

/* ------------------------------------------------------------------ */
/* Device combine within a site                                        */
/* ------------------------------------------------------------------ */

function itemEnd(it: Item): Ms {
  return it.s.start + it.s.hours * HOUR_MS
}

/** Hours covered by bins of ≥ 2 devices. Items sorted by start; one device's bins never overlap each other. */
function countOverlapHours(items: Item[]): number {
  let total = 0
  let i = 0
  const n = items.length
  while (i < n) {
    const cs = items[i].s.start
    let ce = itemEnd(items[i])
    let j = i + 1
    while (j < n && items[j].s.start < ce) {
      const e = itemEnd(items[j])
      if (e > ce) ce = e
      j++
    }
    if (j - i >= 2) {
      const width = (ce - cs) / HOUR_MS
      if (width === 1) total += 1
      else {
        const counts = new Uint16Array(width)
        for (let k = i; k < j; k++) {
          const off = (items[k].s.start - cs) / HOUR_MS
          for (let h = 0; h < items[k].s.hours; h++) counts[off + h]++
        }
        for (let h = 0; h < width; h++) if (counts[h] >= 2) total++
      }
    }
    i = j
  }
  return total
}

interface CombineOut {
  bins: Bin[]
  droppedHours: number
  dropFrom: Ms
  dropTo: Ms
}

/** 'one' within a cluster: keep bins in device priority order, skipping any that overlap a kept bin. */
function greedyOne(items: Item[], i: number, j: number, out: Bin[]): void {
  const cluster = items.slice(i, j).sort((a, b) => a.d - b.d || a.s.start - b.s.start)
  const occ = new Set<number>()
  const kept: Item[] = []
  for (const it of cluster) {
    const hi = it.s.start / HOUR_MS
    let free = true
    for (let h = 0; h < it.s.hours; h++) {
      if (occ.has(hi + h)) {
        free = false
        break
      }
    }
    if (!free) continue
    for (let h = 0; h < it.s.hours; h++) occ.add(hi + h)
    kept.push(it)
  }
  kept.sort((a, b) => a.s.start - b.s.start)
  for (const it of kept) out.push({ start: it.s.start, hours: it.s.hours, value: it.s.value })
}

/**
 * Combine the bins of several devices (items sorted by start, then priority). With `requireCoverage` ('sum' on kept
 * bins), a cluster is output only if every device whose span intersects it covers all of the intersection.
 */
function combine(items: Item[], policy: DeviceOverlapPolicy, devs: DevAcc[], requireCoverage: boolean): CombineOut {
  const out: Bin[] = []
  let droppedHours = 0
  let dropFrom = Infinity
  let dropTo = -Infinity
  const drop = (cs: Ms, ce: Ms) => {
    droppedHours += (ce - cs) / HOUR_MS
    if (cs < dropFrom) dropFrom = cs
    if (ce > dropTo) dropTo = ce
  }
  const covered = new Float64Array(devs.length)
  const n = items.length
  let i = 0
  while (i < n) {
    const first = items[i]
    const cs = first.s.start
    let ce = itemEnd(first)
    let j = i + 1
    let sameKey = true
    while (j < n && items[j].s.start < ce) {
      const e = itemEnd(items[j])
      if (items[j].s.start !== cs || items[j].s.hours !== first.s.hours) sameKey = false
      if (e > ce) ce = e
      j++
    }
    if (j - i === 1) {
      let ok = true
      if (policy === 'sum' && requireCoverage) {
        for (const d of devs) {
          if (d.prio !== first.d && d.spanStart < ce && d.spanEnd > cs) {
            ok = false
            break
          }
        }
      }
      if (ok) out.push({ start: cs, hours: first.s.hours, value: first.s.value })
      else drop(cs, ce)
    } else if (policy === 'one') {
      if (sameKey) out.push({ start: cs, hours: first.s.hours, value: first.s.value })
      else greedyOne(items, i, j, out)
    } else if (ce - cs > DAY_MS) {
      // Badly misaligned bins chain into a cluster wider than a day: no sensible combined bin.
      if (requireCoverage) drop(cs, ce)
      else greedyOne(items, i, j, out)
    } else {
      let ok = true
      if (requireCoverage) {
        covered.fill(0)
        for (let k = i; k < j; k++) covered[items[k].d] += items[k].s.hours
        for (const d of devs) {
          const a = Math.max(d.spanStart, cs)
          const b = Math.min(d.spanEnd, ce)
          if (a < b && covered[d.prio] * HOUR_MS < b - a) {
            ok = false
            break
          }
        }
      }
      if (ok) {
        let value = 0
        for (let k = i; k < j; k++) value += items[k].s.value
        out.push({ start: cs, hours: (ce - cs) / HOUR_MS, value })
      } else drop(cs, ce)
    }
    i = j
  }
  return { bins: out, droppedHours, dropFrom, dropTo }
}

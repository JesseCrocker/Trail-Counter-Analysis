/**
 * Counter text-file parser (SPEC §2). OWNER: parser implementer.
 *
 * Pure and synchronous. Never matches banner/manufacturer lines by content —
 * unrecognised lines are ignored.
 */
import { factoryRawName, FACTORY_NAME, isFactoryCounterName, normalizeName } from '../names'
import { formatDateHuman, hourStart, isValidDate, makeMs, parts } from '../time'
import {
  DAY_MS,
  HOUR_MS,
  MIN_SANE_MS,
  type CounterLog,
  type IssueLevel,
  type Ms,
  type ParseIssue,
  type ParseIssueKind,
  type RawBin,
} from '../types'

export interface ParseResult {
  /** Kept logs (factory-default logs with no rows are dropped, SPEC §2.7). */
  logs: CounterLog[]
  /** File-level issues. */
  issues: ParseIssue[]
  /**
   * False when no logs and no data rows were found. A file whose only logs were dropped factory-default logs is
   * recognised (with no logs and no issues).
   */
  recognised: boolean
}

/* ------------------------------------------------------------------ */
/* Line patterns                                                       */
/* ------------------------------------------------------------------ */

/** Structural markers (SPEC §2.2). Matched by position/keyword only, never banner content. */
const RE_WRAP_OPEN = /^\s*>{6}/
const RE_WRAP_CLOSE = /<{6}\s*$/
const RE_LOG_START = /^\s*Counter log start\b/i
const RE_LOG_END = /^\s*Counter log end\b/i
const RE_SYSTEM_CHECK = /^\s*System check\b/i
const RE_END_OF_DATA = /^\s*END OF DATA\b/i
const RE_NO_DATA = /^\s*(?:-\s*)?no data collected\b|^\s*Did not reach START\b/i
/** Dock trailer: "Dock:" at line start, "Stored counter logs", "++ ENTER COMMAND". */
const RE_TRAILER = /^Dock:|^\s*Stored counter logs\b|^\s*\+\+\s*ENTER COMMAND/i

/** Header fields (SPEC §2.3). `*_LINE` detects the field; the value regexes are the anchored spec regexes. */
const RE_SERIAL_LINE = /^\s*\*Serial Number\b/i
const RE_SERIAL = /^\s*\*Serial Number\s*:\s*(\S.*?)\s*$/i
const RE_NAME_LINE = /^\s*\*Counter name\b/i
const RE_NAME = /^\s*\*Counter name\s*:(.*)$/i
const RE_MODE_LINE = /^\s*\*Mode\b/i
const RE_MODE = /^\s*\*Mode\s*:\s*(.*?)\s*$/i
const RE_STORED_LINE = /^\s*\*Stored records\b/i
const RE_STORED = /^\s*\*Stored records\s*:\s*(\d+)/i
const RE_SETS_LINE = /^\s*Sets:/i
const RE_START_LINE = /^\s*=START\b/i
const RE_START = /^\s*=START\s*\([^)]*\)\s*:\s*(\d{2})-(\d{2})-(\d{2}),\s*(\d{1,2}):(\d{2})/i
const RE_DOCK_LINE = /^\s*=DOCK TIME\b/i
const RE_DOCK = /^\s*=DOCK TIME\s*\([^)]*\)\s*:\s*(\d{2})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/i
const RE_CLOCK_LINE = /^\s*=TIME\b/i
const RE_CLOCK = /^\s*=TIME\s*\([^)]*\)\s*:\s*(\d{2})-(\d{2})-(\d{2}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?/i
const RE_PERIOD_LINE = /^\s*PERIOD\b/i
const RE_PERIOD = /^\s*PERIOD\b[^:]*:\s*(\d+)/i

/** Data rows (SPEC §2.4): yy-mm-dd,hh:mm[:ss][,count][,field4]. */
const RE_ROW = /^\s*(\d{2})-(\d{2})-(\d{2}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:,\s*(\d+))?\s*(?:,\s*(\d+))?\s*$/
/** Looks like the start of a data row but does not match RE_ROW (reported as unreadable). */
const RE_ROW_LIKE = /^\s*\d{2}-\d{2}-\d{2},/

const MINUTE_MS = 60_000
const CLOCK_OFFSET_LIMIT_MS = 15 * MINUTE_MS
const TIMESTAMP_FILL_LIMIT_DAYS = 400
const MISMATCH_LIMIT = 0.05

/* ------------------------------------------------------------------ */
/* Log builder (state collected while scanning lines)                  */
/* ------------------------------------------------------------------ */

interface RowRec {
  line: number
  yy: number
  mo: number
  d: number
  h: number
  mi: number
  s: number
  count: number | null
}

interface LogBuilder {
  firstLine: number
  lastLine: number
  sawLogStart: boolean
  headerSeen: boolean
  serial: string | null
  /** Normalised name from "*Counter name" (may be ""), null when the line is absent. */
  name: string | null
  nameLine: number | null
  mode: string | null
  storedRecords: number | null
  periodDeclared: number | null
  startSetting: Ms | null
  clockLine: number | null
  counterClock: Ms | null
  downloadStartedAt: Ms | null
  downloadedAt: Ms | null
  rows: RowRec[]
  /** Line numbers of row-like lines that could not be read. */
  malformed: number[]
  endOfData: boolean
  noData: boolean
  logEnd: boolean
}

function newBuilder(line: number): LogBuilder {
  return {
    firstLine: line,
    lastLine: line,
    sawLogStart: false,
    headerSeen: false,
    serial: null,
    name: null,
    nameLine: null,
    mode: null,
    storedRecords: null,
    periodDeclared: null,
    startSetting: null,
    clockLine: null,
    counterClock: null,
    downloadStartedAt: null,
    downloadedAt: null,
    rows: [],
    malformed: [],
    endOfData: false,
    noData: false,
    logEnd: false,
  }
}

/** The log has passed its data phase (SPEC §2.2). */
function pastData(b: LogBuilder): boolean {
  return b.rows.length > 0 || b.endOfData || b.noData || b.logEnd
}

/** Wrapper noise: no name, no serial, no rows and no "no data collected" (SPEC §2.2). */
function isNoise(b: LogBuilder): boolean {
  return !b.name && b.serial === null && b.rows.length === 0 && !b.noData
}

/** The "*Counter name" is the factory default (SPEC §2.7). */
function hasFactoryName(b: LogBuilder): boolean {
  return b.name !== null && isFactoryCounterName(b.name)
}

/**
 * Factory-default log with no rows physically present (no readable rows, no unreadable row-like lines), e.g. "no data
 * collected": dropped without a trace (SPEC §2.7).
 */
function isEmptyFactoryLog(b: LogBuilder): boolean {
  return hasFactoryName(b) && b.rows.length === 0 && b.malformed.length === 0
}

/* ------------------------------------------------------------------ */
/* Time helpers                                                        */
/* ------------------------------------------------------------------ */

/**
 * Dock / counter clock time from regex groups yy, mm, dd, hh, mm[, ss]. Returns null when not sane:
 * invalid date (incl. month 00) or year before 2005 (SPEC §2.3). Seconds are kept when present.
 */
function saneTime(m: RegExpExecArray | null): Ms | null {
  if (!m) return null
  const y = 2000 + Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const h = Number(m[4])
  const mi = Number(m[5])
  const s = m[6] === undefined ? 0 : Number(m[6])
  if (y < 2005 || !isValidDate(y, mo, d, h, mi) || s > 59) return null
  return Date.UTC(y, mo - 1, d, h, mi, s)
}

function isSane(t: Ms | null): t is Ms {
  return t !== null && t >= MIN_SANE_MS
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** "Jan 27, 2025 14:00" */
function when(t: Ms): string {
  const p = parts(t)
  return `${formatDateHuman(t)} ${pad2(p.hour)}:${pad2(p.minute)}`
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
}

function describePeriod(p: number): string {
  if (p === 0) return 'one row per detection (timestamps)'
  if (p === 1) return 'hourly'
  if (p === 24) return 'daily'
  return `every ${p} hours`
}

function isSupportedBinPeriod(p: number): boolean {
  return p >= 1 && p <= 24 && 24 % p === 0
}

/* ------------------------------------------------------------------ */
/* Issues                                                              */
/* ------------------------------------------------------------------ */

interface Occ {
  line: number
  t?: Ms
}

type TimedOcc = Occ & { t: Ms }

function issue(
  kind: ParseIssueKind,
  level: IssueLevel,
  message: string,
  logIndex: number | undefined,
  occ: Occ[] | number = 1,
): ParseIssue {
  const out: ParseIssue = { kind, level, message, count: typeof occ === 'number' ? occ : occ.length }
  if (logIndex !== undefined) out.logIndex = logIndex
  if (typeof occ !== 'number' && occ.length > 0) {
    let first = Infinity
    let last = -Infinity
    let from = Infinity
    let to = -Infinity
    for (const o of occ) {
      if (o.line < first) first = o.line
      if (o.line > last) last = o.line
      if (o.t !== undefined) {
        if (o.t < from) from = o.t
        if (o.t > to) to = o.t
      }
    }
    out.firstLine = first
    out.lastLine = last
    if (from !== Infinity) {
      out.from = from
      out.to = to
    }
  }
  return out
}

/** Issue tied to a single line. */
function lineIssue(kind: ParseIssueKind, level: IssueLevel, message: string, logIndex: number, line: number): ParseIssue {
  return { kind, level, message, logIndex, count: 1, firstLine: line, lastLine: line }
}

/* ------------------------------------------------------------------ */
/* Log finalisation                                                    */
/* ------------------------------------------------------------------ */

interface ValidRow {
  line: number
  /** Exact time as written (minutes and seconds kept). */
  t: Ms
  minute: number
  second: number
  count: number | null
}

function isQuarantined(t: Ms, downloadedAt: Ms | null): boolean {
  return t < MIN_SANE_MS || (downloadedAt !== null && t > downloadedAt + HOUR_MS)
}

/**
 * Infer a missing PERIOD from the most common gap between consecutive (distinct, sorted) rows:
 * 1 h → 1, 24 h → 24, another whole number of hours n with 24 % n === 0 → n, anything else → 0.
 */
function inferPeriod(valid: ValidRow[], downloadedAt: Ms | null): number {
  let times = valid.filter((r) => !isQuarantined(r.t, downloadedAt)).map((r) => r.t)
  if (new Set(times).size < 2) times = valid.map((r) => r.t)
  const sorted = [...new Set(times)].sort((a, b) => a - b)
  if (sorted.length < 2) {
    // Not enough rows to measure a gap: rows with a count look like bins, rows without like detections.
    return valid.every((r) => r.count !== null) ? 1 : 0
  }
  const freq = new Map<number, number>()
  for (let i = 1; i < sorted.length; i++) {
    const g = sorted[i] - sorted[i - 1]
    freq.set(g, (freq.get(g) ?? 0) + 1)
  }
  let best = -1
  let bestN = 0
  for (const [g, n] of freq) {
    if (n > bestN || (n === bestN && g < best)) {
      best = g
      bestN = n
    }
  }
  if (best % HOUR_MS === 0) {
    const h = best / HOUR_MS
    if (isSupportedBinPeriod(h)) return h
  }
  return 0
}

interface RowsOut {
  bins: RawBin[]
  quarantined: RawBin[]
  /** One entry per quarantined row (t = bin start, or detection time in timestamp mode). */
  quarantinedRows: Occ[]
}

/** Bin-mode rows (PERIOD 1, 24, or n with 24 % n === 0). */
function binRows(
  valid: ValidRow[],
  period: number,
  declared: boolean,
  downloadedAt: Ms | null,
  logIndex: number,
  issues: ParseIssue[],
  missingCount: Occ[],
): RowsOut {
  const floored: Occ[] = []
  const kept: (RawBin & { t: Ms })[] = []
  const quarantined: RawBin[] = []
  for (const r of valid) {
    if (r.count === null) {
      missingCount.push({ line: r.line })
      continue
    }
    const start = hourStart(r.t)
    if (r.minute !== 0 || r.second !== 0) floored.push({ line: r.line, t: r.t })
    if (isQuarantined(start, downloadedAt)) quarantined.push({ start, count: r.count, line: r.line })
    else kept.push({ start, count: r.count, line: r.line, t: r.t })
  }

  // Non-monotonic order → sort (stable, so the first occurrence in the file stays first).
  const unsorted: Occ[] = []
  for (let i = 1; i < kept.length; i++) {
    if (kept[i].start < kept[i - 1].start) unsorted.push({ line: kept[i].line, t: kept[i].start })
  }
  kept.sort((a, b) => a.start - b.start)
  quarantined.sort((a, b) => a.start - b.start)

  // Duplicate bin starts → keep the first.
  const dups: Occ[] = []
  const unique: (RawBin & { t: Ms })[] = []
  for (const b of kept) {
    if (unique.length > 0 && unique[unique.length - 1].start === b.start) dups.push({ line: b.line, t: b.start })
    else unique.push(b)
  }

  if (floored.length > 0) {
    issues.push(
      issue(
        'minutes-floored',
        'warning',
        `${plural(floored.length, 'row')} had a time that was not on the hour (for example ${when(floored[0].t!)}). ` +
          'Each was counted in the hour it falls in.',
        logIndex,
        floored,
      ),
    )
  }
  if (unsorted.length > 0) {
    issues.push(
      issue(
        'unsorted',
        'warning',
        `Rows in this log were not in time order (${plural(unsorted.length, 'row')} came before the row above it). ` +
          'They were sorted by time; no counts were changed.',
        logIndex,
        unsorted,
      ),
    )
  }
  if (dups.length > 0) {
    issues.push(
      issue(
        'duplicate-in-log',
        'warning',
        `${plural(dups.length, 'row')} repeated a time already listed earlier in this log. ` +
          'The first value for each time was kept and the repeats were ignored.',
        logIndex,
        dups,
      ),
    )
  }

  // PERIOD 24: a bin belongs to the date it starts on; flag starts that are not midnight.
  if (period === 24) {
    const notMidnight: Occ[] = unique.filter((b) => b.start % DAY_MS !== 0).map((b) => ({ line: b.line, t: b.start }))
    if (notMidnight.length > 0) {
      issues.push(
        issue(
          'daily-start-not-midnight',
          'warning',
          `${plural(notMidnight.length, 'daily row')} started at a time other than midnight ` +
            `(first: ${when(notMidnight[0].t!)}). Each daily total is counted on the date it starts.`,
          logIndex,
          notMidnight,
        ),
      )
    }
  }

  // Declared PERIOD check: >5% of gaps that are not whole multiples of the period.
  if (declared && unique.length > 1) {
    const step = period * HOUR_MS
    let off = 0
    const offOcc: Occ[] = []
    for (let i = 1; i < unique.length; i++) {
      const gap = unique[i].t - unique[i - 1].t
      if (gap % step !== 0) {
        off++
        offOcc.push({ line: unique[i].line, t: unique[i].t })
      }
    }
    const gaps = unique.length - 1
    if (off / gaps > MISMATCH_LIMIT) {
      const pct = Math.round((off / gaps) * 100)
      issues.push(
        issue(
          'period-mismatch',
          'warning',
          `The log says rows are ${describePeriod(period)}, but ${plural(off, 'gap')} of ${gaps.toLocaleString('en-US')} ` +
            `between rows (${pct}%) do not fit that. The rows were still read as ${describePeriod(period)}; ` +
            "check the counter's recording interval.",
          logIndex,
          offOcc,
        ),
      )
    }
  }

  return {
    bins: unique.map(({ start, count, line }) => ({ start, count, line })),
    quarantined,
    quarantinedRows: quarantined.map((q) => ({ line: q.line, t: q.start })),
  }
}

/** Timestamp mode (PERIOD 0, experimental): each row is one detection, binned into hours (SPEC §2.5). */
function timestampRows(
  b: LogBuilder,
  valid: ValidRow[],
  logIndex: number,
  issues: ParseIssue[],
): RowsOut {
  const countField: Occ[] = []
  const dets: ValidRow[] = []
  const quarantinedDets: ValidRow[] = []
  for (const r of valid) {
    if (r.count !== null && r.count !== 1) countField.push({ line: r.line, t: r.t })
    if (isQuarantined(r.t, b.downloadedAt)) quarantinedDets.push(r)
    else dets.push(r)
  }
  if (countField.length > 0) {
    issues.push(
      issue(
        'timestamp-count-field',
        'warning',
        `${plural(countField.length, 'timestamp row')} had a number after the time other than 1. ` +
          'Each row was counted as one detection and the number was ignored.',
        logIndex,
        countField,
      ),
    )
  }

  const unsorted: Occ[] = []
  for (let i = 1; i < dets.length; i++) {
    if (dets[i].t < dets[i - 1].t) unsorted.push({ line: dets[i].line, t: dets[i].t })
  }
  if (unsorted.length > 0) {
    issues.push(
      issue(
        'unsorted',
        'warning',
        `Rows in this log were not in time order (${plural(unsorted.length, 'row')} came before the row above it). ` +
          'They were sorted by time; no counts were changed.',
        logIndex,
        unsorted,
      ),
    )
  }
  const byTime = (x: ValidRow, y: ValidRow) => x.t - y.t || x.line - y.line
  dets.sort(byTime)
  quarantinedDets.sort(byTime)

  const quarantined = binDetections(quarantinedDets)
  const quarantinedRows = quarantinedDets.map((d) => ({ line: d.line, t: d.t }))
  if (dets.length === 0) return { bins: [], quarantined, quarantinedRows }

  const firstHour = hourStart(dets[0].t)
  const lastHour = hourStart(dets[dets.length - 1].t)
  const windowStart = isSane(b.startSetting) ? Math.max(hourStart(b.startSetting), firstHour) : firstHour
  const clock = b.counterClock
  const near = (ref: Ms | null) => clock !== null && ref !== null && Math.abs(clock - ref) <= DAY_MS
  const endFromClock = clock !== null && (near(b.downloadedAt) || near(b.downloadStartedAt))
  const windowEnd = endFromClock ? hourStart(clock) : lastHour + HOUR_MS

  const inside: ValidRow[] = []
  const outside: TimedOcc[] = []
  for (const d of dets) {
    if (d.t >= windowStart && d.t < windowEnd) inside.push(d)
    else outside.push({ line: d.line, t: d.t })
  }
  if (outside.length > 0) {
    issues.push(
      issue('timestamp-outside-window', 'warning', outsideWindowMessage(outside, windowStart, windowEnd, endFromClock), logIndex, outside),
    )
  }

  const detected = binDetections(inside)
  if (windowEnd <= windowStart) return { bins: [], quarantined, quarantinedRows }
  if (windowEnd - windowStart > TIMESTAMP_FILL_LIMIT_DAYS * DAY_MS) {
    issues.push(
      issue(
        'timestamp-window-too-long',
        'warning',
        `This log covers more than ${TIMESTAMP_FILL_LIMIT_DAYS} days, so hours with no detections were not filled in ` +
          'as zero. Only hours with detections are used; other hours are treated as missing, not zero.',
        logIndex,
      ),
    )
    return { bins: detected, quarantined, quarantinedRows }
  }
  const byHour = new Map(detected.map((x) => [x.start, x]))
  const bins: RawBin[] = []
  for (let h = windowStart; h < windowEnd; h += HOUR_MS) bins.push(byHour.get(h) ?? { start: h, count: 0, line: 0 })
  return { bins, quarantined, quarantinedRows }
}

/**
 * Why timestamp detections were left out (one grouped warning, SPEC §2.5), naming the real reason: before the start
 * time set on the counter, or in the last hour before the download, which is left out because it was still incomplete
 * (the window ends at the counter clock's hour), rather than a vague "outside the recording period".
 */
function outsideWindowMessage(outside: TimedOcc[], windowStart: Ms, windowEnd: Ms, endFromClock: boolean): string {
  const was = (n: number) => (n === 1 ? 'was' : 'were')
  if (windowEnd <= windowStart) {
    return `${plural(outside.length, 'detection')} ${was(outside.length)} not counted: this log's recording period has no complete hours.`
  }
  const before = outside.filter((o) => o.t < windowStart).length
  const afterOcc = outside.filter((o) => o.t >= windowEnd)
  const after = afterOcc.length
  const parts: string[] = []
  if (before > 0) {
    parts.push(
      `${plural(before, 'detection')} ${was(before)} recorded before the logging start time set on the counter ` +
        `(${when(windowStart)}) and ${was(before)} not counted.`,
    )
  }
  if (after > 0) {
    if (endFromClock && afterOcc.every((o) => o.t < windowEnd + HOUR_MS)) {
      parts.push(
        `${plural(after, 'detection')} ${was(after)} recorded in the last hour before the download (from ${when(windowEnd)}). ` +
          `That hour was still incomplete, so it is left out rather than counted short, and ${after === 1 ? 'this detection was' : 'these detections were'} not counted.`,
      )
    } else {
      parts.push(
        `${plural(after, 'detection')} ${was(after)} recorded after this log's recording period ended (${when(windowEnd)}) ` +
          `and ${was(after)} not counted.`,
      )
    }
  }
  return parts.join(' ')
}

/** Group sorted detections into hourly bins (line = earliest detection in the hour). */
function binDetections(sorted: ValidRow[]): RawBin[] {
  const out: RawBin[] = []
  for (const d of sorted) {
    const start = hourStart(d.t)
    const last = out[out.length - 1]
    if (last && last.start === start) last.count++
    else out.push({ start, count: 1, line: d.line })
  }
  return out
}

function finalize(b: LogBuilder, index: number, fileBase: string): CounterLog {
  const issues: ParseIssue[] = []
  const serial = b.serial

  // Name (SPEC §2.3). A factory-default name gets the serial so unconfigured counters stay apart (SPEC §2.7).
  let rawName: string
  let nameFromFile: boolean
  if (hasFactoryName(b)) {
    rawName = factoryRawName(serial)
    nameFromFile = true
    issues.push(
      lineIssue(
        'factory-name',
        'info',
        serial !== null
          ? `This counter still has its factory name ("${FACTORY_NAME}"), so its data is listed as "${rawName}" using ` +
              'its serial number. In Sites, rename it or combine it with the trail it was installed on.'
          : `This counter still has its factory name ("${FACTORY_NAME}") and no serial number, so its data is listed ` +
              `as "${rawName}". In Sites, rename it or combine it with the trail it was installed on.`,
        index,
        b.nameLine ?? b.firstLine,
      ),
    )
  } else if (b.name) {
    rawName = b.name
    nameFromFile = true
  } else {
    rawName = normalizeName(serial !== null ? `Unnamed ${serial}` : `${fileBase} #${index + 1}`)
    nameFromFile = false
    issues.push(
      lineIssue(
        'missing-name',
        'warning',
        `This counter log has no counter name, so it is shown as "${rawName}". You can rename or combine it under Sites.`,
        index,
        b.nameLine ?? b.firstLine,
      ),
    )
  }
  if (serial === null) {
    issues.push(
      lineIssue(
        'missing-serial',
        'warning',
        'This counter log has no serial number. Repeated downloads from this counter can only be matched by its site name.',
        index,
        b.firstLine,
      ),
    )
  }

  // Rows: calendar validity (SPEC §2.4).
  const invalidDate: Occ[] = []
  const valid: ValidRow[] = []
  for (const r of b.rows) {
    const y = 2000 + r.yy
    if (!isValidDate(y, r.mo, r.d, r.h, r.mi) || r.s > 59) {
      invalidDate.push({ line: r.line })
      continue
    }
    valid.push({ line: r.line, t: Date.UTC(y, r.mo - 1, r.d, r.h, r.mi, r.s), minute: r.mi, second: r.s, count: r.count })
  }

  // PERIOD (SPEC §2.5).
  let period: number
  let periodInferred = false
  if (b.periodDeclared !== null) {
    period = b.periodDeclared
  } else {
    period = inferPeriod(valid, b.downloadedAt)
    periodInferred = true
    if (b.rows.length > 0) {
      issues.push(
        issue(
          'missing-period',
          'warning',
          `The recording interval (PERIOD) is missing from this log. From the spacing of the rows it was read as ` +
            `${describePeriod(period)}. Check that this is right.`,
          index,
        ),
      )
    }
  }

  const timestampMode = period === 0
  const rejected = !timestampMode && !isSupportedBinPeriod(period)
  let bins: RawBin[] = []
  let quarantined: RawBin[] = []
  let quarantinedRows: Occ[] = []
  const missingCount: Occ[] = []

  if (rejected) {
    issues.push(
      issue(
        'unsupported-period',
        'error',
        `This log uses a recording interval of ${plural(period, 'hour')} (PERIOD ${period}), which does not divide a ` +
          `day evenly. The log was skipped: its ${plural(b.rows.length, 'row')} ${b.rows.length === 1 ? 'is' : 'are'} ` +
          'not used (treated as missing, not zero).',
        index,
      ),
    )
  } else if (timestampMode) {
    issues.push(
      issue(
        'timestamp-mode',
        'info',
        'This log records each detection with its own time. Timestamp files: support is new, check results. ' +
          'Detections are counted per hour, and hours with no detections inside the recording period count as zero.',
        index,
      ),
    )
    ;({ bins, quarantined, quarantinedRows } = timestampRows(b, valid, index, issues))
  } else {
    ;({ bins, quarantined, quarantinedRows } = binRows(
      valid,
      period,
      !periodInferred,
      b.downloadedAt,
      index,
      issues,
      missingCount,
    ))
  }

  if (!rejected) {
    const bad = b.malformed.length + invalidDate.length + missingCount.length
    if (bad > 0) {
      const reasons: string[] = []
      if (b.malformed.length > 0) reasons.push(`${b.malformed.length} not in the expected format`)
      if (invalidDate.length > 0) reasons.push(`${invalidDate.length} with an impossible date or time`)
      if (missingCount.length > 0) reasons.push(`${missingCount.length} without a count`)
      issues.push(
        issue(
          'invalid-row',
          'warning',
          `${plural(bad, 'row')} could not be read (${reasons.join(', ')}) and ${bad === 1 ? 'was' : 'were'} skipped. ` +
            'Those times are treated as missing, not zero.',
          index,
          [...b.malformed.map((line) => ({ line })), ...invalidDate, ...missingCount],
        ),
      )
    }

    if (quarantinedRows.length > 0) {
      const early = quarantinedRows.filter((q) => q.t! < MIN_SANE_MS).length
      const late = quarantinedRows.length - early
      const why: string[] = []
      if (early > 0) why.push(`${early} dated before 2005`)
      if (late > 0) why.push(`${late} dated after the counter was downloaded`)
      let from = Infinity
      let to = -Infinity
      for (const q of quarantinedRows) {
        from = Math.min(from, q.t!)
        to = Math.max(to, q.t!)
      }
      const range = from === to ? when(from) : `${when(from)} to ${when(to)}`
      issues.push(
        issue(
          'quarantined',
          'warning',
          `${plural(quarantinedRows.length, 'row')} had dates that cannot be right (${why.join(', ')}; ${range}), ` +
            "probably because the counter's clock was wrong when they were recorded. They are set aside and not used " +
            'in any analysis (treated as missing, not zero).',
          index,
          quarantinedRows,
        ),
      )
    }
  }

  // Counter clock checks (SPEC §2.6).
  if (b.clockLine !== null && b.counterClock === null) {
    issues.push(
      lineIssue(
        'clock-reset',
        'info',
        "The counter's clock did not show a real date when it was downloaded, so it looks like the clock was reset " +
          '(for example after a battery change). Rows with valid dates are still used.',
        index,
        b.clockLine,
      ),
    )
  } else if (b.counterClock !== null) {
    const ref = b.downloadStartedAt ?? b.downloadedAt
    if (ref !== null) {
      const offset = b.counterClock - ref
      if (Math.abs(offset) > CLOCK_OFFSET_LIMIT_MS) {
        const mins = Math.round(Math.abs(offset) / MINUTE_MS)
        issues.push(
          lineIssue(
            'clock-offset',
            'warning',
            `At download the counter's clock was ${plural(mins, 'minute')} ${offset > 0 ? 'ahead of' : 'behind'} the ` +
              "dock's clock. Times in this log may be off by about that much (clock drift or a daylight-saving " +
              'setting). Counts are not changed.',
            index,
            b.clockLine ?? b.firstLine,
          ),
        )
      }
    }
  }

  // Truncation check (SPEC §2.6). Unreadable row-like lines are still rows physically present in the file.
  const nRows = b.rows.length + b.malformed.length
  const truncation: string[] = []
  if (nRows > 0 && !b.endOfData) truncation.push('the end-of-data line is missing')
  if (
    b.storedRecords !== null &&
    b.storedRecords !== nRows + 2 &&
    !(nRows === 0 && (b.storedRecords === 0 || b.noData))
  ) {
    truncation.push(
      `the counter reported ${b.storedRecords} stored records, which means ${Math.max(0, b.storedRecords - 2)} data rows, ` +
        `but the file has ${nRows}`,
    )
  }
  if (truncation.length > 0) {
    issues.push(
      lineIssue(
        'possibly-truncated',
        'warning',
        `This log may be an incomplete download: ${truncation.join(', and ')}. Some data may be missing ` +
          '(treated as missing, not zero).',
        index,
        b.lastLine,
      ),
    )
  }

  if (nRows === 0) {
    issues.push(
      lineIssue(
        'empty-log',
        'info',
        b.noData
          ? 'This counter log has no data: the counter reported that no data was collected (it had not reached its start time).'
          : 'This counter log contains no data rows.',
        index,
        b.firstLine,
      ),
    )
  }

  return {
    index,
    rawName,
    nameFromFile,
    serial,
    mode: b.mode,
    storedRecords: b.storedRecords,
    period,
    periodInferred,
    binHours: timestampMode || rejected ? 1 : period,
    timestampMode,
    startSetting: b.startSetting,
    downloadStartedAt: b.downloadStartedAt,
    downloadedAt: b.downloadedAt,
    counterClockAtDownload: b.counterClock,
    noDataCollected: b.noData,
    bins: rejected ? [] : bins,
    quarantined: rejected ? [] : quarantined,
    rejected,
    issues,
  }
}

/** File name without directories and extension, for fallback names. */
function fileBaseName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? ''
  return normalizeName(base.replace(/\.[^.]*$/, '')) || normalizeName(base) || 'Counter file'
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

/**
 * Parse the full text of a counter download file.
 * @param text decoded file text (any line endings)
 * @param fileName used only for fallback counter names ("<file name without extension> #n")
 */
export function parseCounterText(text: string, fileName: string): ParseResult {
  const lines = text.split(/\r\n|\r|\n/)
  const fileBase = fileBaseName(fileName)
  const logs: CounterLog[] = []
  /** Factory-default logs with no rows: dropped, but they still make the file a counter file (SPEC §2.7). */
  let droppedFactoryLogs = 0
  let cur: LogBuilder | null = null

  const close = () => {
    if (cur && !isNoise(cur)) {
      // A dropped log takes no log index and leaves no issues.
      if (isEmptyFactoryLog(cur)) droppedFactoryLogs++
      else logs.push(finalize(cur, logs.length, fileBase))
    }
    cur = null
  }
  /** A log-opening marker: opens a log when none is open; closes and reopens if the open log is past its data. */
  const open = (line: number): LogBuilder => {
    if (cur && pastData(cur)) {
      cur.lastLine = line - 1 // this line already belongs to the next log
      close()
    }
    if (!cur) cur = newBuilder(line)
    return cur
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const ln = i + 1
    if (cur) cur.lastLine = ln

    if (RE_WRAP_OPEN.test(line)) {
      open(ln)
      continue
    }
    if (RE_WRAP_CLOSE.test(line)) {
      close()
      continue
    }
    if (RE_LOG_START.test(line)) {
      open(ln).sawLogStart = true
      continue
    }
    if (RE_LOG_END.test(line)) {
      if (cur) cur.logEnd = true
      close()
      continue
    }
    if (RE_TRAILER.test(line)) {
      if (cur) cur.lastLine = ln - 1
      close()
      continue
    }
    if (RE_SYSTEM_CHECK.test(line)) {
      open(ln)
      continue
    }

    const row = RE_ROW.exec(line)
    if (row) {
      if (!cur) cur = newBuilder(ln)
      cur.rows.push({
        line: ln,
        yy: Number(row[1]),
        mo: Number(row[2]),
        d: Number(row[3]),
        h: Number(row[4]),
        mi: Number(row[5]),
        s: row[6] === undefined ? 0 : Number(row[6]),
        count: row[7] === undefined ? null : Number(row[7]),
      })
      continue
    }
    if (RE_ROW_LIKE.test(line)) {
      if (cur) cur.malformed.push(ln)
      continue
    }
    if (RE_END_OF_DATA.test(line)) {
      if (cur) cur.endOfData = true
      continue
    }
    if (RE_NO_DATA.test(line)) {
      if (cur) cur.noData = true
      continue
    }
    if (RE_DOCK_LINE.test(line)) {
      if (cur) {
        const t = saneTime(RE_DOCK.exec(line))
        if (pastData(cur)) {
          if (t !== null) cur.downloadedAt = t
        } else if (!cur.sawLogStart && !cur.headerSeen) {
          if (t !== null) cur.downloadStartedAt = t
        }
      }
      continue
    }

    // Header fields. Within one log a repeated field replaces the earlier value.
    if (RE_SERIAL_LINE.test(line)) {
      const b = open(ln)
      b.headerSeen = true
      const m = RE_SERIAL.exec(line)
      if (m) b.serial = m[1]
      continue
    }
    if (RE_NAME_LINE.test(line)) {
      const b = open(ln)
      b.headerSeen = true
      const m = RE_NAME.exec(line)
      b.name = m ? normalizeName(m[1]) : ''
      b.nameLine = ln
      continue
    }
    if (RE_MODE_LINE.test(line)) {
      const b = open(ln)
      b.headerSeen = true
      const m = RE_MODE.exec(line)
      b.mode = m && m[1] !== '' ? m[1] : null
      continue
    }
    if (RE_STORED_LINE.test(line)) {
      const b = open(ln)
      b.headerSeen = true
      const m = RE_STORED.exec(line)
      if (m) b.storedRecords = Number(m[1])
      continue
    }
    if (RE_START_LINE.test(line)) {
      const b = open(ln)
      b.headerSeen = true
      const m = RE_START.exec(line)
      if (m) {
        const y = 2000 + Number(m[1])
        const [mo, d, h, mi] = [m[2], m[3], m[4], m[5]].map(Number)
        b.startSetting = isValidDate(y, mo, d, h, mi) ? makeMs(y, mo, d, h, mi) : null
      } else {
        b.startSetting = null
      }
      continue
    }
    if (RE_CLOCK_LINE.test(line)) {
      const b = open(ln)
      b.headerSeen = true
      b.clockLine = ln
      b.counterClock = saneTime(RE_CLOCK.exec(line))
      continue
    }
    if (RE_PERIOD_LINE.test(line)) {
      const b = open(ln)
      b.headerSeen = true
      const m = RE_PERIOD.exec(line)
      if (m) b.periodDeclared = Number(m[1])
      continue
    }
    if (RE_SETS_LINE.test(line)) {
      open(ln).headerSeen = true
      continue
    }
    // Anything else (banners, opaque strings, separators, menus) is ignored.
  }
  close()

  const recognised = logs.length > 0 || droppedFactoryLogs > 0
  const issues: ParseIssue[] = recognised
    ? []
    : [
        issue(
          'not-recognised',
          'error',
          'Not a recognised counter file: no counter logs or data rows were found in it. The file was not loaded.',
          undefined,
        ),
      ]
  return { logs, issues, recognised }
}

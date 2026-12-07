/**
 * Analyses A1–A9 for every scope (SPEC §6). OWNER: season/analysis implementer. Pure + synchronous.
 *
 * Implementation notes (interpretations of SPEC §6 that the contract leaves open):
 * - Days are numeric indices (ms / DAY_MS). Each site gets typed arrays over its own day range; hot loops never use
 *   string-keyed maps.
 * - A bin counts toward the date of its start (SPEC §2.5). Covered hours per day are capped at 24.
 * - Complete day: 24 covered hours (or a daily bin). Hour-of-day analyses (A1, A8) use "complete hourly days": days
 *   made of 24 hourly bins, so a day mixing hourly and multi-hour bins never biases an hour, and Σh A1 equals the
 *   A2 mean over the same days.
 * - Weekly and monthly rows are emitted only for periods with at least one day of data (missing is not zero).
 * - A site scope is emitted for every site that has kept or excluded bins. All-sites `sites` lists included sites
 *   that have kept bins.
 * - All sites, averages (SPEC §6.3): the choice between "common complete days" and the estimated
 *   "sum of site averages" is made per row: per weekday for A2 and A8, per week/month/season row, and once per table
 *   for A1 (all hours share the same common days). `n` is always the number of common complete days (so it can be
 *   < 3 on estimated rows, which carry `estimated: true`). The estimate is used only when the sites really cover
 *   different periods: n < 3 AND some active site has a complete day in the period that is not a common one. When
 *   every active site's complete days are exactly the common days (one active site, identical coverage, a short
 *   first or last week), the sum of site averages equals the common-day mean, so the exact common-day figure is
 *   reported (not flagged, and A2 keeps its median). When the estimate is needed but an active site has no complete
 *   day, the average is null and NOT flagged as estimated (nothing was estimated); the "left blank" note says why.
 * - All sites, like-for-like (A7): totals are sums of per-site like-for-like totals. Overlapping days and full-day
 *   equivalents count calendar slots overlapping in at least one site (a union), so the 28-day threshold means the
 *   same thing as for a single site and does not grow with the number of sites.
 * - All sites, daily rows: `hoursCovered` is covered site-hours (sum over active sites).
 */
import { removedSitesOf } from './config'
import { formatTotal } from './format'
import { compareNames } from './names'
import { dayPositions, monthOrder as seasonMonthOrder, periodNoun, seasonInfo, seasonKeyOf, seasonPositionKey, weekOf, type WeekRef } from './season'
import { makeMs, parts } from './time'
import {
  ALL_SITES,
  ALL_SITES_LABEL,
  DAY_MS,
  HOUR_MS,
  type AnalysisResult,
  type AvgMethod,
  type DailyRow,
  type DayOfWeekRow,
  type HeatCell,
  type HourOfDayRow,
  type MonthlyRow,
  type OutsideSeasonStat,
  type ProcessedData,
  type ProjectConfig,
  type ScopeAnalysis,
  type SeasonChangeRow,
  type SeasonConfig,
  type SeasonInfo,
  type SeasonSel,
  type SeasonStatus,
  type SeasonTotalRow,
  type SiteSeasonCoverage,
  type SiteSeries,
  type SiteTimeline,
  type TimelineDay,
  type WeeklyRow,
} from './types'

const NO_SEASON = -2147483648
/** Minimum number of common complete days for an All-sites average (SPEC §6.3). */
const MIN_COMMON_DAYS = 3
/** Like-for-like comparisons need this many overlapping full-day equivalents (SPEC §6.2 A7). */
export const LFL_MIN_FULL_DAYS = 28
const RAW_MIN_COVERAGE = 0.9
const RAW_MAX_COVERAGE_DIFF = 0.05
const EPS = 1e-9

/* ------------------------------------------------------------------ */
/* Per-site day grid                                                   */
/* ------------------------------------------------------------------ */

interface Grid {
  site: string
  series: SiteSeries
  /** First day index (days since 1970-01-01) of the arrays. */
  d0: number
  /** Number of days in the arrays. */
  n: number
  /** Covered hours per day, kept bins, capped at 24. */
  cov: Uint8Array
  /** Total users per day (bins assigned by start date). */
  val: Float64Array
  /** 1 when a non-hourly bin starts that day. */
  coarse: Uint8Array
  /** Number of hourly bins per day (0..24). */
  hcount: Uint8Array
  /** Hourly values at [day * 24 + hour] (hourly bins only). */
  hv: Float64Array
  /** 1 when an hourly bin exists at [day * 24 + hour]. */
  hh: Uint8Array
  exVal: Float64Array
  exH: Uint8Array
  excludedHours: number
  excludedValue: number
  /* In-season summaries */
  hasHourly: boolean
  hasCoarse: boolean
  firstDay: number | null
  lastDay: number | null
  seasonKeys: number[]
  outsideValue: number
  outsideBins: number
}

interface SeasonPeriods {
  info: SeasonInfo
  days: Int32Array
  weeks: { ref: WeekRef; days: Int32Array }[]
  months: { month: number; order: number; days: Int32Array }[]
}

interface Ctx {
  s: SeasonConfig
  gMin: number
  gMax: number
  /** Season key per day over [gMin, gMax]; NO_SEASON when outside every window. */
  seasonOf: Int32Array
  periods: Map<number, SeasonPeriods>
  /** Concatenated window days of every season with data. */
  allDays: Int32Array
  positionKeys: (string | undefined)[]
  pairCache: Map<number, AlignedPairs | null>
  /** Latest in-season data day over the whole dataset (drives the "in progress" status). */
  globalLastDay: number | null
}

interface AlignedPairs {
  prev: Int32Array
  cur: Int32Array
  /** Leap-year template index (0..365) of the shared (month, day). */
  pos: Int32Array
}

function dayIndex(ms: number): number {
  return Math.floor(ms / DAY_MS)
}

/** Weekday with Monday = 0 for a day index (day 0 = Thursday 1970-01-01). */
function weekdayOfIndex(d: number): number {
  return (((d + 3) % 7) + 7) % 7
}

function emptyGrid(series: SiteSeries): Grid {
  return {
    site: series.site,
    series,
    d0: 0,
    n: 0,
    cov: new Uint8Array(0),
    val: new Float64Array(0),
    coarse: new Uint8Array(0),
    hcount: new Uint8Array(0),
    hv: new Float64Array(0),
    hh: new Uint8Array(0),
    exVal: new Float64Array(0),
    exH: new Uint8Array(0),
    excludedHours: 0,
    excludedValue: 0,
    hasHourly: false,
    hasCoarse: false,
    firstDay: null,
    lastDay: null,
    seasonKeys: [],
    outsideValue: 0,
    outsideBins: 0,
  }
}

function binRange(series: SiteSeries): { lo: number; hi: number } | null {
  let lo = Infinity
  let hi = -Infinity
  for (const list of [series.bins, series.excluded]) {
    for (let k = 0; k < list.length; k++) {
      const s = list[k].start
      if (s < lo) lo = s
      if (s > hi) hi = s
    }
  }
  if (lo === Infinity) return null
  return { lo: dayIndex(lo), hi: dayIndex(hi) }
}

function buildGrid(series: SiteSeries, ctx: Ctx): Grid {
  const g = emptyGrid(series)
  const r = binRange(series)
  if (!r) return g
  const d0 = r.lo
  const n = r.hi - r.lo + 1
  g.d0 = d0
  g.n = n
  const cov = (g.cov = new Uint8Array(n))
  const val = (g.val = new Float64Array(n))
  const coarse = (g.coarse = new Uint8Array(n))
  const hcount = (g.hcount = new Uint8Array(n))
  const hv = (g.hv = new Float64Array(n * 24))
  const hh = (g.hh = new Uint8Array(n * 24))
  const exVal = (g.exVal = new Float64Array(n))
  const exH = (g.exH = new Uint8Array(n))
  const seasonOf = ctx.seasonOf
  const gMin = ctx.gMin

  const bins = series.bins
  let outsideValue = 0
  let outsideBins = 0
  for (let k = 0; k < bins.length; k++) {
    const b = bins[k]
    const start = b.start
    const d = Math.floor(start / DAY_MS)
    const i = d - d0
    const v = b.value
    const hours = b.hours
    if (seasonOf[d - gMin] === NO_SEASON) {
      outsideValue += v
      outsideBins++
    }
    val[i] += v
    const c = cov[i] + hours
    cov[i] = c > 24 ? 24 : c
    if (hours === 1) {
      const j = i * 24 + Math.floor((start - d * DAY_MS) / HOUR_MS)
      if (hh[j] === 0) {
        hh[j] = 1
        hcount[i]++
      }
      hv[j] += v
    } else {
      coarse[i] = 1
    }
  }
  g.outsideValue = outsideValue
  g.outsideBins = outsideBins

  const ex = series.excluded
  for (let k = 0; k < ex.length; k++) {
    const b = ex[k]
    const i = Math.floor(b.start / DAY_MS) - d0
    exVal[i] += b.value
    const c = exH[i] + b.hours
    exH[i] = c > 24 ? 24 : c
    g.excludedHours += b.hours
    g.excludedValue += b.value
  }

  const keys = new Set<number>()
  for (let i = 0; i < n; i++) {
    if (cov[i] === 0) continue
    const sk = seasonOf[d0 + i - gMin]
    if (sk === NO_SEASON) continue
    keys.add(sk)
    const d = d0 + i
    if (g.firstDay === null) g.firstDay = d
    g.lastDay = d
    if (hcount[i] > 0) g.hasHourly = true
    if (coarse[i]) g.hasCoarse = true
  }
  g.seasonKeys = [...keys].sort((a, b) => a - b)
  return g
}

/* ------------------------------------------------------------------ */
/* Season periods                                                      */
/* ------------------------------------------------------------------ */

function buildPeriods(key: number, s: SeasonConfig, order: number[]): SeasonPeriods {
  const info = seasonInfo(key, s)
  const first = dayIndex(info.start)
  const days = new Int32Array(info.days)
  for (let i = 0; i < info.days; i++) days[i] = first + i
  const weekMap = new Map<number, { ref: WeekRef; days: number[] }>()
  // Months are runs of consecutive days in one calendar month, in window order. A window that starts and ends in the
  // same month (e.g. Jul 15 – Jul 14) has two runs of that month, kept apart as two rows (SPEC A5: season order).
  const monthRuns: { month: number; order: number; days: number[] }[] = []
  let nextOrder = 0
  for (let i = 0; i < days.length; i++) {
    const ms = days[i] * DAY_MS
    const ref = weekOf(ms, key, s)
    let w = weekMap.get(ref.order)
    if (!w) {
      w = { ref, days: [] }
      weekMap.set(ref.order, w)
    }
    w.days.push(days[i])
    const m = parts(ms).month
    let run = monthRuns[monthRuns.length - 1]
    if (!run || run.month !== m) {
      // The run's slot in the season's month order: the next slot holding this month.
      let o = order.indexOf(m, nextOrder)
      if (o < 0) o = order.indexOf(m)
      run = { month: m, order: o, days: [] }
      monthRuns.push(run)
      if (o >= 0) nextOrder = o + 1
    }
    run.days.push(days[i])
  }
  const weeks = [...weekMap.values()]
    .sort((a, b) => a.ref.order - b.ref.order)
    .map((w) => ({ ref: w.ref, days: Int32Array.from(w.days) }))
  const months = monthRuns.map((r) => ({ month: r.month, order: r.order, days: Int32Array.from(r.days) })).sort((a, b) => a.order - b.order)
  return { info, days, weeks, months }
}

const TEMPLATE_START: number[] = (() => {
  const dim = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  const out: number[] = [0]
  for (let m = 0; m < 12; m++) out.push(out[m] + dim[m])
  return out
})()

/** Days of `key - 1` aligned by (month, day) with days of `key`, Feb 29 excluded (SPEC A7). */
function alignedPairs(key: number, ctx: Ctx): AlignedPairs | null {
  if (ctx.pairCache.has(key)) return ctx.pairCache.get(key) ?? null
  const prevP = ctx.periods.get(key - 1)
  if (!prevP || !ctx.periods.has(key)) {
    ctx.pairCache.set(key, null)
    return null
  }
  const prev: number[] = []
  const cur: number[] = []
  const pos: number[] = []
  for (let i = 0; i < prevP.days.length; i++) {
    const dp = prevP.days[i]
    const p = parts(dp * DAY_MS)
    if (p.month === 2 && p.day === 29) continue
    const dcMs = makeMs(p.year + 1, p.month, p.day)
    if (seasonKeyOf(dcMs, ctx.s) !== key) continue
    prev.push(dp)
    cur.push(dayIndex(dcMs))
    pos.push(TEMPLATE_START[p.month - 1] + p.day - 1)
  }
  const res = { prev: Int32Array.from(prev), cur: Int32Array.from(cur), pos: Int32Array.from(pos) }
  ctx.pairCache.set(key, res)
  return res
}

function positionKeyOf(d: number, ctx: Ctx): string {
  const idx = d - ctx.gMin
  const cached = ctx.positionKeys[idx]
  if (cached !== undefined) return cached
  const key = seasonPositionKey(d * DAY_MS, ctx.s)
  ctx.positionKeys[idx] = key
  return key
}

/* ------------------------------------------------------------------ */
/* Period statistics (weeks, months, seasons)                          */
/* ------------------------------------------------------------------ */

interface PStats {
  value: number
  hoursCovered: number
  daysInWindow: number
  daysWithData: number
  completeDays: number
  sitesActive: number
  sitesComplete: number
  partial: boolean
  avg: number | null
  method: AvgMethod
  coverage: number
  /** Per grid (same order as input): covered hours, complete days, days with data. */
  siteCov: Float64Array
  siteComplete: Int32Array
  siteDaysWithData: Int32Array
}

interface ScopeFlags {
  estimated: boolean
  nullFallback: boolean
}

function periodStats(P: Int32Array, grids: Grid[], isAll: boolean, flags?: ScopeFlags): PStats {
  const G = grids.length
  const sVal = new Float64Array(G)
  const sCov = new Float64Array(G)
  const sComp = new Int32Array(G)
  const sCompSum = new Float64Array(G)
  const sDays = new Int32Array(G)
  for (let gi = 0; gi < G; gi++) {
    const g = grids[gi]
    const { cov, val, d0, n } = g
    let v = 0
    let c = 0
    let comp = 0
    let compSum = 0
    let dwd = 0
    for (let k = 0; k < P.length; k++) {
      const i = P[k] - d0
      if (i < 0 || i >= n) continue
      const h = cov[i]
      if (h === 0) continue
      dwd++
      v += val[i]
      c += h
      if (h >= 24) {
        comp++
        compSum += val[i]
      }
    }
    sVal[gi] = v
    sCov[gi] = c
    sComp[gi] = comp
    sCompSum[gi] = compSum
    sDays[gi] = dwd
  }
  const active: Grid[] = []
  let value = 0
  let hoursCovered = 0
  let sitesComplete = 0
  for (let gi = 0; gi < G; gi++) {
    if (sCov[gi] > 0) {
      active.push(grids[gi])
      value += sVal[gi]
      hoursCovered += sCov[gi]
      if (sComp[gi] === P.length) sitesComplete++
    }
  }
  const daysInWindow = P.length
  const base = {
    value,
    hoursCovered,
    daysInWindow,
    sitesActive: active.length,
    sitesComplete,
    siteCov: sCov,
    siteComplete: sComp,
    siteDaysWithData: sDays,
  }
  if (!isAll) {
    const comp = G > 0 ? sComp[0] : 0
    return {
      ...base,
      daysWithData: G > 0 ? sDays[0] : 0,
      completeDays: comp,
      partial: comp < daysInWindow,
      avg: comp > 0 ? sCompSum[0] / comp : null,
      method: 'direct',
      coverage: daysInWindow > 0 ? hoursCovered / (24 * daysInWindow) : 0,
    }
  }
  // All sites: days with any data, common complete days.
  let daysWithData = 0
  let common = 0
  let commonSum = 0
  if (active.length > 0) {
    for (let k = 0; k < P.length; k++) {
      const d = P[k]
      let any = false
      let all = true
      let sum = 0
      for (let a = 0; a < active.length; a++) {
        const g = active[a]
        const i = d - g.d0
        const h = i >= 0 && i < g.n ? g.cov[i] : 0
        if (h > 0) any = true
        if (h < 24) all = false
        else sum += g.val[i]
      }
      if (any) daysWithData++
      if (all) {
        common++
        commonSum += sum
      }
    }
  }
  let avg: number | null = null
  let method: AvgMethod = 'common-days'
  if (active.length > 0) {
    // Common days are complete at every active site, so a site with more complete days than `common` has full data
    // on days the others don't: only then do the sites cover different periods and is an estimate needed.
    let differs = false
    if (active.length > 1 && common < MIN_COMMON_DAYS) {
      for (let gi = 0; gi < G; gi++) if (sCov[gi] > 0 && sComp[gi] > common) differs = true
    }
    if (!differs) {
      avg = common > 0 ? commonSum / common : null
    } else {
      let ok = true
      let sum = 0
      for (let gi = 0; gi < G; gi++) {
        if (sCov[gi] === 0) continue
        if (sComp[gi] === 0) {
          ok = false
          break
        }
        sum += sCompSum[gi] / sComp[gi]
      }
      if (ok) {
        avg = sum
        method = 'sum-of-site-averages'
        if (flags) flags.estimated = true
      } else if (flags) {
        flags.nullFallback = true
      }
    }
  }
  return {
    ...base,
    daysWithData,
    completeDays: common,
    partial: sitesComplete < active.length,
    avg,
    method,
    coverage: active.length > 0 && daysInWindow > 0 ? hoursCovered / (active.length * 24 * daysInWindow) : 0,
  }
}

/* ------------------------------------------------------------------ */
/* A1 / A2 / A8 tables                                                 */
/* ------------------------------------------------------------------ */

interface Tables {
  hod: { rows: HourOfDayRow[]; method: AvgMethod }
  dow: { rows: DayOfWeekRow[]; method: AvgMethod }
  heat: { cells: HeatCell[]; method: AvgMethod }
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const a = [...values].sort((x, y) => x - y)
  const m = a.length >> 1
  return a.length % 2 === 1 ? a[m] : (a[m - 1] + a[m]) / 2
}

function tables(P: Int32Array, grids: Grid[], isAll: boolean, flags: ScopeFlags): Tables {
  const G = grids.length
  const dowTotal = new Float64Array(7)
  const hodTotal = new Float64Array(24)
  const hodBins = new Int32Array(24)
  const sActive = new Uint8Array(G)
  const sHourly = new Uint8Array(G)
  // Per site, complete days by weekday (A2 fallback).
  const sCompN = new Int32Array(G * 7)
  const sCompSum = new Float64Array(G * 7)
  // Per site, complete hourly days (A1/A8 fallback).
  const sHN = new Int32Array(G)
  const sHSum = new Float64Array(G * 24)
  const sHWN = new Int32Array(G * 7)
  const sHWSum = new Float64Array(G * 168)

  for (let gi = 0; gi < G; gi++) {
    const g = grids[gi]
    const { cov, val, hcount, hv, hh, d0, n } = g
    for (let k = 0; k < P.length; k++) {
      const d = P[k]
      const i = d - d0
      if (i < 0 || i >= n) continue
      const c = cov[i]
      if (c === 0) continue
      sActive[gi] = 1
      const w = weekdayOfIndex(d)
      const v = val[i]
      dowTotal[w] += v
      if (c >= 24) {
        sCompN[gi * 7 + w]++
        sCompSum[gi * 7 + w] += v
      }
      const hc = hcount[i]
      if (hc === 0) continue
      sHourly[gi] = 1
      const base = i * 24
      for (let h = 0; h < 24; h++) {
        if (hh[base + h]) {
          hodTotal[h] += hv[base + h]
          hodBins[h]++
        }
      }
      if (hc === 24) {
        sHN[gi]++
        sHWN[gi * 7 + w]++
        const sb = gi * 24
        const wb = gi * 168 + w * 24
        for (let h = 0; h < 24; h++) {
          const x = hv[base + h]
          sHSum[sb + h] += x
          sHWSum[wb + h] += x
        }
      }
    }
  }

  const active: number[] = []
  const part: number[] = []
  for (let gi = 0; gi < G; gi++) {
    if (sActive[gi]) active.push(gi)
    if (sActive[gi] && sHourly[gi]) part.push(gi)
  }

  // Day pass: distinct days with data, common complete days, common complete hourly days.
  const dowDays = new Int32Array(7)
  const comVals: number[][] = [[], [], [], [], [], [], []]
  let cHN = 0
  const cHWN = new Int32Array(7)
  const cHSum = new Float64Array(24)
  const cHWSum = new Float64Array(168)
  if (active.length > 0) {
    const tmp = new Float64Array(24)
    for (let k = 0; k < P.length; k++) {
      const d = P[k]
      const w = weekdayOfIndex(d)
      let any = false
      let all = true
      let sum = 0
      for (let a = 0; a < active.length; a++) {
        const g = grids[active[a]]
        const i = d - g.d0
        const c = i >= 0 && i < g.n ? g.cov[i] : 0
        if (c > 0) any = true
        if (c < 24) all = false
        else sum += g.val[i]
      }
      if (any) dowDays[w]++
      if (all) comVals[w].push(sum)
      if (part.length === 0) continue
      let allH = true
      tmp.fill(0)
      for (let a = 0; a < part.length; a++) {
        const g = grids[part[a]]
        const i = d - g.d0
        if (i < 0 || i >= g.n || g.hcount[i] !== 24) {
          allH = false
          break
        }
        const base = i * 24
        for (let h = 0; h < 24; h++) tmp[h] += g.hv[base + h]
      }
      if (allH) {
        cHN++
        cHWN[w]++
        for (let h = 0; h < 24; h++) {
          cHSum[h] += tmp[h]
          cHWSum[w * 24 + h] += tmp[h]
        }
      }
    }
  }

  /*
   * A2 — the common-days vs fallback choice is made per weekday (SPEC §6.3: "if n < 3"), n = common complete days.
   * The fallback is needed only when some active site has a complete day on that weekday that is not a common one.
   */
  const canCombine = isAll && active.length > 1
  let dowEstimated = false
  const dowRows: DayOfWeekRow[] = []
  for (let w = 0; w < 7; w++) {
    let avg: number | null = null
    let med: number | null = null
    const vals = comVals[w]
    const n = vals.length
    let fallback = false
    if (canCombine && n < MIN_COMMON_DAYS) for (const gi of active) if (sCompN[gi * 7 + w] > n) fallback = true
    let estimated = false
    if (fallback) {
      let ok = true
      let sum = 0
      for (const gi of active) {
        const cn = sCompN[gi * 7 + w]
        if (cn === 0) ok = false
        else sum += sCompSum[gi * 7 + w] / cn
      }
      if (ok) {
        avg = sum
        estimated = true
        dowEstimated = true
      } else {
        flags.nullFallback = true
      }
    } else if (n > 0) {
      let s = 0
      for (const x of vals) s += x
      avg = s / n
      med = median(vals)
    }
    const row: DayOfWeekRow = { weekday: w, avg, median: med, n, total: dowTotal[w], daysWithData: dowDays[w] }
    if (estimated) row.estimated = true
    dowRows.push(row)
  }
  const dowMethod: AvgMethod = !isAll ? 'direct' : dowEstimated ? 'sum-of-site-averages' : 'common-days'
  if (dowEstimated) flags.estimated = true

  /* A1 — one decision per table (every hour shares the same common complete hourly days); n = common days. */
  const canCombineH = isAll && part.length > 1
  const hodRows: HourOfDayRow[] = []
  let hodFallback = false
  if (canCombineH && cHN < MIN_COMMON_DAYS) for (const gi of part) if (sHN[gi] > cHN) hodFallback = true
  let hodEstimated = false
  if (hodFallback) {
    let ok = true
    for (const gi of part) if (sHN[gi] === 0) ok = false
    if (ok) {
      hodEstimated = true
      flags.estimated = true
    } else {
      flags.nullFallback = true
    }
    for (let h = 0; h < 24; h++) {
      let sum = 0
      if (ok) for (const gi of part) sum += sHSum[gi * 24 + h] / sHN[gi]
      const row: HourOfDayRow = { hour: h, avg: ok ? sum : null, n: cHN, total: hodTotal[h], bins: hodBins[h] }
      if (ok) row.estimated = true
      hodRows.push(row)
    }
  } else {
    for (let h = 0; h < 24; h++) {
      hodRows.push({ hour: h, avg: cHN > 0 ? cHSum[h] / cHN : null, n: cHN, total: hodTotal[h], bins: hodBins[h] })
    }
  }
  const hourMethod: AvgMethod = !isAll ? 'direct' : hodEstimated ? 'sum-of-site-averages' : 'common-days'

  /* A8 — decided per weekday (cells of one weekday share the same common days); n = common days. */
  const cells: HeatCell[] = []
  let heatEstimated = false
  for (let w = 0; w < 7; w++) {
    const nW = cHWN[w]
    let fallback = false
    if (canCombineH && nW < MIN_COMMON_DAYS) for (const gi of part) if (sHWN[gi * 7 + w] > nW) fallback = true
    if (fallback) {
      let okW = true
      for (const gi of part) if (sHWN[gi * 7 + w] === 0) okW = false
      if (okW) heatEstimated = true
      else flags.nullFallback = true
      for (let h = 0; h < 24; h++) {
        if (!okW) {
          cells.push({ weekday: w, hour: h, avg: null, n: nW })
          continue
        }
        let sum = 0
        for (const gi of part) sum += sHWSum[gi * 168 + w * 24 + h] / sHWN[gi * 7 + w]
        cells.push({ weekday: w, hour: h, avg: sum, n: nW, estimated: true })
      }
    } else {
      for (let h = 0; h < 24; h++) {
        cells.push({ weekday: w, hour: h, avg: nW > 0 ? cHWSum[w * 24 + h] / nW : null, n: nW })
      }
    }
  }
  if (heatEstimated) flags.estimated = true
  const heatMethod: AvgMethod = !isAll ? 'direct' : heatEstimated ? 'sum-of-site-averages' : 'common-days'

  return {
    hod: { rows: hodRows, method: hourMethod },
    dow: { rows: dowRows, method: dowMethod },
    heat: { cells, method: heatMethod },
  }
}

/* ------------------------------------------------------------------ */
/* Like-for-like (A7)                                                  */
/* ------------------------------------------------------------------ */

interface SiteLfl {
  prev: number
  cur: number
  hours: number
  days: number
}

function siteLfl(g: Grid, pairs: AlignedPairs, union: Uint8Array | null, unionDays: Uint8Array | null): SiteLfl {
  const res: SiteLfl = { prev: 0, cur: 0, hours: 0, days: 0 }
  const { cov, val, coarse, hh, hv, d0, n } = g
  for (let j = 0; j < pairs.prev.length; j++) {
    const ip = pairs.prev[j] - d0
    const ic = pairs.cur[j] - d0
    if (ip < 0 || ip >= n || ic < 0 || ic >= n) continue
    const cp = cov[ip]
    const cc = cov[ic]
    if (cp === 0 || cc === 0) continue
    const pos = pairs.pos[j]
    if (coarse[ip] || coarse[ic]) {
      // Day-level slot: both days must be complete.
      if (cp >= 24 && cc >= 24) {
        res.prev += val[ip]
        res.cur += val[ic]
        res.hours += 24
        res.days++
        if (union && unionDays) {
          unionDays[pos] = 1
          union.fill(1, pos * 24, pos * 24 + 24)
        }
      }
      continue
    }
    const bp = ip * 24
    const bc = ic * 24
    let cnt = 0
    for (let h = 0; h < 24; h++) {
      if (hh[bp + h] && hh[bc + h]) {
        res.prev += hv[bp + h]
        res.cur += hv[bc + h]
        cnt++
        if (union) union[pos * 24 + h] = 1
      }
    }
    if (cnt > 0) {
      res.hours += cnt
      res.days++
      if (unionDays) unionDays[pos] = 1
    }
  }
  return res
}

/* ------------------------------------------------------------------ */
/* Scope analysis                                                      */
/* ------------------------------------------------------------------ */

function emptyTables(isAll: boolean): Tables {
  return tables(new Int32Array(0), [], isAll, { estimated: false, nullFallback: false })
}

function seasonStatus(info: SeasonInfo, coverage: number, lastDay: number | null): SeasonStatus {
  const lastWindowDay = dayIndex(info.endExclusive) - 1
  if (lastDay === null || lastWindowDay > lastDay) return 'in-progress'
  if (coverage < RAW_MIN_COVERAGE - EPS) return 'partial'
  return 'complete'
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names.join('')
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

interface ScopeInput {
  scope: string
  label: string
  isAll: boolean
  grids: Grid[]
  /** All grids (for notes about excluded sites). */
  allGrids: Grid[]
  /** Sites the user removed from the results (with data in the loaded files), for the All-sites notes. */
  removedSites: string[]
}

function analyzeScope(input: ScopeInput, ctx: Ctx, seasonNoun: string): ScopeAnalysis {
  const { grids, isAll } = input
  const flags: ScopeFlags = { estimated: false, nullFallback: false }
  const keySet = new Set<number>()
  let firstDay: number | null = null
  let lastDay: number | null = null
  let hasHourly = false
  for (const g of grids) {
    for (const k of g.seasonKeys) keySet.add(k)
    if (g.firstDay !== null && (firstDay === null || g.firstDay < firstDay)) firstDay = g.firstDay
    if (g.lastDay !== null && (lastDay === null || g.lastDay > lastDay)) lastDay = g.lastDay
    if (g.hasHourly) hasHourly = true
  }
  const seasonKeys = [...keySet].sort((a, b) => a - b)
  const sitesWithoutHourly = isAll ? grids.filter((g) => g.seasonKeys.length > 0 && !g.hasHourly).map((g) => g.site) : []

  /* A1 / A2 / A8 */
  const hourOfDay: ScopeAnalysis['hourOfDay'] = {}
  const dayOfWeek: ScopeAnalysis['dayOfWeek'] = {}
  const heatmap: ScopeAnalysis['heatmap'] = {}
  const sels: { sel: SeasonSel; P: Int32Array }[] = [{ sel: 'all', P: ctx.allDays }]
  for (const k of seasonKeys) sels.push({ sel: String(k), P: ctx.periods.get(k)!.days })
  for (const { sel, P } of sels) {
    const t = grids.length > 0 ? tables(P, grids, isAll, flags) : emptyTables(isAll)
    hourOfDay[sel] = t.hod
    dayOfWeek[sel] = t.dow
    heatmap[sel] = t.heat
  }

  /* A3 daily */
  const daily: DailyRow[] = []
  if (firstDay !== null && lastDay !== null) {
    for (let d = firstDay; d <= lastDay; d++) {
      const sk = ctx.seasonOf[d - ctx.gMin]
      if (sk === NO_SEASON) continue
      let value = 0
      let hours = 0
      let act = 0
      let comp = 0
      for (const g of grids) {
        const i = d - g.d0
        if (i < 0 || i >= g.n) continue
        const c = g.cov[i]
        if (c === 0) continue
        act++
        value += g.val[i]
        hours += c
        if (c >= 24) comp++
      }
      if (act === 0) continue
      const row: DailyRow = {
        date: d * DAY_MS,
        seasonKey: sk,
        position: positionKeyOf(d, ctx),
        value,
        hoursCovered: hours,
        complete: comp === act,
      }
      if (isAll) {
        row.sitesActive = act
        row.sitesComplete = comp
      }
      daily.push(row)
    }
  }

  /* A4 weekly, A5 monthly, A6 season totals */
  const weekly: WeeklyRow[] = []
  const monthly: MonthlyRow[] = []
  const seasonTotals: SeasonTotalRow[] = []
  const totalsByKey = new Map<number, SeasonTotalRow>()
  const siteSeason = new Map<number, PStats>()
  const allSite = (st: PStats) =>
    isAll ? { sitesActive: st.sitesActive, sitesComplete: st.sitesComplete } : {}
  for (const k of seasonKeys) {
    const per = ctx.periods.get(k)!
    for (const w of per.weeks) {
      const st = periodStats(w.days, grids, isAll, flags)
      if (st.daysWithData === 0) continue
      weekly.push({
        seasonKey: k,
        week: w.ref.week,
        weekYear: w.ref.weekYear,
        start: w.ref.start,
        end: w.ref.end,
        order: w.ref.order,
        value: st.value,
        avgPerCompleteDay: st.avg,
        avgMethod: st.method,
        daysInWindow: st.daysInWindow,
        daysWithData: st.daysWithData,
        completeDays: st.completeDays,
        partial: st.partial,
        ...allSite(st),
      })
    }
    for (const m of per.months) {
      const st = periodStats(m.days, grids, isAll, flags)
      if (st.daysWithData === 0) continue
      monthly.push({
        seasonKey: k,
        month: m.month,
        order: m.order,
        value: st.value,
        avgPerCompleteDay: st.avg,
        avgMethod: st.method,
        daysInWindow: st.daysInWindow,
        daysWithData: st.daysWithData,
        completeDays: st.completeDays,
        partial: st.partial,
        ...allSite(st),
      })
    }
    const st = periodStats(per.days, grids, isAll, flags)
    siteSeason.set(k, st)
    const row: SeasonTotalRow = {
      seasonKey: k,
      label: per.info.label,
      // "In progress" = the season is still being collected for the dataset as a whole (a site that stopped
      // recording mid-season shows "partial" instead of staying "in progress" forever).
      status: seasonStatus(per.info, st.coverage, ctx.globalLastDay),
      total: st.value,
      hoursCovered: st.hoursCovered,
      coverage: st.coverage,
      avgPerCompleteDay: st.avg,
      avgMethod: st.method,
      daysInWindow: st.daysInWindow,
      daysWithData: st.daysWithData,
      completeDays: st.completeDays,
      partial: st.partial,
      ...allSite(st),
    }
    seasonTotals.push(row)
    totalsByKey.set(k, row)
  }

  /* A7 season change */
  const seasonChange: SeasonChangeRow[] = []
  for (const k of seasonKeys) {
    const prevRow = totalsByKey.get(k - 1)
    const curRow = totalsByKey.get(k)
    if (!prevRow || !curRow) continue
    const pairs = alignedPairs(k, ctx)
    let lflPrev = 0
    let lflCur = 0
    let lflHours = 0
    let lflDays = 0
    const without: string[] = []
    if (pairs) {
      const union = isAll ? new Uint8Array(366 * 24) : null
      const unionDays = isAll ? new Uint8Array(366) : null
      const stPrev = siteSeason.get(k - 1)!
      const stCur = siteSeason.get(k)!
      grids.forEach((g, gi) => {
        const r = siteLfl(g, pairs, union, unionDays)
        lflPrev += r.prev
        lflCur += r.cur
        if (!isAll) {
          lflHours = r.hours
          lflDays = r.days
        } else if (r.hours === 0 && (stPrev.siteCov[gi] > 0 || stCur.siteCov[gi] > 0)) {
          without.push(g.site)
        }
      })
      if (union && unionDays) {
        for (let x = 0; x < union.length; x++) lflHours += union[x]
        for (let x = 0; x < unionDays.length; x++) lflDays += unionDays[x]
      }
    }
    const change = curRow.total - prevRow.total
    const lflChange = lflCur - lflPrev
    const fde = lflHours / 24
    const row: SeasonChangeRow = {
      seasonKey: k,
      prevSeasonKey: k - 1,
      total: curRow.total,
      prevTotal: prevRow.total,
      change,
      changePct: prevRow.total === 0 ? null : change / prevRow.total,
      coverage: curRow.coverage,
      prevCoverage: prevRow.coverage,
      rawComparable:
        curRow.coverage >= RAW_MIN_COVERAGE - EPS &&
        prevRow.coverage >= RAW_MIN_COVERAGE - EPS &&
        Math.abs(curRow.coverage - prevRow.coverage) <= RAW_MAX_COVERAGE_DIFF + EPS,
      lflDays,
      lflFullDayEquivalents: fde,
      lflTotal: lflCur,
      lflPrevTotal: lflPrev,
      lflChange,
      lflChangePct: lflPrev === 0 ? null : lflChange / lflPrev,
      lflSufficient: fde >= LFL_MIN_FULL_DAYS - EPS,
    }
    if (isAll) row.lflSitesWithoutOverlap = without
    seasonChange.push(row)
  }

  /* Coverage table */
  const coverage: SiteSeasonCoverage[] = []
  for (const k of seasonKeys) {
    const st = siteSeason.get(k)!
    const days = ctx.periods.get(k)!.info.days
    grids.forEach((g, gi) => {
      if (!isAll && st.siteDaysWithData[gi] === 0) return
      coverage.push({
        site: g.site,
        seasonKey: k,
        coverage: st.siteCov[gi] / (24 * days),
        completeDays: st.siteComplete[gi],
        daysWithData: st.siteDaysWithData[gi],
      })
    })
  }
  coverage.sort((a, b) => compareNames(a.site, b.site) || a.seasonKey - b.seasonKey)

  /* Notes */
  const noun = seasonNoun.toLowerCase()
  const notes: string[] = []
  if (isAll) {
    notes.push('All sites is the sum across counters, not unique visitors.')
    const notIncluded = input.allGrids.filter((g) => !g.series.settings.includeInAll).map((g) => g.site)
    if (grids.length === 0) {
      notes.push(
        'No sites are included in the All-sites totals. Turn on "Include in All-sites totals" for at least one site under Sites.',
      )
    } else if (seasonKeys.length === 0) {
      notes.push(`None of the included sites has data inside the ${noun}, so there is nothing to add up.`)
    }
    if (notIncluded.length > 0) notes.push(`Not included in All sites (by your choice in Sites): ${listNames(notIncluded)}.`)
    if (input.removedSites.length > 0) {
      notes.push(`Removed from every result (by your choice in Sites): ${listNames(input.removedSites)}.`)
    }
    const halved = grids.filter((g) => g.series.settings.halve).map((g) => g.site)
    if (halved.length > 0) notes.push(`Counts are divided by 2 for ${listNames(halved)}.`)
    if (sitesWithoutHourly.length > 0) {
      const one = sitesWithoutHourly.length === 1
      notes.push(
        `${listNames(sitesWithoutHourly)} ${one ? 'records' : 'record'} only daily (or multi-hour) totals, so ${one ? 'it is' : 'they are'} left out of the hour-of-day and hour × weekday charts.`,
      )
    }
    if (flags.estimated) {
      notes.push(
        'Some averages are estimated (marked "estimated: sites cover different periods"): in those periods fewer than 3 days had full data at every site while some sites had full data on other days, so each site\'s own average over its complete days was added up instead.',
      )
    }
    if (flags.nullFallback) {
      notes.push('Some averages are left blank because at least one site has no day with full data in that period.')
    }
  } else {
    const g = grids[0]
    if (g) {
      if (g.series.settings.halve) notes.push('Counts for this site are divided by 2.')
      if (g.seasonKeys.length === 0) {
        notes.push(`All data for this site is excluded or outside the ${noun}.`)
      } else if (!g.hasHourly) {
        notes.push(
          'Hour-of-day needs hourly data; this site records daily (or multi-hour) totals, so the hour-of-day and hour × weekday charts are empty.',
        )
      } else if (g.hasCoarse) {
        notes.push(
          `Some of this site's data is stored as daily (or multi-hour) totals. Those days are left out of the hour-of-day and hour × weekday charts but are included in the daily, weekly, monthly and ${noun} totals.`,
        )
      }
      if (g.outsideBins > 0) {
        notes.push(
          `${formatTotal(g.outsideValue)} users from ${formatTotal(g.outsideBins)} ${g.outsideBins === 1 ? 'record' : 'records'} fall outside the ${noun} and are not analysed.`,
        )
      }
      if (g.excludedHours > 0) {
        notes.push(
          `${formatTotal(g.excludedHours)} ${g.excludedHours === 1 ? 'hour' : 'hours'} removed by exclusions ${g.excludedHours === 1 ? 'is' : 'are'} treated as missing, not zero.`,
        )
      }
    }
  }

  return {
    scope: input.scope,
    label: input.label,
    isAll,
    sites: grids.map((g) => g.site),
    sitesWithoutHourly,
    seasonKeys,
    hasHourly,
    firstDay: firstDay === null ? null : firstDay * DAY_MS,
    lastDay: lastDay === null ? null : lastDay * DAY_MS,
    hourOfDay,
    dayOfWeek,
    heatmap,
    daily,
    weekly,
    monthly,
    seasonTotals,
    seasonChange,
    coverage,
    notes,
  }
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

function timeline(g: Grid): SiteTimeline {
  const days: TimelineDay[] = []
  for (let i = 0; i < g.n; i++) {
    if (g.cov[i] === 0 && g.exH[i] === 0 && g.exVal[i] === 0) continue
    days.push({
      date: (g.d0 + i) * DAY_MS,
      value: g.val[i],
      hoursCovered: g.cov[i],
      excludedValue: g.exVal[i],
      excludedHours: g.exH[i],
    })
  }
  return { site: g.site, days }
}

export function analyze(data: ProcessedData, config: ProjectConfig): AnalysisResult {
  const s = config.season
  const noun = periodNoun(s)
  const order = seasonMonthOrder(s)
  const series = data.sites
    .filter((x) => x.bins.length > 0 || x.excluded.length > 0)
    .sort((a, b) => compareNames(a.site, b.site))

  // Global day range over every kept and excluded bin.
  let gMin = Infinity
  let gMax = -Infinity
  for (const x of series) {
    const r = binRange(x)
    if (!r) continue
    if (r.lo < gMin) gMin = r.lo
    if (r.hi > gMax) gMax = r.hi
  }
  if (gMin === Infinity) {
    gMin = 0
    gMax = -1
  }
  const span = gMax - gMin + 1
  const seasonOf = new Int32Array(Math.max(0, span))
  for (let i = 0; i < span; i++) {
    const k = seasonKeyOf((gMin + i) * DAY_MS, s)
    seasonOf[i] = k === null ? NO_SEASON : k
  }
  const ctx: Ctx = {
    s,
    gMin,
    gMax,
    seasonOf,
    periods: new Map(),
    allDays: new Int32Array(0),
    positionKeys: new Array<string | undefined>(Math.max(0, span)),
    pairCache: new Map(),
    globalLastDay: null,
  }

  const grids = series.map((x) => buildGrid(x, ctx))

  const keySet = new Set<number>()
  let lastDataDay: number | null = null
  for (const g of grids) {
    for (const k of g.seasonKeys) keySet.add(k)
    if (g.lastDay !== null && (lastDataDay === null || g.lastDay > lastDataDay)) lastDataDay = g.lastDay
  }
  ctx.globalLastDay = lastDataDay
  const keys = [...keySet].sort((a, b) => a - b)
  let allLen = 0
  for (const k of keys) {
    const p = buildPeriods(k, s, order)
    ctx.periods.set(k, p)
    allLen += p.days.length
  }
  const allDays = new Int32Array(allLen)
  let off = 0
  for (const k of keys) {
    const d = ctx.periods.get(k)!.days
    allDays.set(d, off)
    off += d.length
  }
  ctx.allDays = allDays

  const scopes: ScopeAnalysis[] = []
  if (grids.length > 0) {
    const included = grids.filter((g) => g.series.settings.includeInAll && g.series.bins.length > 0)
    const removedSites = removedSitesOf(data.rawNames, config).map((r) => r.site)
    scopes.push(
      analyzeScope({ scope: ALL_SITES, label: ALL_SITES_LABEL, isAll: true, grids: included, allGrids: grids, removedSites }, ctx, noun),
    )
    for (const g of grids) {
      scopes.push(analyzeScope({ scope: g.site, label: g.site, isAll: false, grids: [g], allGrids: grids, removedSites }, ctx, noun))
    }
  }

  const outsideSeason: OutsideSeasonStat[] = grids.map((g) => ({ site: g.site, value: g.outsideValue, bins: g.outsideBins }))

  return {
    season: s,
    periodNoun: noun,
    seasons: keys.map((k) => ctx.periods.get(k)!.info),
    positions: dayPositions(s),
    monthOrder: order,
    scopes,
    outsideSeason,
    timelines: grids.map(timeline),
    lastDataDay: lastDataDay === null ? null : lastDataDay * DAY_MS,
  }
}

/**
 * Deterministic synthetic demo data in the counter text format.
 *
 * Entirely made up (no real counter data, no manufacturer text). Designed to
 * exercise every feature: several sites per file, a misspelled counter name
 * (same serial) that should be merged, an out-and-back trail that should be
 * halved, an overlapping re-download, a malfunction spike worth excluding, a
 * logging gap, and multiple winters so season-to-season change is visible.
 */

export interface SampleFile {
  name: string
  text: string
}

interface SiteModel {
  name: string
  serial: string
  /** Typical daily users at the seasonal peak. */
  peak: number
  /** Relative weekend lift. */
  weekend: number
  /** Year-over-year growth factor. */
  growth: number
  /** Winter-oriented (peaks Jan/Feb) vs summer-oriented. */
  winter: boolean
}

const SITES: SiteModel[] = [
  { name: 'Nordic Loop', serial: 'DEMO01', peak: 260, weekend: 1.9, growth: 1.08, winter: true },
  { name: 'Ridge Trail', serial: 'DEMO02', peak: 120, weekend: 1.6, growth: 1.03, winter: true },
  { name: 'Valley Path', serial: 'DEMO03', peak: 90, weekend: 1.4, growth: 0.97, winter: false },
]

/** mulberry32 PRNG — deterministic. */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Poisson sample (Knuth for small means, normal approximation otherwise). */
function poisson(mean: number, r: () => number): number {
  if (mean <= 0) return 0
  if (mean < 30) {
    const l = Math.exp(-mean)
    let k = 0
    let p = 1
    do {
      k++
      p *= r()
    } while (p > l)
    return k - 1
  }
  const u = Math.max(r(), 1e-12)
  const v = r()
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
  return Math.max(0, Math.round(mean + Math.sqrt(mean) * z))
}

const HOUR_SHAPE = [
  0, 0, 0, 0, 0, 0.02, 0.1, 0.25, 0.55, 0.85, 1, 1, 0.95, 0.9, 0.85, 0.7, 0.5, 0.3, 0.15, 0.08, 0.04, 0.02, 0.01, 0,
]
const HOUR_SUM = HOUR_SHAPE.reduce((a, b) => a + b, 0)

function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0')
}

function seasonal(site: SiteModel, dayOfYear: number): number {
  // Peak around day 35 (early Feb) for winter sites, day 200 (mid July) for summer.
  const peakDay = site.winter ? 35 : 200
  const d = Math.min(Math.abs(dayOfYear - peakDay), 365 - Math.abs(dayOfYear - peakDay))
  const s = Math.cos((Math.PI * d) / 365) ** 2 // 1 at peak, 0 six months away
  return 0.08 + 0.92 * s ** 1.5
}

interface Range {
  from: number // Date.UTC ms
  to: number // exclusive
}

function logText(site: SiteModel, nameInFile: string, range: Range, opts: { gap?: Range; spike?: Range } = {}): string {
  const siteSeed = site.serial.charCodeAt(5) * 7919
  const lines: string[] = []
  const st = new Date(range.from)
  const end = new Date(range.to)
  lines.push('>>>>>>~~~~~~~~~~~~~~~~~~~~~~~~~~~~~')
  lines.push(
    `=DOCK TIME (yy-mm-dd hh:mm):${pad(end.getUTCFullYear() % 100)}-${pad(end.getUTCMonth() + 1)}-${pad(end.getUTCDate())} 09:10:00`,
  )
  lines.push('Counter log start')
  lines.push('~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~')
  lines.push('Synthetic demo counter (not real data)')
  lines.push(`  *Serial Number  :${site.serial}`)
  lines.push(`  *Counter name   :${nameInFile.padEnd(21, ' ')}`)
  lines.push('  *Mode           :Demo')
  lines.push(
    `=START(yy-mm-dd hh:mm):${pad(st.getUTCFullYear() % 100)}-${pad(st.getUTCMonth() + 1)}-${pad(st.getUTCDate())},${pad(st.getUTCHours())}:00`,
  )
  lines.push('PERIOD (1/24/0=Timestamps) :001')
  lines.push('')
  for (let t = range.from; t < range.to; t += 3_600_000) {
    if (opts.gap && t >= opts.gap.from && t < opts.gap.to) continue
    const d = new Date(t)
    const y = d.getUTCFullYear()
    const yStart = Date.UTC(y, 0, 1)
    const doy = Math.floor((t - yStart) / 86_400_000)
    const dow = d.getUTCDay() // 0 Sun .. 6 Sat
    const weekendLift = dow === 0 || dow === 6 ? site.weekend : 1
    const years = (t - Date.UTC(2022, 10, 1)) / (365.25 * 86_400_000)
    const daily = site.peak * seasonal(site, doy) * weekendLift * site.growth ** years
    const hourMean = (daily * HOUR_SHAPE[d.getUTCHours()]) / HOUR_SUM
    // Per-hour seed: the same hour always gets the same count, so overlapping
    // downloads of the same counter contain identical rows.
    const r = rng(siteSeed ^ Math.floor(t / 3_600_000))
    let count = poisson(hourMean, r)
    if (opts.spike && t >= opts.spike.from && t < opts.spike.to) count += 300 + Math.floor(r() * 400)
    lines.push(`${pad(y % 100)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())},${pad(d.getUTCHours())}:00,${pad(count, 5)},00000`)
  }
  lines.push('END OF DATA')
  lines.push('~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~')
  lines.push(
    `=DOCK TIME (yy-mm-dd hh:mm):${pad(end.getUTCFullYear() % 100)}-${pad(end.getUTCMonth() + 1)}-${pad(end.getUTCDate())} 09:12:30`,
  )
  lines.push('Counter log end')
  lines.push('~~~~~~~~~~~~~~~~~~~~~~~~~~~~~<<<<<<')
  return lines.join('\r\n')
}

/**
 * Two demo files:
 *  1. "demo-download-2024-06.TXT": Nov 2022 – early Jun 2024 for all three sites.
 *  2. "demo-download-2025-06.TXT": Apr 2024 – early Jun 2025 (overlaps file 1 by two
 *     months, exercising de-duplication). Ridge Trail is misspelled "Ridge Trial".
 */
export function generateSampleFiles(): SampleFile[] {
  const r1: Range = { from: Date.UTC(2022, 10, 1, 0), to: Date.UTC(2024, 5, 3, 9) }
  const r2: Range = { from: Date.UTC(2024, 3, 1, 0), to: Date.UTC(2025, 5, 2, 9) }
  const spike: Range = { from: Date.UTC(2024, 0, 14, 2), to: Date.UTC(2024, 0, 14, 6) }
  const gap: Range = { from: Date.UTC(2023, 7, 5, 0), to: Date.UTC(2023, 7, 19, 0) }

  const file1 = [
    logText(SITES[0], SITES[0].name, r1, { spike }),
    logText(SITES[1], SITES[1].name, r1),
    logText(SITES[2], SITES[2].name, r1, { gap }),
  ].join('\r\n\r\n')

  const file2 = [
    logText(SITES[0], SITES[0].name, r2),
    logText(SITES[1], 'Ridge Trial', r2),
    logText(SITES[2], SITES[2].name, r2),
  ].join('\r\n\r\n')

  return [
    { name: 'demo-download-2024-06.TXT', text: file1 },
    { name: 'demo-download-2025-06.TXT', text: file2 },
  ]
}

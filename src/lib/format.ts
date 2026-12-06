/** Display formatting. Stored values stay unrounded; only display rounds. */

const intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const dec1Fmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/** Totals: integer with thousands separators ("1,234"). */
export function formatTotal(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '–'
  return intFmt.format(Math.round(v))
}

/** Averages: one decimal ("12.5"). */
export function formatAvg(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '–'
  return dec1Fmt.format(v)
}

/**
 * Percent levels a coverage figure must never be rounded up to from below: 100% (complete coverage) and 90% (the
 * partial/complete threshold of a season, SPEC §6.1, so "partial" never sits next to "90%"). The tolerance matches the
 * one the analysis uses for that threshold.
 */
const PCT_CEILINGS = [1, 0.9]
const PCT_EPS = 1e-9

function crossesCeiling(v: number, rounded: number): boolean {
  for (const t of PCT_CEILINGS) if (v < t - PCT_EPS && rounded >= t * 100) return true
  return false
}

/**
 * Fraction -> percent ("45%", or "45.2%" with digits = 1). A share just below 100% is never rounded up to "100%",
 * a share just below 90% never up to "90%" (the partial/complete threshold), and a share just above 0 is never
 * rounded down to "0%", because coverage would then read as complete, not partial, or empty: one more decimal is
 * shown instead, floored ("99.8%", "89.9%", "0.3%"), or "<0.1%" for a tiny share.
 */
export function formatPct(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '–'
  const p = v * 100
  const s = p.toFixed(digits)
  const finer = 10 ** (digits + 1)
  if (crossesCeiling(v, Number(s))) return `${(Math.floor(p * finer) / finer).toFixed(digits + 1)}%`
  if (v > 0 && Number(s) === 0) {
    const more = (Math.ceil(p * finer) / finer).toFixed(digits + 1)
    return p < 1 / finer ? `<${(1 / finer).toFixed(digits + 1)}%` : `${more}%`
  }
  return `${s}%`
}

/**
 * Number of decimals (from `digits` up to `digits + max`) a percent display format needs so that rounding the
 * fraction never crosses 100% or 90% from below, or 0% from above (the same rule as formatPct, for spreadsheet cells,
 * whose format rounds rather than floors).
 */
export function pctDecimals(v: number | null | undefined, digits = 1, max = 2): number {
  if (v === null || v === undefined || !Number.isFinite(v)) return digits
  for (let d = digits; d < digits + max; d++) {
    const r = Number((v * 100).toFixed(d))
    if (!crossesCeiling(v, r) && !(v > 0 && r === 0)) return d
  }
  return digits + max
}

/** Signed percent change ("+12%", "−3%"); uses a true minus sign. */
export function formatChangePct(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '–'
  const s = (Math.abs(v) * 100).toFixed(digits)
  if (Number(s) === 0) return '0%'
  return `${v > 0 ? '+' : '−'}${s}%`
}

/** Signed integer change ("+120", "−45"). */
export function formatChange(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '–'
  const r = Math.round(v)
  if (r === 0) return '0'
  return `${r > 0 ? '+' : '−'}${intFmt.format(Math.abs(r))}`
}

/** Compact axis numbers: full under 10,000, then 10K / 1.2M. */
export function formatAxis(v: number): string {
  const a = Math.abs(v)
  if (a < 10_000) return intFmt.format(v)
  if (a < 1_000_000) return `${+(v / 1000).toFixed(a < 100_000 ? 1 : 0)}K`
  return `${+(v / 1_000_000).toFixed(1)}M`
}

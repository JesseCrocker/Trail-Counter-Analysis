/**
 * Share of users by site (A10, SPEC §6.3): how the All-sites figures split between the sites included in them, for
 * all seasons combined and for each season. Pure, built only from the per-site season totals (A6) the analysis has
 * already computed, so a site's slice always equals its own A6 total and the slices add up to the All-sites total.
 *
 * Two measures:
 * - total: each site's total users ÷ the All-sites total (Σ of site totals, SPEC §6.3).
 * - avg: each site's average users per complete day ÷ the sum of those averages. Fairer than totals when sites
 *   recorded different parts of a season, since a site with less data recorded is not shrunk by its gaps.
 *
 * "All seasons combined" sums every season of the All-sites scope. A site's combined coverage is its covered hours
 * over every hour of those seasons (seasons in which it has no data count as not covered), and its combined average
 * is the mean over all its complete days: Σ (season average × complete days) ÷ Σ complete days.
 */
import type { AnalysisResult, ScopeAnalysis, SeasonSel, SeasonStatus, SeasonTotalRow } from './types'

export type ShareMetric = 'total' | 'avg'

/** A site's figures in one period (all seasons combined, or one season). */
export interface SiteShareCell {
  /** Users in the period (after halving and exclusions). */
  total: number
  /** total ÷ the period's All-sites total; null when that total is 0. */
  totalShare: number | null
  /** Average users per complete day; null when the site has no complete day in the period. */
  avg: number | null
  /** avg ÷ the sum of the sites' averages; null when avg is null or the sum is 0. */
  avgShare: number | null
  hoursCovered: number
  /** Covered hours ÷ (24 × days in the period), 0..1. */
  coverage: number
  completeDays: number
  daysWithData: number
}

export interface SiteSharePeriod {
  /** "all" for all seasons combined, else the season key as a string (a SeasonSel). */
  sel: SeasonSel
  /** The season key, or null for all seasons combined. */
  seasonKey: number | null
  /** Season label ("2024–25"), or null for all seasons combined. */
  label: string | null
  /** All-sites status of the season (null for all seasons combined). */
  status: SeasonStatus | null
  /** All-sites coverage of the season, or of every season combined. */
  coverage: number
  /** Days in the period: the season window, or every season window combined. */
  daysInWindow: number
  /** One cell per site of SiteShares.sites (same order); null when the site has no data in the period. */
  cells: (SiteShareCell | null)[]
  /** All-sites total = Σ of the site totals. */
  total: number
  /** Σ of the site averages that are not null; null when no site has a complete day. */
  avgSum: number | null
}

export interface SiteShares {
  /** Sites included in the All-sites totals, in the All-sites scope's order (alphabetical). */
  sites: string[]
  /** All seasons combined first (sel "all"), then each season of the All-sites scope, chronological. */
  periods: SiteSharePeriod[]
}

/** Coverage difference above which site totals are not like-for-like (the A7 raw-comparison threshold). */
export const SHARE_COVERAGE_SPREAD = 0.05

/** The value a measure compares: total users, or average users per complete day. */
export function cellValue(cell: SiteShareCell | null, metric: ShareMetric): number | null {
  if (!cell) return null
  return metric === 'total' ? cell.total : cell.avg
}

export function cellShare(cell: SiteShareCell | null, metric: ShareMetric): number | null {
  if (!cell) return null
  return metric === 'total' ? cell.totalShare : cell.avgShare
}

/** The whole a period's shares are of: the All-sites total, or the sum of the site averages. */
export function periodWhole(p: SiteSharePeriod, metric: ShareMetric): number | null {
  return metric === 'total' ? p.total : p.avgSum
}

interface Acc {
  total: number
  hoursCovered: number
  completeDays: number
  daysWithData: number
  /** Σ over seasons of avg × completeDays (= Σ of complete-day totals). */
  completeSum: number
}

function finishPeriod(base: Omit<SiteSharePeriod, 'cells' | 'total' | 'avgSum'>, accs: (Acc | null)[]): SiteSharePeriod {
  let total = 0
  let avgSum = 0
  let anyAvg = false
  const avgs = accs.map((a) => (a && a.completeDays > 0 ? a.completeSum / a.completeDays : null))
  for (let i = 0; i < accs.length; i++) {
    const a = accs[i]
    if (!a) continue
    total += a.total
    const v = avgs[i]
    if (v !== null) {
      avgSum += v
      anyAvg = true
    }
  }
  const sum = anyAvg ? avgSum : null
  const cells = accs.map((a, i): SiteShareCell | null => {
    if (!a) return null
    const avg = avgs[i]
    return {
      total: a.total,
      totalShare: total > 0 ? a.total / total : null,
      avg,
      avgShare: avg !== null && sum !== null && sum > 0 ? avg / sum : null,
      hoursCovered: a.hoursCovered,
      coverage: base.daysInWindow > 0 ? a.hoursCovered / (24 * base.daysInWindow) : 0,
      completeDays: a.completeDays,
      daysWithData: a.daysWithData,
    }
  })
  return { ...base, cells, total, avgSum: sum }
}

function addRow(acc: Acc | null, r: SeasonTotalRow): Acc {
  const a = acc ?? { total: 0, hoursCovered: 0, completeDays: 0, daysWithData: 0, completeSum: 0 }
  a.total += r.total
  a.hoursCovered += r.hoursCovered
  a.completeDays += r.completeDays
  a.daysWithData += r.daysWithData
  if (r.avgPerCompleteDay !== null && r.completeDays > 0) a.completeSum += r.avgPerCompleteDay * r.completeDays
  return a
}

/**
 * Site shares for the All-sites scope. `allScope` must be the analysis's All-sites scope; each of its sites is looked
 * up by name among the per-site scopes. A site with no data in a period gets a null cell there.
 */
export function siteShares(analysis: Pick<AnalysisResult, 'scopes'>, allScope: Pick<ScopeAnalysis, 'sites' | 'seasonKeys' | 'seasonTotals'>): SiteShares {
  const byName = new Map(analysis.scopes.filter((s) => !s.isAll).map((s) => [s.scope, s]))
  const sites = [...allScope.sites]
  const siteRows = sites.map((site) => new Map((byName.get(site)?.seasonTotals ?? []).map((r) => [r.seasonKey, r])))
  const allRows = new Map(allScope.seasonTotals.map((r) => [r.seasonKey, r]))
  const keys = allScope.seasonKeys.filter((k) => allRows.has(k))

  const periods: SiteSharePeriod[] = []
  // All seasons combined. All-sites coverage extends SPEC §6.3 over the seasons: covered site-hours ÷ Σ (active
  // included sites × hours in the season).
  let days = 0
  let hours = 0
  let allSiteHours = 0
  for (const k of keys) {
    const r = allRows.get(k)!
    days += r.daysInWindow
    hours += r.hoursCovered
    allSiteHours += (r.sitesActive ?? 1) * 24 * r.daysInWindow
  }
  const combined = siteRows.map((rows) => {
    let acc: Acc | null = null
    for (const k of keys) {
      const r = rows.get(k)
      if (r) acc = addRow(acc, r)
    }
    return acc
  })
  periods.push(
    finishPeriod(
      { sel: 'all', seasonKey: null, label: null, status: null, coverage: allSiteHours > 0 ? hours / allSiteHours : 0, daysInWindow: days },
      combined,
    ),
  )
  // Each season.
  for (const k of keys) {
    const all = allRows.get(k)!
    periods.push(
      finishPeriod(
        { sel: String(k), seasonKey: k, label: all.label, status: all.status, coverage: all.coverage, daysInWindow: all.daysInWindow },
        siteRows.map((rows) => {
          const r = rows.get(k)
          return r ? addRow(null, r) : null
        }),
      ),
    )
  }
  return { sites, periods }
}

/** Sites with data in at least one period (the ones a share can be shown for). */
export function sitesWithShareData(shares: SiteShares): string[] {
  return shares.sites.filter((_, i) => shares.periods.some((p) => p.cells[i] !== null))
}

/**
 * Coverage spread of a period: the highest minus the lowest coverage among the sites the measure compares there
 * (sites with data for totals; sites with a complete day for averages). Above SHARE_COVERAGE_SPREAD, their figures are
 * not like-for-like.
 */
export function coverageSpread(p: SiteSharePeriod, metric: ShareMetric = 'total'): { min: number; max: number; spread: number } | null {
  const covs = p.cells.filter((c): c is SiteShareCell => cellValue(c, metric) !== null).map((c) => c.coverage)
  if (covs.length < 2) return null
  const min = Math.min(...covs)
  const max = Math.max(...covs)
  return { min, max, spread: max - min }
}

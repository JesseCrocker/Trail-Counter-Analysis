/**
 * Season helpers for the report: per-scope season list with status labels (SPEC §6.1: the status is shown wherever
 * the label appears), the 8-season chart cap, and the wording that follows the preset ("Year" vs "Season").
 */
import { formatPct } from '../../lib/format'
import type { AnalysisResult, ScopeAnalysis, SeasonInfo, SeasonSel, SeasonStatus, SeasonTotalRow } from '../../lib/types'

/** Charts show at most this many seasons (the most recent); tables always show all (SPEC §6.1). */
export const MAX_CHART_SEASONS = 8

export interface ScopeSeason {
  key: number
  /** "2024–25" */
  label: string
  info: SeasonInfo
  /** This scope's totals row (status + coverage), when it has data in the season. */
  totals: SeasonTotalRow | undefined
  status: SeasonStatus
  /** "2024–25" or "2024–25 (in progress, 45%)". */
  display: string
  /** Partial or in progress: drawn lighter or hollow. */
  faded: boolean
}

export function statusText(s: SeasonStatus): string {
  return s === 'in-progress' ? 'in progress' : s
}

/** "2024–25" for a complete season, else "2024–25 (in progress, 45%)" / "2022 (partial, 17%)". */
export function seasonDisplay(label: string, row: Pick<SeasonTotalRow, 'status' | 'coverage'> | undefined): string {
  if (!row || row.status === 'complete') return label
  return `${label} (${statusText(row.status)}, ${formatPct(row.coverage)})`
}

/** Seasons with data for this scope, chronological. */
export function scopeSeasons(analysis: Pick<AnalysisResult, 'seasons'>, scope: Pick<ScopeAnalysis, 'seasonKeys' | 'seasonTotals'>): ScopeSeason[] {
  const infos = new Map(analysis.seasons.map((s) => [s.key, s]))
  const out: ScopeSeason[] = []
  for (const key of scope.seasonKeys) {
    const info = infos.get(key)
    if (!info) continue
    const totals = scope.seasonTotals.find((r) => r.seasonKey === key)
    const status: SeasonStatus = totals?.status ?? 'partial'
    out.push({ key, label: info.label, info, totals, status, display: seasonDisplay(info.label, totals), faded: status !== 'complete' })
  }
  return out
}

/** The most recent MAX_CHART_SEASONS seasons, and whether some were left out. */
export function capSeasons<T>(list: T[]): { shown: T[]; capped: boolean; total: number } {
  if (list.length <= MAX_CHART_SEASONS) return { shown: list, capped: false, total: list.length }
  return { shown: list.slice(-MAX_CHART_SEASONS), capped: true, total: list.length }
}

/** Visible note when the chart shows fewer seasons than the data has. */
export function capNote(noun: string, total: number): string {
  return `Showing the ${MAX_CHART_SEASONS} most recent ${noun.toLowerCase()}s of ${total}. The table lists all of them.`
}

/** "2022–23 to 2024–25", "2024–25" or "" for a list of seasons. */
export function seasonRangeText(list: { label: string }[]): string {
  if (list.length === 0) return ''
  if (list.length === 1) return list[0].label
  return `${list[0].label} to ${list[list.length - 1].label}`
}

/** Label for a season filter value ("All seasons combined" / "All years combined" / a season display label). */
export function seasonSelText(sel: SeasonSel, seasons: ScopeSeason[], noun: string): string {
  if (sel === 'all') return `All ${noun.toLowerCase()}s combined`
  const s = seasons.find((x) => String(x.key) === sel)
  return s ? s.display : sel
}

/** Season filter options for a scope: "All seasons combined", then each season with data (with status). */
export function seasonFilterOptions(seasons: ScopeSeason[], noun: string): { value: SeasonSel; label: string }[] {
  return [{ value: 'all', label: `All ${noun.toLowerCase()}s combined` }, ...seasons.map((s) => ({ value: String(s.key), label: s.display }))]
}

/** The filter value to use for a scope: the requested one when that scope has it, else "all". */
export function effectiveSeasonSel(sel: SeasonSel, scope: Pick<ScopeAnalysis, 'seasonKeys'>): SeasonSel {
  if (sel === 'all') return 'all'
  return scope.seasonKeys.some((k) => String(k) === sel) ? sel : 'all'
}

/** Most recent season with data for the scope, or null. */
export function latestSeasonKey(scope: Pick<ScopeAnalysis, 'seasonKeys'>): number | null {
  return scope.seasonKeys.length ? scope.seasonKeys[scope.seasonKeys.length - 1] : null
}

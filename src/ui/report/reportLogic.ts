/** Pure helpers for the Report UI (kept out of .tsx files so they are testable and HMR-friendly). */
import { scopeSeasons, statusText } from '../../charts/options/seasons'
import { formatPct } from '../../lib/format'
import { formatDateHuman } from '../../lib/time'
import type { AnalysisResult, ScopeAnalysis } from '../../lib/types'

/**
 * Hourly data sheet limits (SPEC §8.2). Mirrors HOURLY_DEFAULT_LIMIT / HOURLY_MAX_ROWS in src/lib/export/report.ts
 * (a unit test keeps them equal); importing that module here would pull the whole workbook builder into the main
 * bundle, while it belongs to the engine worker.
 */
export const HOURLY_DEFAULT_ROWS = 300_000
export const HOURLY_MAX_SHEET_ROWS = 1_000_000

/** Scope tabs turn into a select menu above this many scopes (SPEC §7.1). */
export const MAX_TABS = 6

export const ALL_SITES_NOTE = 'All sites is the sum across counters, not unique visitors.'

export function scopeTabId(base: string, i: number): string {
  return `${base}-tab-${i}`
}

/** "Data from Nov 1, 2022 to Mar 31, 2025. Coverage by season: 2022–23 100%, 2024–25 45% (in progress)." */
export function coverageLine(analysis: AnalysisResult, scope: ScopeAnalysis): string | null {
  const seasons = scopeSeasons(analysis, scope)
  if (scope.firstDay === null || scope.lastDay === null || seasons.length === 0) return null
  const noun = analysis.periodNoun.toLowerCase()
  const parts = seasons.map((s) => {
    const cov = s.totals ? formatPct(s.totals.coverage) : '–'
    return s.status === 'complete' ? `${s.label} ${cov}` : `${s.label} ${cov} (${statusText(s.status)})`
  })
  return `Data from ${formatDateHuman(scope.firstDay)} to ${formatDateHuman(scope.lastDay)}. Coverage by ${noun}: ${parts.join(', ')}.`
}

/**
 * Scope header (SPEC §6.3, §7.6): one-line coverage summary; for All sites the included sites, the site × season
 * coverage table and the "sum across counters" note; then the scope's notes.
 */
import { scopeSeasons, statusText } from '../../charts/options/seasons'
import { formatPct } from '../../lib/format'
import type { AnalysisResult, ScopeAnalysis } from '../../lib/types'
import { Icon } from '../icons'
import { ALL_SITES_NOTE, coverageLine } from './reportLogic'

function CoverageTable({ analysis, scope }: { analysis: AnalysisResult; scope: ScopeAnalysis }) {
  const seasons = scopeSeasons(analysis, scope)
  if (seasons.length === 0 || scope.sites.length === 0) return null
  const cell = new Map(scope.coverage.map((c) => [`${c.site}\u0000${c.seasonKey}`, c]))
  const noun = analysis.periodNoun
  return (
    <div className="table-wrap report-coverage-table" tabIndex={0} role="region" aria-label="Coverage by site table">
      <table className="data-table">
        <caption>
          Coverage by site and {noun.toLowerCase()} (share of hours recorded)
        </caption>
        <thead>
          <tr>
            <th scope="col">Site</th>
            {seasons.map((s) => (
              <th key={s.key} scope="col" className="num">
                {s.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {scope.sites.map((site) => (
            <tr key={site}>
              <th scope="row">{site}</th>
              {seasons.map((s) => {
                const c = cell.get(`${site}\u0000${s.key}`)
                return (
                  <td key={s.key} className="num">
                    {c && c.daysWithData > 0 ? formatPct(c.coverage) : '–'}
                  </td>
                )
              })}
            </tr>
          ))}
          <tr className="report-coverage-total">
            <th scope="row">All sites</th>
            {seasons.map((s) => (
              <td key={s.key} className="num">
                {s.totals ? formatPct(s.totals.coverage) : '–'}
                {s.status !== 'complete' && <span className="muted report-coverage-status">{statusText(s.status)}</span>}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  )
}

export function ScopeSummary({ analysis, scope }: { analysis: AnalysisResult; scope: ScopeAnalysis }) {
  const line = coverageLine(analysis, scope)
  const notes = scope.notes.filter((n) => n !== ALL_SITES_NOTE)
  return (
    <div className="report-summary">
      {line && <p className="report-coverage-line">{line}</p>}
      {scope.isAll && (
        <>
          <p className="report-all-note">
            <Icon name="info" size={16} />
            <span>{ALL_SITES_NOTE}</span>
          </p>
          {scope.sites.length > 0 && (
            <p className="report-included">
              <span className="field-label">Included sites </span>
              {scope.sites.join(', ')}
            </p>
          )}
          <CoverageTable analysis={analysis} scope={scope} />
        </>
      )}
      {notes.length > 0 && (
        <ul className="report-notes">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

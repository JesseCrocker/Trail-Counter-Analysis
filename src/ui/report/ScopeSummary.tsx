/**
 * Scope header (SPEC §6.3, §7.6): one-line coverage summary; for All sites the included sites, the site × season
 * coverage table (each figure opens that site and season under Missing days) and the "sum across counters" note; the
 * Missing days panel; then the scope's notes.
 */
import { useMemo, useState } from 'react'
import { scopeSeasons, statusText } from '../../charts/options/seasons'
import { formatPct } from '../../lib/format'
import { sitesWithSeasons } from '../../lib/missing'
import type { AnalysisResult, ScopeAnalysis } from '../../lib/types'
import { Icon } from '../icons'
import { MissingDays, type MissingSelection } from './MissingDays'
import { ALL_SITES_NOTE, coverageLine } from './reportLogic'

function CoverageTable({
  analysis,
  scope,
  onShow,
}: {
  analysis: AnalysisResult
  scope: ScopeAnalysis
  onShow: (site: string, seasonKey: number) => void
}) {
  const seasons = scopeSeasons(analysis, scope)
  if (seasons.length === 0 || scope.sites.length === 0) return null
  const cell = new Map(scope.coverage.map((c) => [`${c.site}\u0000${c.seasonKey}`, c]))
  const noun = analysis.periodNoun
  return (
    <div className="table-wrap report-coverage-table" tabIndex={0} role="region" aria-label="Coverage by site table">
      <table className="data-table">
        <caption>
          Coverage by site and {noun.toLowerCase()} (share of hours recorded). Select a figure to see that site's missing
          days.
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
                    {c && c.daysWithData > 0 ? (
                      <button
                        type="button"
                        className="report-coverage-link"
                        aria-label={`${formatPct(c.coverage)}: show missing days for ${site}, ${s.label}`}
                        onClick={() => onShow(site, s.key)}
                      >
                        {formatPct(c.coverage)}
                      </button>
                    ) : (
                      '–'
                    )}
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
  const [missingOpen, setMissingOpen] = useState(false)
  const [selection, setSelection] = useState<MissingSelection>({})
  const [focusRequest, setFocusRequest] = useState(0)
  // All sites: every site with something to show (also those left out of the All-sites totals); a site's tab: that site.
  const missingSites = useMemo(() => (scope.isAll ? sitesWithSeasons(analysis) : [scope.scope]), [analysis, scope])
  const showMissing = (site: string, seasonKey: number) => {
    setSelection({ site, seasonKey })
    setMissingOpen(true)
    setFocusRequest((n) => n + 1)
  }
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
          <CoverageTable analysis={analysis} scope={scope} onShow={showMissing} />
        </>
      )}
      {notes.length > 0 && (
        <ul className="report-notes">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      <MissingDays
        analysis={analysis}
        sites={missingSites}
        open={missingOpen}
        onOpenChange={setMissingOpen}
        selection={selection}
        onSelect={setSelection}
        focusRequest={focusRequest}
      />
    </div>
  )
}

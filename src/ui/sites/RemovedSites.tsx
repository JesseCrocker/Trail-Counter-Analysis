/**
 * "Removed sites" (SPEC §7.3): sites the user left out of every result, each with its counters, how much data it
 * holds and a Restore button. Nothing is deleted: the counter files stay in the project unchanged.
 */
import { useId } from 'react'
import { formatDateHuman } from '../../lib/time'
import { Button } from '../primitives'
import { amountText, nameList, q, type SiteRow } from './sitesModel'

export function RemovedSites({ rows, onRestore }: { rows: SiteRow[]; onRestore: (row: SiteRow) => void }) {
  const headingId = useId()
  if (rows.length === 0) return null
  return (
    <section className="sites-section" aria-labelledby={headingId}>
      <h3 className="sites-heading" id={headingId}>
        Removed sites
      </h3>
      <p className="sites-section-help">
        These sites are left out of every chart, table, total and download, including data for them in files you add later.
        Their counter files stay in the project unchanged.
      </p>
      <ul className="removed-sites">
        {rows.map((row) => {
          const span =
            row.first !== null && row.last !== null ? `${formatDateHuman(row.first)} – ${formatDateHuman(row.last)}` : null
          const own = row.rawNames.length === 1 && row.rawNames[0] === row.site
          return (
            <li key={row.key} className="removed-site">
              <div className="removed-site-text">
                <span className="removed-site-name">{row.site}</span>
                <span className="removed-site-meta">
                  {own ? '' : `${row.rawNames.length === 1 ? 'Counter' : 'Counters'} ${nameList(row.rawNames)} · `}
                  {amountText(row.binCount, row.binHours)} of data
                  {span ? ` · ${span}` : ''}
                </span>
              </div>
              <Button size="sm" onClick={() => onRestore(row)} aria-label={`Restore ${q(row.site)} to the results`}>
                Restore
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

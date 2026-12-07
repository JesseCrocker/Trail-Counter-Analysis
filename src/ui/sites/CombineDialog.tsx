/**
 * "Combine B into A" confirmation (SPEC §7.3): A keeps its name and settings; differences in Divide by 2 /
 * Include in All-sites / overlap policy are listed; B's site-wide exclusions will apply to B's counters only.
 * Without a fixed target the user picks the target site here ("Combine into…").
 */
import { useId, useState } from 'react'
import type { ProjectConfig } from '../../lib/types'
import { Button, Dialog } from '../primitives'
import { nameList, q, settingsDifferences, siteScopedExclusions, type SiteRow } from './sitesModel'

export interface CombineRequest {
  from: string
  /** Target site; null lets the user choose. */
  into: string | null
}

export function CombineDialog({
  request,
  rows,
  config,
  onConfirm,
  onClose,
}: {
  request: CombineRequest | null
  rows: SiteRow[]
  config: ProjectConfig
  onConfirm: (from: string, into: string) => void
  onClose: () => void
}) {
  const fromRow = request ? rows.find((r) => r.site === request.from) : undefined
  const targets = request ? rows.filter((r) => r.site !== request.from) : []
  const title = request?.into ? `Combine ${q(request.from)} into ${q(request.into)}?` : request ? `Combine ${q(request.from)} into another site` : ''
  return (
    <Dialog open={request !== null && !!fromRow && targets.length > 0} title={title} onClose={onClose} wide>
      {request && fromRow && targets.length > 0 && (
        <CombineBody
          // A new request starts with a fresh target choice.
          key={`${request.from}\u0000${request.into ?? ''}`}
          request={request}
          fromRow={fromRow}
          targets={targets}
          config={config}
          onConfirm={onConfirm}
          onClose={onClose}
        />
      )}
    </Dialog>
  )
}

function CombineBody({
  request,
  fromRow,
  targets,
  config,
  onConfirm,
  onClose,
}: {
  request: CombineRequest
  fromRow: SiteRow
  targets: SiteRow[]
  config: ProjectConfig
  onConfirm: (from: string, into: string) => void
  onClose: () => void
}) {
  const selectId = useId()
  const [into, setInto] = useState(request.into ?? targets[0].site)
  const target = targets.find((t) => t.site === into) ?? targets[0]
  const diffs = settingsDifferences(fromRow.settings, target.settings)
  const converted = siteScopedExclusions(config, fromRow.site)
  const from = fromRow.site
  const counters = fromRow.rawNames.length === 1 ? 'counter' : 'counters'

  return (
    <div className="combine">
      {request.into === null && (
        <div className="field">
          <label className="field-label" htmlFor={selectId}>
            Combine {q(from)} into
          </label>
          <select id={selectId} className="select combine-select" value={target.site} onChange={(e) => setInto(e.target.value)}>
            {targets.map((t) => (
              <option key={t.site} value={t.site}>
                {t.site}
              </option>
            ))}
          </select>
        </div>
      )}
      <p>
        {fromRow.rawNames.length === 1 && fromRow.rawNames[0] === from ? (
          <>{q(from)} will become part of {q(target.site)}.</>
        ) : (
          <>
            The {counters} in {q(from)} ({nameList(fromRow.rawNames)}) will become part of {q(target.site)}.
          </>
        )}{' '}
        {q(target.site)} keeps its name and settings.
      </p>
      {diffs.length > 0 && (
        <div className="combine-diffs">
          <p className="combine-diffs-title">
            These settings are different. The settings of {q(target.site)} will be used:
          </p>
          <div className="table-wrap">
            <table className="data-table combine-diff-table">
              <thead>
                <tr>
                  <th scope="col">Setting</th>
                  <th scope="col">{from} (now)</th>
                  <th scope="col">{target.site} (kept)</th>
                </tr>
              </thead>
              <tbody>
                {diffs.map((d) => (
                  <tr key={d.label}>
                    <th scope="row">{d.label}</th>
                    <td>{d.from}</td>
                    <td>{d.into}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {converted > 0 && (
        <p>
          {converted === 1 ? '1 excluded date range' : `${converted} excluded date ranges`} for {q(from)} will apply only to
          its {counters}, so {converted === 1 ? 'it doesn’t' : 'they don’t'} remove good data from {q(target.site)}.
        </p>
      )}
      <p className="muted">You can separate the counters again later.</p>
      <div className="dialog-actions">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" icon="combine" onClick={() => onConfirm(from, target.site)}>
          Combine
        </Button>
      </div>
    </div>
  )
}

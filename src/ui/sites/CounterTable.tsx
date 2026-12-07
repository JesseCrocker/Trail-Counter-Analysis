/**
 * "Counters in your files" (SPEC §7.3): one row per name in a counter file, with a Site select that moves the
 * counter to another site or to a new one. There is no free-text rename here (sites are renamed in the Sites table).
 */
import { useEffect, useId, useRef, useState } from 'react'
import { formatTotal } from '../../lib/format'
import { compareNames, normalizeName } from '../../lib/names'
import { formatDateHuman } from '../../lib/time'
import type { RawNameInfo } from '../../lib/types'
import { plural } from '../../state/logic'
import { Badge, Button } from '../primitives'
import type { CounterRow } from './sitesModel'

const NEW_SITE = '\u0000new-site'

function dataAmount(info: RawNameInfo): string {
  const w = info.binHours
  if (w.length === 0 || (w.length === 1 && w[0] === 1)) return formatTotal(info.binCount)
  if (w.length === 1 && w[0] === 24) return plural(info.binCount, 'day')
  return plural(info.binCount, 'reading')
}

export function CounterTable({
  rows,
  siteNames,
  fileNames,
  onAssign,
  onNewSite,
}: {
  rows: CounterRow[]
  /** Current sites with data (select options). */
  siteNames: string[]
  fileNames: Map<string, string>
  /** Move a counter to an existing site. Returns an error message, or null. */
  onAssign: (row: CounterRow, site: string) => string | null
  /** Move a counter to a new site with this name. Returns an error message, or null. */
  onNewSite: (row: CounterRow, name: string) => string | null
}) {
  const captionId = useId()
  return (
    <div className="table-wrap sites-table-wrap" role="region" aria-labelledby={captionId} tabIndex={0}>
      <table className="data-table sites-table counters-table">
        <caption id={captionId} className="visually-hidden">
          Counters in your files
        </caption>
        <thead>
          <tr>
            <th scope="col">Name in counter file</th>
            <th scope="col">Site</th>
            <th scope="col">Serial number</th>
            <th scope="col">First record</th>
            <th scope="col">Last record</th>
            <th scope="col" className="num">
              Hours
            </th>
            <th scope="col" className="num">
              Files
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <CounterTableRow
              key={row.info.rawName}
              row={row}
              siteNames={siteNames}
              fileNames={fileNames}
              onAssign={onAssign}
              onNewSite={onNewSite}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function CounterTableRow({
  row,
  siteNames,
  fileNames,
  onAssign,
  onNewSite,
}: {
  row: CounterRow
  siteNames: string[]
  fileNames: Map<string, string>
  onAssign: (row: CounterRow, site: string) => string | null
  onNewSite: (row: CounterRow, name: string) => string | null
}) {
  const { info } = row
  const files = info.fileIds.map((id) => fileNames.get(id) ?? id)
  const options = [...new Set([...siteNames, row.site])].sort(compareNames)
  const [creating, setCreating] = useState(false)
  const noData = info.binCount === 0
  // When the new-site form closes, put focus back on the select (the form's buttons are gone).
  const selectRef = useRef<HTMLSelectElement>(null)
  const wasCreating = useRef(false)
  useEffect(() => {
    if (wasCreating.current && !creating) selectRef.current?.focus()
    wasCreating.current = creating
  }, [creating])
  return (
    <tr className={row.removed ? 'is-removed' : undefined}>
      <th scope="row" className="counters-name">
        <span className="counters-name-text">{info.rawName}</span>
        {row.isNew && (
          <Badge tone="new" title="Not in the project when it was last saved">
            New
          </Badge>
        )}
      </th>
      <td className="counters-site">
        {creating ? (
          <NewSiteForm
            row={row}
            onCancel={() => setCreating(false)}
            onCreate={(name) => {
              const err = onNewSite(row, name)
              if (err === null) setCreating(false)
              return err
            }}
          />
        ) : (
          <select
            ref={selectRef}
            className="select counters-select"
            aria-label={`Site for ${info.rawName}`}
            value={row.site}
            onChange={(e) => {
              const v = e.target.value
              if (v === NEW_SITE) setCreating(true)
              else onAssign(row, v)
            }}
          >
            {options.map((s) => (
              <option key={s} value={s}>
                {s === row.site && row.removed ? `${s} (removed)` : s}
              </option>
            ))}
            <option value={NEW_SITE}>New site…</option>
          </select>
        )}
      </td>
      <td className="num-text">{info.serials.length ? info.serials.join(', ') : <span className="muted">None</span>}</td>
      <td className="nowrap">{info.first !== null ? formatDateHuman(info.first) : '–'}</td>
      <td className="nowrap">{info.last !== null ? formatDateHuman(info.last) : '–'}</td>
      <td className="num">{noData ? <span className="muted">No data</span> : dataAmount(info)}</td>
      <td className="num">
        <span title={files.join('\n')}>{files.length}</span>
        {files.length > 0 && <span className="visually-hidden">: {files.join(', ')}</span>}
      </td>
    </tr>
  )
}

function NewSiteForm({
  row,
  onCreate,
  onCancel,
}: {
  row: CounterRow
  onCreate: (name: string) => string | null
  onCancel: () => void
}) {
  const id = useId()
  const raw = row.info.rawName
  // Suggest the counter's own name when it isn't already the site's name.
  const [value, setValue] = useState(normalizeName(raw) === row.site ? '' : raw)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])
  const submit = () => setError(onCreate(value))
  return (
    <div className="new-site">
      <label className="visually-hidden" htmlFor={id}>
        Name for the new site for {raw}
      </label>
      <div className="new-site-row">
        <input
          ref={inputRef}
          id={id}
          className="input new-site-input"
          value={value}
          placeholder="New site name"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-err` : undefined}
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              submit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              onCancel()
            }
          }}
        />
        <Button size="sm" variant="primary" onClick={submit}>
          Create
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {error && (
        <p className="sites-error" id={`${id}-err`} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

/**
 * "Sites" table (SPEC §7.3): the site name is editable here and only here; combined counters (with Separate);
 * Divide counts by 2; Include in All-sites totals; the overlap policy (only where two counters overlapped); notes;
 * Combine into…; Remove (leaves the site out of every result; restored from the "Removed sites" list).
 */
import { useEffect, useId, useRef, useState } from 'react'
import { formatTotal } from '../../lib/format'
import { normalizeName } from '../../lib/names'
import type { DeviceOverlapPolicy, SiteSettings } from '../../lib/types'
import { Icon } from '../icons'
import { Button } from '../primitives'
import {
  HALVE_HELP,
  HALVE_LABEL,
  INCLUDE_HELP,
  INCLUDE_LABEL,
  OVERLAP_HELP,
  OVERLAP_LABEL,
  OVERLAP_OPTIONS,
  q,
  type SiteRow,
} from './sitesModel'

export interface SiteTableHandlers {
  /** Rename a site. Returns an error message, or null. */
  onRename: (row: SiteRow, to: string) => string | null
  onSettings: (row: SiteRow, patch: Partial<SiteSettings>) => void
  onSeparate: (row: SiteRow, rawName: string) => void
  /** Open the combine flow (target null = let the user choose). */
  onCombine: (row: SiteRow, into: string | null) => void
  /** Leave the site out of every result. */
  onRemove: (row: SiteRow) => void
}

function showsOverlap(row: SiteRow): boolean {
  return row.deviceOverlapHours > 0 || row.settings.deviceOverlap !== 'one'
}

export function SiteTable({ rows, handlers }: { rows: SiteRow[]; handlers: SiteTableHandlers }) {
  const captionId = useId()
  const halveHelpId = useId()
  const includeHelpId = useId()
  const overlapHelpId = useId()
  const anyOverlap = rows.some(showsOverlap)
  return (
    <>
      <dl className="sites-help">
        <div>
          <dt>{HALVE_LABEL}</dt>
          <dd id={halveHelpId}>{HALVE_HELP}.</dd>
        </div>
        <div>
          <dt>{INCLUDE_LABEL}</dt>
          <dd id={includeHelpId}>{INCLUDE_HELP}.</dd>
        </div>
        {anyOverlap && (
          <div>
            <dt>{OVERLAP_LABEL}</dt>
            <dd id={overlapHelpId}>{OVERLAP_HELP}</dd>
          </div>
        )}
      </dl>
      <div className="table-wrap sites-table-wrap" role="region" aria-labelledby={captionId} tabIndex={0}>
        <table className="data-table sites-table site-settings-table">
          <caption id={captionId} className="visually-hidden">
            Sites and their settings
          </caption>
          <thead>
            <tr>
              <th scope="col">Site</th>
              <th scope="col">Counters</th>
              <th scope="col">{HALVE_LABEL}</th>
              <th scope="col">{INCLUDE_LABEL}</th>
              {anyOverlap && <th scope="col">{OVERLAP_LABEL}</th>}
              <th scope="col">Notes</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <SiteTableRow
                key={row.key}
                row={row}
                rows={rows}
                handlers={handlers}
                anyOverlap={anyOverlap}
                helpIds={{ halve: halveHelpId, include: includeHelpId, overlap: overlapHelpId }}
              />
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

function SiteTableRow({
  row,
  rows,
  handlers,
  anyOverlap,
  helpIds,
}: {
  row: SiteRow
  rows: SiteRow[]
  handlers: SiteTableHandlers
  anyOverlap: boolean
  helpIds: { halve: string; include: string; overlap: string }
}) {
  const combined = row.rawNames.length > 1
  return (
    <tr>
      <th scope="row" className="site-name-cell">
        <SiteName row={row} rows={rows} handlers={handlers} />
      </th>
      <td className="site-counters-cell" data-label="Counters">
        <ul className="chips" aria-label={`Counters in ${row.site}`}>
          {row.rawNames.map((raw) => (
            <li key={raw} className="chip">
              <span className="chip-text">{raw}</span>
              {combined && (
                <button
                  type="button"
                  className="chip-action"
                  onClick={() => handlers.onSeparate(row, raw)}
                  aria-label={`Separate ${q(raw)} from ${q(row.site)}`}
                  title={`Separate ${q(raw)} into its own site`}
                >
                  <Icon name="split" size={14} />
                  <span>Separate</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      </td>
      <td className="site-toggle-cell" data-label={HALVE_LABEL}>
        <CellToggle
          checked={row.settings.halve}
          label={`${HALVE_LABEL} for ${row.site}`}
          describedBy={helpIds.halve}
          onChange={(v) => handlers.onSettings(row, { halve: v })}
        />
      </td>
      <td className="site-toggle-cell" data-label={INCLUDE_LABEL}>
        <CellToggle
          checked={row.settings.includeInAll}
          label={`${INCLUDE_LABEL} for ${row.site}`}
          describedBy={helpIds.include}
          onChange={(v) => handlers.onSettings(row, { includeInAll: v })}
        />
      </td>
      {anyOverlap && (
        <td className="site-overlap-cell" data-label={OVERLAP_LABEL}>
          {showsOverlap(row) ? (
            <OverlapSelect row={row} describedBy={helpIds.overlap} onChange={(v) => handlers.onSettings(row, { deviceOverlap: v })} />
          ) : (
            <span className="muted" aria-label="No overlapping counters">
              –
            </span>
          )}
        </td>
      )}
      <td className="site-notes-cell" data-label="Notes">
        <NotesInput row={row} onCommit={(notes) => handlers.onSettings(row, { notes })} />
      </td>
      <td className="site-actions-cell">
        <div className="site-actions">
          {rows.length > 1 && (
            <Button size="sm" icon="combine" onClick={() => handlers.onCombine(row, null)} aria-label={`Combine ${q(row.site)} into another site`}>
              Combine into…
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            onClick={() => handlers.onRemove(row)}
            aria-label={`Remove ${q(row.site)} from the results`}
            title="Leave this site out of every chart, table and download. You can restore it."
          >
            Remove
          </Button>
        </div>
      </td>
    </tr>
  )
}

/* ---------------------------------------------------------------- Site name (inline edit) */

/** Messages from config operations don't all end with a full stop. */
function sentence(s: string): string {
  return /[.!?]$/.test(s) ? s : `${s}.`
}

function SiteName({ row, rows, handlers }: { row: SiteRow; rows: SiteRow[]; handlers: SiteTableHandlers }) {
  const id = useId()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(row.site)
  const [error, setError] = useState<{ message: string; conflict: string | null } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const editRef = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(false)

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus()
      inputRef.current?.select()
    } else if (wasEditing.current) {
      editRef.current?.focus()
    }
    wasEditing.current = editing
  }, [editing])

  const start = () => {
    setValue(row.site)
    setError(null)
    setEditing(true)
  }
  const cancel = () => {
    setError(null)
    setEditing(false)
  }
  const save = () => {
    const to = normalizeName(value)
    if (to === row.site) {
      cancel()
      return
    }
    const err = handlers.onRename(row, value)
    if (err === null) {
      setError(null)
      setEditing(false)
      return
    }
    const conflict = rows.find((r) => r.site !== row.site && r.site === to)?.site ?? null
    setError({ message: err, conflict })
  }

  if (!editing) {
    return (
      <span className="site-name">
        <span className="site-name-text">{row.site}</span>
        <button
          ref={editRef}
          type="button"
          className="icon-btn icon-btn-sm site-name-edit"
          aria-label={`Rename site ${row.site}`}
          title="Rename site"
          onClick={start}
        >
          <Icon name="edit" size={16} />
        </button>
      </span>
    )
  }
  return (
    <div className="site-rename">
      <label className="visually-hidden" htmlFor={id}>
        New name for site {row.site}
      </label>
      <div className="site-rename-row">
        <input
          ref={inputRef}
          id={id}
          className="input site-rename-input"
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-err` : undefined}
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              save()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancel()
            }
          }}
        />
        <Button size="sm" variant="primary" onClick={save}>
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={cancel}>
          Cancel
        </Button>
      </div>
      {error && (
        <div className="sites-error" id={`${id}-err`} role="alert">
          <p>{sentence(error.message)}</p>
          {error.conflict && (
            <>
              <p>To put these counters together, combine the sites instead.</p>
              <Button
                size="sm"
                icon="combine"
                onClick={() => {
                  const into = error.conflict as string
                  cancel()
                  handlers.onCombine(row, into)
                }}
              >
                Combine into {q(error.conflict)}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

/* ---------------------------------------------------------------- Cells */

/** Switch for a table cell: the visible header labels the column; the accessible name names the site. */
function CellToggle({
  checked,
  onChange,
  label,
  describedBy,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  describedBy: string
}) {
  const id = useId()
  return (
    <label className="toggle cell-toggle" htmlFor={id}>
      <input id={id} type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby={describedBy} />
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
      <span className="cell-toggle-state" aria-hidden="true">
        {checked ? 'On' : 'Off'}
      </span>
      <span className="visually-hidden">{label}</span>
    </label>
  )
}

function OverlapSelect({ row, describedBy, onChange }: { row: SiteRow; describedBy: string; onChange: (v: DeviceOverlapPolicy) => void }) {
  const id = useId()
  return (
    <div className="site-overlap">
      <label className="visually-hidden" htmlFor={id}>
        {OVERLAP_LABEL} at {row.site}
      </label>
      <select
        id={id}
        className="select site-overlap-select"
        value={row.settings.deviceOverlap}
        aria-describedby={`${describedBy} ${id}-hours`}
        onChange={(e) => onChange(e.target.value as DeviceOverlapPolicy)}
      >
        {OVERLAP_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <span className="field-help" id={`${id}-hours`}>
        {row.deviceOverlapHours > 0
          ? `${formatTotal(row.deviceOverlapHours)} ${row.deviceOverlapHours === 1 ? 'hour' : 'hours'} where two counters overlap`
          : 'No overlapping hours right now'}
      </span>
    </div>
  )
}

function NotesInput({ row, onCommit }: { row: SiteRow; onCommit: (notes: string) => void }) {
  const saved = row.settings.notes ?? ''
  const [value, setValue] = useState(saved)
  // Follow outside changes (another edit, a restore) while not typing.
  const [seen, setSeen] = useState(saved)
  if (saved !== seen) {
    setSeen(saved)
    setValue(saved)
  }
  const commit = () => {
    if (value !== saved) onCommit(value)
  }
  return (
    <input
      className="input site-notes-input"
      value={value}
      placeholder="Optional"
      aria-label={`Notes for ${row.site}`}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        } else if (e.key === 'Escape') {
          setValue(saved)
        }
      }}
    />
  )
}

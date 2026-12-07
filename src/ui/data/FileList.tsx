/** Loaded files (SPEC §7.2) and inputs that were not used, shown inline with a reason. */
import { useState } from 'react'
import type { FileSummary, LogSummary } from '../../engine/protocol'
import { formatTotal } from '../../lib/format'
import { formatDateHuman, parseIsoLocal } from '../../lib/time'
import {
  binUnit,
  countIssues,
  fileStatsLine,
  formatBytes,
  formatDayRange,
  hasNoCounters,
  issueCountsText,
  isSampleFileName,
  NO_COUNTER_DATA_TEXT,
  plural,
  topLevel,
} from '../../state/logic'
import { useApp } from '../../state/store'
import { Icon } from '../icons'
import { Badge, IconButton } from '../primitives'
import { LevelBadge } from './QualityPanel'
import './data.css'

function binLabel(binHours: number): string {
  if (binHours === 1) return 'hour'
  if (binHours === 24) return 'day'
  return `${binHours}-hour reading`
}

function LogLine({ log }: { log: LogSummary }) {
  let detail: string
  if (log.rejected) detail = 'not used (see Data quality)'
  else if (log.bins === 0) detail = log.noDataCollected ? 'no data collected' : 'no data rows'
  else {
    const range = log.first !== null && log.last !== null ? formatDayRange(log.first, log.last) : ''
    detail = `${range}${range ? ' · ' : ''}${plural(log.bins, binLabel(log.binHours))}`
  }
  return (
    <li className="file-log">
      <span className="file-log-name">{log.rawName}</span>
      {log.serial && <span className="file-log-serial">serial {log.serial}</span>}
      <span className="file-log-detail">{detail}</span>
      {log.timestampMode && <Badge tone="warning">Timestamp files: support is new, check results</Badge>}
      {log.quarantined > 0 && (
        <span className="file-log-detail">
          {formatTotal(log.quarantined)} set aside (dates look wrong)
        </span>
      )}
    </li>
  )
}

/**
 * Remove a file and keep keyboard focus in the page: the removed button disappears, so focus moves to the next (or
 * previous) file's Remove button, else the Data card heading, else the main region (the landing, after the last file).
 */
async function removeAndRefocus(removeFile: (id: string) => Promise<void>, id: string, button: HTMLElement) {
  const item = button.closest('li.file-item')
  const neighbour = (item?.nextElementSibling ?? item?.previousElementSibling)?.querySelector<HTMLElement>('.file-remove') ?? null
  await removeFile(id)
  // Let React commit the new snapshot before moving focus.
  requestAnimationFrame(() => {
    const active = document.activeElement
    if (active && active !== document.body && active.isConnected && active !== button) return // the user moved on
    const target =
      (neighbour?.isConnected ? neighbour : null) ??
      document.querySelector<HTMLElement>('#step-data .card-toggle') ??
      document.getElementById('main')
    target?.focus()
  })
}

function FileItem({ file, onShowQuality }: { file: FileSummary; onShowQuality: () => void }) {
  const { actions } = useApp()
  const counts = countIssues(file.issues)
  const top = topLevel(counts)
  const added = parseIsoLocal(file.addedAt)
  return (
    <li className="file-item">
      <div className="file-head">
        <Icon name="file" className="file-icon" />
        <div className="file-title">
          <span className="file-name">{file.name}</span>
          <span className="file-badges">
            {isSampleFileName(file.name) && (
              <Badge tone="new">
                <Icon name="sparkle" size={12} />
                Synthetic example data
              </Badge>
            )}
            {file.inProject ? <Badge tone="neutral">In saved project</Badge> : <Badge tone="info">Added this session</Badge>}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm file-remove"
          onClick={(e) => void removeAndRefocus(actions.removeFile, file.id, e.currentTarget)}
          aria-label={`Remove ${file.name}`}
        >
          <Icon name="trash" size={16} />
          <span>Remove</span>
        </button>
      </div>
      <p className="file-meta">
        {formatBytes(file.size)}
        {added !== null && ` · added ${formatDateHuman(added)}`}
      </p>
      {file.logs.length > 0 && (
        <div className="file-section">
          <p className="file-section-label">Counters in this file</p>
          <ul className="file-logs">
            {file.logs.map((l) => (
              <LogLine key={l.index} log={l} />
            ))}
          </ul>
        </div>
      )}
      {hasNoCounters(file) ? (
        <p className="file-stats">{NO_COUNTER_DATA_TEXT}.</p>
      ) : (
        file.stats && <p className="file-stats">{fileStatsLine(file.stats, binUnit(file.logs))}</p>
      )}
      {top && (
        <button type="button" className="file-issues" onClick={onShowQuality}>
          <LevelBadge level={top} />
          <span>{issueCountsText(counts)}</span>
          <span className="file-issues-link">See Data quality</span>
        </button>
      )}
    </li>
  )
}

export function FileList({ files, onShowQuality }: { files: FileSummary[]; onShowQuality: () => void }) {
  return (
    <ul className="file-list" aria-label="Loaded files">
      {files.map((f) => (
        <FileItem key={f.id} file={f} onShowQuality={onShowQuality} />
      ))}
    </ul>
  )
}

type Rejected = { name: string; reason: string }

const rejectedKey = (r: Rejected) => `${r.name}\u0000${r.reason}`

/** "notes.txt was not used: Not a recognised counter file." / "2 files were not used: a.txt, b.txt." */
function rejectedAnnouncement(items: Rejected[]): string {
  if (items.length === 1) return `${items[0].name} was not used: ${items[0].reason}`
  return `${items.length} files were not used: ${items.map((r) => r.name).join(', ')}. The reasons are listed with the files.`
}

/**
 * What the polite live region says about rejected inputs. It speaks when a load adds rejections (new entries, or a
 * file rejected again, which moves to the end of the list) and stays quiet when entries are dismissed or cleared.
 */
function useRejectedAnnouncement(rejected: Rejected[]): string {
  const [prev, setPrev] = useState(rejected)
  const [text, setText] = useState('')
  if (prev !== rejected) {
    setPrev(rejected)
    // Loads only ever add (mergeRejected); dismissing and starting over only remove.
    if (rejected.length > 0 && rejected.length >= prev.length) {
      const before = prev.map(rejectedKey)
      let fresh = rejected.filter((r, i) => before[i] !== rejectedKey(r))
      if (fresh.length === 0) fresh = rejected.slice(-1)
      const next = rejectedAnnouncement(fresh)
      // A repeat of the same words is still a new event: vary the text invisibly so it is read again.
      setText(next === text.replace(/\u00a0$/, '') && !text.endsWith('\u00a0') ? `${next}\u00a0` : next)
    }
  }
  return text
}

/**
 * Polite live region for rejected inputs, mounted once for the whole app (App.tsx) so it exists before the first pick
 * and still speaks while the landing is replaced by the Data card, or while the Data card is collapsed.
 */
export function RejectedAnnouncer() {
  const { state } = useApp()
  const announcement = useRejectedAnnouncement(state.rejected)
  return (
    <p className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
      {announcement}
    </p>
  )
}

/** Inputs that couldn't be used (per file, with reason and a dismiss button). Announced by RejectedAnnouncer. */
export function RejectedFiles() {
  const { state, actions } = useApp()
  if (state.rejected.length === 0) return null
  return (
    <div className="rejected" role="region" aria-label="Files not used">
      <p className="rejected-title">
        <Icon name="alert" size={16} />
        {state.rejected.length === 1 ? '1 file was not used' : `${state.rejected.length} files were not used`}
      </p>
      <ul className="rejected-list">
        {state.rejected.map((r) => (
          <li key={rejectedKey(r)} className="rejected-item">
            <div className="rejected-text">
              <span className="rejected-name">{r.name}</span>
              <span className="rejected-reason">{r.reason}</span>
            </div>
            <IconButton icon="x" size="sm" label={`Remove ${r.name} from this list`} onClick={() => actions.dismissRejected(r.name)} />
          </li>
        ))}
      </ul>
    </div>
  )
}

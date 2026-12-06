/**
 * Saved exclusions (SPEC §7.4): target, date range, reason, source badge, removed users/hours, and Show / Edit /
 * Delete (with an inline confirmation).
 */
import { useId, useState } from 'react'
import { exclusionRangeMs } from '../../lib/config'
import type { Exclusion, SiteTimeline } from '../../lib/types'
import { Badge, Button } from '../primitives'
import { exclusionKey, formatRange, rangeSummary, removedByExclusion, targetLabel, type SiteRef } from './logic'

interface Props {
  exclusions: readonly Exclusion[]
  sites: readonly SiteRef[]
  timelines: readonly SiteTimeline[]
  /** Exclusions already reflected in the timelines (same id, target and range); others show "Updating…". */
  computedKeys: ReadonlySet<string>
  editingId: string | null
  onShow: (ex: Exclusion) => void
  onEdit: (ex: Exclusion) => void
  onDelete: (ex: Exclusion) => void
}

export function ExclusionList({ exclusions, sites, timelines, computedKeys, editingId, onShow, onEdit, onDelete }: Props) {
  const sorted = exclusions
    .map((ex) => ({ ex, range: exclusionRangeMs(ex) }))
    .sort((a, b) => (a.range?.start ?? 0) - (b.range?.start ?? 0))
  return (
    <ul className="exc-list">
      {sorted.map(({ ex, range }) => (
        <ExclusionItem
          key={ex.id}
          ex={ex}
          label={targetLabel(ex.appliesTo, sites)}
          rangeText={range ? formatRange(range) : `${ex.start} – ${ex.end} (dates not readable)`}
          stats={
            !range
              ? 'This range is ignored because its dates are not readable.'
              : !computedKeys.has(exclusionKey(ex))
                ? 'Updating…'
                : (() => {
                    const u = removedByExclusion(ex, sites, timelines)
                    return rangeSummary(range, u?.users ?? 0, u?.daysWithData ?? 0, false)
                  })()
          }
          editing={editingId === ex.id}
          onShow={() => onShow(ex)}
          onEdit={() => onEdit(ex)}
          onDelete={() => onDelete(ex)}
        />
      ))}
    </ul>
  )
}

function ExclusionItem({
  ex,
  label,
  rangeText,
  stats,
  editing,
  onShow,
  onEdit,
  onDelete,
}: {
  ex: Exclusion
  label: string
  rangeText: string
  stats: string
  editing: boolean
  onShow: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const id = useId()
  const [confirming, setConfirming] = useState(false)
  const titleId = `${id}-title`
  return (
    <li className={`exc-item${editing ? ' is-editing' : ''}`}>
      <div className="exc-item-main">
        <div className="exc-item-title" id={titleId}>
          <strong>{label}</strong>
          <span className="exc-item-range">{rangeText}</span>
        </div>
        <div className="exc-item-meta">
          {ex.source === 'suggestion' && <Badge tone="info">Suggested</Badge>}
          {editing && <Badge tone="new">Editing</Badge>}
          <span className="exc-item-stats">{stats}</span>
        </div>
        {ex.reason && <p className="exc-item-reason">{ex.reason}</p>}
      </div>
      {confirming ? (
        <div className="exc-item-confirm" role="group" aria-labelledby={`${id}-confirm`}>
          <span id={`${id}-confirm`}>Delete this exclusion? Its data comes back into the report.</span>
          <div className="exc-item-actions">
            <Button
              size="sm"
              variant="danger"
              icon="trash"
              aria-describedby={titleId}
              onClick={() => {
                setConfirming(false)
                onDelete()
              }}
            >
              Delete
            </Button>
            <Button size="sm" variant="ghost" autoFocus onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </div>
        </div>
      ) : (
        <div className="exc-item-actions">
          <Button size="sm" variant="ghost" icon="chart" aria-describedby={titleId} onClick={onShow}>
            Show
          </Button>
          <Button size="sm" variant="ghost" icon="edit" aria-describedby={titleId} onClick={onEdit}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" icon="trash" aria-describedby={titleId} onClick={() => setConfirming(true)}>
            Delete
          </Button>
        </div>
      )}
    </li>
  )
}

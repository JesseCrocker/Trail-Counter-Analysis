/**
 * Data quality panel (SPEC §7.1): snapshot.issues grouped by site, then kind, in plain language with each item's
 * effect. Levels are always shown with an icon and a text label (never colour alone).
 */
import { useId, useMemo, useState } from 'react'
import type { IssueLevel, QualityIssue } from '../../lib/types'
import {
  countIssues,
  groupIssues,
  issueCountsText,
  issueSpanText,
  LEVEL_LABEL,
  type IssueGroup,
  type IssueKindGroup,
} from '../../state/logic'
import { Icon } from '../icons'
import './data.css'

const LEVEL_TONE: Record<IssueLevel, 'danger' | 'warning' | 'info'> = { error: 'danger', warning: 'warning', info: 'info' }

/** Icon + text label for an issue level. */
export function LevelBadge({ level, text }: { level: IssueLevel; text?: string }) {
  return (
    <span className={`badge badge-${LEVEL_TONE[level]} level-badge`}>
      <Icon name={level === 'info' ? 'info' : 'alert'} size={13} />
      {text ?? LEVEL_LABEL[level]}
    </span>
  )
}

function issueMeta(i: QualityIssue): string {
  const parts: string[] = []
  if (i.fileName) parts.push(i.fileName)
  if (i.firstLine !== undefined) {
    parts.push(i.lastLine !== undefined && i.lastLine !== i.firstLine ? `lines ${i.firstLine}–${i.lastLine}` : `line ${i.firstLine}`)
  }
  const span = issueSpanText(i)
  if (span) parts.push(span)
  return parts.join(' · ')
}

const ITEM_LIMIT = 8

function KindBlock({ kind }: { kind: IssueKindGroup }) {
  const [all, setAll] = useState(false)
  const shown = all ? kind.issues : kind.issues.slice(0, ITEM_LIMIT)
  return (
    <div className="quality-kind">
      <h5 className="quality-kind-title">
        <span>{kind.label}</span>
        <span className="quality-kind-count">({kind.issues.length})</span>
      </h5>
      <ul className="quality-items">
        {shown.map((i, idx) => {
          const meta = issueMeta(i)
          return (
            <li key={idx} className="quality-item">
              <LevelBadge level={i.level} />
              <div className="quality-item-text">
                <p className="quality-message">{i.message}</p>
                {meta && <p className="quality-meta">{meta}</p>}
              </div>
            </li>
          )
        })}
      </ul>
      {kind.issues.length > ITEM_LIMIT && (
        <button type="button" className="link-btn" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? 'Show fewer' : `Show all ${kind.issues.length}`}
        </button>
      )}
    </div>
  )
}

function GroupBlock({ group, defaultOpen }: { group: IssueGroup; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const bodyId = useId()
  return (
    <div className="quality-group">
      <h4 className="quality-group-title">
        <button type="button" className="quality-group-toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={16} />
          <span className="quality-group-name">{group.label}</span>
          <span className="quality-group-counts">{issueCountsText(group.counts)}</span>
        </button>
      </h4>
      {open && (
        <div id={bodyId} className="quality-group-body">
          {group.kinds.map((k) => (
            <KindBlock key={k.kind} kind={k} />
          ))}
        </div>
      )}
    </div>
  )
}

export function QualityPanel({
  issues,
  open,
  onOpenChange,
}: {
  issues: QualityIssue[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const counts = useMemo(() => countIssues(issues), [issues])
  const groups = useMemo(() => groupIssues(issues), [issues])
  const bodyId = useId()
  return (
    <section className="quality" id="data-quality" aria-labelledby="data-quality-title">
      <div className="quality-header">
        <h3 className="quality-title" id="data-quality-title">
          <button
            type="button"
            className="quality-toggle"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => onOpenChange(!open)}
            disabled={issues.length === 0}
          >
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={18} />
            <span>Data quality</span>
          </button>
        </h3>
        <div className="quality-summary">
          {issues.length === 0 ? (
            <span className="badge badge-success level-badge">
              <Icon name="check" size={13} />
              No problems found
            </span>
          ) : (
            (['error', 'warning', 'info'] as const)
              .filter((l) => counts[l] > 0)
              .map((l) => (
                <LevelBadge
                  key={l}
                  level={l}
                  text={issueCountsText({ error: 0, warning: 0, info: 0, [l]: counts[l] })}
                />
              ))
          )}
        </div>
      </div>
      {open && issues.length > 0 && (
        <div id={bodyId} className="quality-body">
          <p className="quality-intro">
            Notes about your files, grouped by site. Nothing here changes your files; each note says how the data is
            treated.
          </p>
          {groups.map((g) => (
            <GroupBlock key={g.key} group={g} defaultOpen={groups.length <= 3 || g.level !== 'info'} />
          ))}
        </div>
      )}
    </section>
  )
}

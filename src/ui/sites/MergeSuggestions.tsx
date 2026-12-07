/**
 * Merge suggestions with evidence (SPEC §6.4, §7.3): the two names, why they look alike, serials, date ranges and
 * aligned daily sparklines, with Combine and Not the same (persisted in dismissedSuggestions).
 */
import { useId } from 'react'
import { formatDateHuman } from '../../lib/time'
import type { MergeSuggestion } from '../../lib/types'
import { formatDayRange } from '../../state/logic'
import { Badge, Button } from '../primitives'
import { RangeBar, Sparkline } from './Sparkline'
import { amountText, maxDaily, q, type EvidenceName, type MergeView } from './sitesModel'

const REASON_LABEL: Record<MergeSuggestion['reason'], string> = {
  'normalised-equal': 'Same name, written differently',
  'similar-spelling': 'Similar spelling',
  'same-serial': 'Same counter, two names',
}

export function MergeSuggestions({
  views,
  onCombine,
  onDismiss,
}: {
  views: MergeView[]
  onCombine: (view: MergeView) => void
  onDismiss: (view: MergeView) => void
}) {
  const headingId = useId()
  if (views.length === 0) return null
  return (
    <section className="merge" aria-labelledby={headingId}>
      <h3 className="sites-heading" id={headingId}>
        {views.length === 1 ? 'Suggestion: these may be the same counter' : `Suggestions: ${views.length} pairs may be the same counter`}
      </h3>
      <ul className="merge-list">
        {views.map((v) => (
          <MergeItem key={v.suggestion.id} view={v} onCombine={onCombine} onDismiss={onDismiss} />
        ))}
      </ul>
    </section>
  )
}

function MergeItem({ view, onCombine, onDismiss }: { view: MergeView; onCombine: (v: MergeView) => void; onDismiss: (v: MergeView) => void }) {
  const { suggestion: s, names, domain } = view
  const yMax = maxDaily(names.map((n) => n.days))
  const titleId = useId()
  return (
    <li className="merge-item" aria-labelledby={titleId}>
      <div className="merge-head">
        <h4 className="merge-title" id={titleId}>
          {q(s.a)} and {q(s.b)}
        </h4>
        <span className="merge-badges">
          <Badge tone="info">{REASON_LABEL[s.reason]}</Badge>
          {view.involvesNew && <Badge tone="new">New name</Badge>}
        </span>
      </div>
      <p className="merge-message">{s.message}</p>
      <div className="merge-evidence">
        {names.map((n) => (
          <EvidenceRow key={n.rawName} name={n} domain={domain} yMax={yMax} />
        ))}
        {domain && (
          <div className="merge-axis" aria-hidden="true">
            <span />
            <span className="merge-axis-dates">
              <span>{formatDateHuman(domain[0])}</span>
              <span>{formatDateHuman(domain[1])}</span>
            </span>
          </div>
        )}
      </div>
      <div className="merge-actions">
        {view.fromSite !== null ? (
          <>
            <Button size="sm" variant="primary" icon="combine" onClick={() => onCombine(view)}>
              Combine into {q(view.intoSite)}
            </Button>
            <Button size="sm" onClick={() => onDismiss(view)}>
              Not the same
            </Button>
          </>
        ) : (
          <span className="muted small">Already in the same site.</span>
        )}
      </div>
    </li>
  )
}

function EvidenceRow({ name, domain, yMax }: { name: EvidenceName; domain: [number, number] | null; yMax: number }) {
  const range = name.first !== null && name.last !== null ? formatDayRange(name.first, name.last) : null
  const serials = name.serials.length ? `serial ${name.serials.join(', ')}` : 'no serial number'
  let chart = null
  if (domain && name.days) {
    chart = <Sparkline days={name.days} domain={domain} yMax={yMax} label={`Daily counts recorded as ${q(name.rawName)}${range ? `, ${range}` : ''}`} />
  } else if (domain && name.first !== null && name.last !== null) {
    chart = <RangeBar first={name.first} last={name.last} domain={domain} label={`Records from ${q(name.rawName)}: ${range}`} />
  }
  return (
    <div className="merge-row">
      <div className="merge-row-text">
        <span className="merge-row-name">{name.rawName}</span>
        <span className="merge-row-meta">
          {serials}
          {range ? ` · ${range}` : ''}
          {name.binCount > 0 ? ` · ${amountText(name.binCount, name.binHours)}` : ''}
        </span>
      </div>
      <div className="merge-row-chart">{chart}</div>
    </div>
  )
}

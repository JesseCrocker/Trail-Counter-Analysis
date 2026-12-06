/**
 * Suggested exclusions (SPEC §6.4, §7.4): unusual days the engine found. Nothing is applied automatically:
 * Exclude creates an exclusion (source "suggestion", reason pre-filled), Ignore remembers the dismissal.
 */
import { useId, useState } from 'react'
import { Button } from '../primitives'
import { formatRange, groupRange, suggestionExplanation, suggestionKindLabel, suggestionValueText, type SuggestionGroup } from './logic'

const INITIAL_SHOWN = 5

interface Props {
  groups: readonly SuggestionGroup[]
  focusId: string | null
  onExclude: (g: SuggestionGroup) => void
  onIgnore: (g: SuggestionGroup) => void
  onShow: (g: SuggestionGroup) => void
}

export function ExclusionSuggestions({ groups, focusId, onExclude, onIgnore, onShow }: Props) {
  const [showAll, setShowAll] = useState(false)
  const shown = showAll ? groups : groups.slice(0, INITIAL_SHOWN)
  return (
    <>
      <ul className="exc-sugg-list">
        {shown.map((g) => (
          <SuggestionItem key={g.id} g={g} focused={g.id === focusId} onExclude={onExclude} onIgnore={onIgnore} onShow={onShow} />
        ))}
      </ul>
      {groups.length > INITIAL_SHOWN && (
        <Button size="sm" variant="ghost" icon={showAll ? 'chevron-down' : 'chevron-right'} aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer suggestions' : `Show all ${groups.length} suggestions`}
        </Button>
      )}
    </>
  )
}

function SuggestionItem({
  g,
  focused,
  onExclude,
  onIgnore,
  onShow,
}: {
  g: SuggestionGroup
  focused: boolean
  onExclude: (g: SuggestionGroup) => void
  onIgnore: (g: SuggestionGroup) => void
  onShow: (g: SuggestionGroup) => void
}) {
  const id = useId()
  const r = groupRange(g)
  const titleId = `${id}-title`
  return (
    <li className={`exc-sugg${focused ? ' is-focused' : ''}`}>
      <div className="exc-sugg-head" id={titleId}>
        <span className="exc-sugg-kind">{suggestionKindLabel(g)}</span>
        <span className="exc-sugg-site">{g.site}</span>
        <span className="exc-sugg-range">{r ? formatRange(r) : g.start}</span>
      </div>
      <p className="exc-sugg-value">{suggestionValueText(g)}</p>
      <p className="exc-sugg-reason">{suggestionExplanation(g)}</p>
      <div className="exc-sugg-actions">
        <Button size="sm" variant="primary" icon="eye-off" aria-describedby={titleId} onClick={() => onExclude(g)}>
          Exclude
        </Button>
        <Button size="sm" aria-describedby={titleId} onClick={() => onIgnore(g)}>
          Ignore
        </Button>
        <Button size="sm" variant="ghost" icon="chart" aria-describedby={titleId} onClick={() => onShow(g)}>
          Show on timeline
        </Button>
      </div>
    </li>
  )
}

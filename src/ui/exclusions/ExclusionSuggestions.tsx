/**
 * Suggested exclusions (SPEC §6.4, §7.4): unusual days the engine found. Nothing is applied automatically:
 * Exclude creates an exclusion (source "suggestion", reason pre-filled), Ignore remembers the dismissal.
 * Ignored suggestions are listed separately (IgnoredSuggestions) with Exclude and Restore, which offers one for
 * review again. In both lists, high days and spike hours show a small chart of users per hour for the day(s) they
 * fall on, beside the text (SuggestionHours).
 */
import { useId, useMemo, useState, type ReactNode } from 'react'
import type { SuggestionDayProfile } from '../../lib/types'
import { Button } from '../primitives'
import {
  formatRange,
  groupDays,
  groupRange,
  profileKey,
  suggestionExplanation,
  suggestionKindLabel,
  suggestionValueText,
  type SuggestionGroup,
} from './logic'
import { SuggestionHours } from './SuggestionHours'

const INITIAL_SHOWN = 5

type GroupAction = (g: SuggestionGroup) => void
/** Hourly profiles of the suggested days by profileKey(site, date). */
type Profiles = ReadonlyMap<string, SuggestionDayProfile>

interface Props {
  groups: readonly SuggestionGroup[]
  profiles: Profiles
  focusId: string | null
  onExclude: GroupAction
  onIgnore: GroupAction
  onShow: GroupAction
}

export function ExclusionSuggestions({ groups, profiles, focusId, onExclude, onIgnore, onShow }: Props) {
  return (
    <SuggestionList
      groups={groups}
      profiles={profiles}
      focusId={focusId}
      noun="suggestions"
      actions={(g, titleId) => (
        <>
          <Button size="sm" variant="primary" icon="eye-off" aria-describedby={titleId} onClick={() => onExclude(g)}>
            Exclude
          </Button>
          <Button size="sm" aria-describedby={titleId} onClick={() => onIgnore(g)}>
            Ignore
          </Button>
          <ShowButton g={g} titleId={titleId} onShow={onShow} />
        </>
      )}
    />
  )
}

interface IgnoredProps {
  groups: readonly SuggestionGroup[]
  profiles: Profiles
  focusId: string | null
  onExclude: GroupAction
  onRestore: GroupAction
  onShow: GroupAction
}

/** Suggestions the user ignored: Exclude, Restore (back to the suggestions to review) and Show on timeline. */
export function IgnoredSuggestions({ groups, profiles, focusId, onExclude, onRestore, onShow }: IgnoredProps) {
  return (
    <SuggestionList
      groups={groups}
      profiles={profiles}
      focusId={focusId}
      noun="ignored suggestions"
      actions={(g, titleId) => (
        <>
          <Button size="sm" icon="eye-off" aria-describedby={titleId} onClick={() => onExclude(g)}>
            Exclude
          </Button>
          <Button size="sm" aria-describedby={titleId} onClick={() => onRestore(g)}>
            Restore
          </Button>
          <ShowButton g={g} titleId={titleId} onShow={onShow} />
        </>
      )}
    />
  )
}

function ShowButton({ g, titleId, onShow }: { g: SuggestionGroup; titleId: string; onShow: GroupAction }) {
  return (
    <Button size="sm" variant="ghost" icon="chart" aria-describedby={titleId} onClick={() => onShow(g)}>
      Show on timeline
    </Button>
  )
}

function SuggestionList({
  groups,
  profiles,
  focusId,
  noun,
  actions,
}: {
  groups: readonly SuggestionGroup[]
  profiles: Profiles
  focusId: string | null
  /** Plural noun for the show-all toggle ("suggestions", "ignored suggestions"). */
  noun: string
  actions: (g: SuggestionGroup, titleId: string) => ReactNode
}) {
  const [showAll, setShowAll] = useState(false)
  const shown = showAll ? groups : groups.slice(0, INITIAL_SHOWN)
  return (
    <>
      <ul className="exc-sugg-list">
        {shown.map((g) => (
          <SuggestionItem key={g.id} g={g} profiles={profiles} focused={g.id === focusId} actions={actions} />
        ))}
      </ul>
      {groups.length > INITIAL_SHOWN && (
        <Button size="sm" variant="ghost" icon={showAll ? 'chevron-down' : 'chevron-right'} aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
          {showAll ? `Show fewer ${noun}` : `Show all ${groups.length} ${noun}`}
        </Button>
      )}
    </>
  )
}

function SuggestionItem({
  g,
  profiles,
  focused,
  actions,
}: {
  g: SuggestionGroup
  profiles: Profiles
  focused: boolean
  actions: (g: SuggestionGroup, titleId: string) => ReactNode
}) {
  const id = useId()
  // Memoised on the group (stable until the suggestions change), so the chart isn't rebuilt on every render.
  const r = useMemo(() => groupRange(g), [g])
  const dayProfiles = useMemo(() => groupDays(g).flatMap((d) => profiles.get(profileKey(g.site, d)) ?? []), [g, profiles])
  const titleId = `${id}-title`
  const hasHours = dayProfiles.length > 0
  return (
    <li className={`exc-sugg${hasHours ? ' has-hours' : ''}${focused ? ' is-focused' : ''}`}>
      <div className="exc-sugg-head" id={titleId}>
        <span className="exc-sugg-kind">{suggestionKindLabel(g)}</span>
        <span className="exc-sugg-site">{g.site}</span>
        <span className="exc-sugg-range">{r ? formatRange(r) : g.start}</span>
      </div>
      <p className="exc-sugg-value">{suggestionValueText(g)}</p>
      <p className="exc-sugg-reason">{suggestionExplanation(g)}</p>
      {hasHours && (
        // Spike hours set their hours apart; a high day is suggested whole, so none of its hours stands out.
        <SuggestionHours site={g.site} profiles={dayProfiles} range={g.kind === 'spike-hour' ? r : null} />
      )}
      <div className="exc-sugg-actions">{actions(g, titleId)}</div>
    </li>
  )
}

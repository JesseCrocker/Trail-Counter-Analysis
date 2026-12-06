/**
 * Step 4 — Season (SPEC §4 Season, §7.5): preset, custom window, week numbering, summary, preset suggestion.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { dismissSuggestion, SEASON_PRESETS, seasonErrors, setSeason } from '../../lib/config'
import { formatTotal } from '../../lib/format'
import { seasonSuggestionId } from '../../lib/suggest'
import { MONTH_LONG } from '../../lib/time'
import type { SeasonConfig, SeasonPreset, WeekStart } from '../../lib/types'
import { seasonCardSummary, seasonListText, seasonSummary } from '../../state/logic'
import { useApp } from '../../state/store'
import { Icon } from '../icons'
import { Banner, Button, Card, Segmented, Select, Spinner } from '../primitives'
import './season.css'

const PRESET_OPTIONS: { value: SeasonPreset; label: string }[] = [
  { value: 'calendar', label: 'Calendar year' },
  { value: 'winter', label: 'Winter Nov–May' },
  { value: 'summer', label: 'Summer May–Oct' },
  { value: 'custom', label: 'Custom' },
]

const WEEK_OPTIONS: { value: WeekStart; label: string }[] = [
  { value: 'season', label: 'Weeks from season start' },
  { value: 'iso', label: 'ISO weeks (Mon–Sun)' },
]

const MONTH_OPTIONS = MONTH_LONG.map((m, i) => ({ value: String(i + 1), label: m }))
const DAY_OPTIONS = Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))

function sameSeason(a: SeasonConfig, b: SeasonConfig): boolean {
  return (
    a.preset === b.preset &&
    a.startMonth === b.startMonth &&
    a.startDay === b.startDay &&
    a.endMonth === b.endMonth &&
    a.endDay === b.endDay &&
    a.weekStart === b.weekStart
  )
}

function BoundaryFields({
  legend,
  month,
  day,
  onChange,
}: {
  legend: string
  month: number
  day: number
  onChange: (month: number, day: number) => void
}) {
  const id = useId()
  return (
    <fieldset className="season-boundary">
      <legend className="field-label">{legend}</legend>
      <div className="season-boundary-fields">
        <Select
          id={`${id}-m`}
          label={`${legend} month`}
          hideLabel
          value={String(month)}
          options={MONTH_OPTIONS}
          onChange={(v) => onChange(Number(v), day)}
        />
        <Select
          id={`${id}-d`}
          label={`${legend} day`}
          hideLabel
          value={String(day)}
          options={DAY_OPTIONS}
          onChange={(v) => onChange(month, Number(v))}
        />
      </div>
    </fieldset>
  )
}

export function SeasonCard() {
  const { state, actions } = useApp()
  const snap = state.snapshot
  const season = state.config.season
  const [open, setOpen] = useState(() => state.restored === null)
  const [seenRestored, setSeenRestored] = useState(state.restored)
  if (state.restored !== seenRestored) {
    setSeenRestored(state.restored)
    if (state.restored) setOpen(false)
  }
  /** Custom window being edited that isn't valid yet (not applied). */
  const [draft, setDraft] = useState<SeasonConfig | null>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  /** Apply / Ignore on the suggestion was used: move focus once its banner is gone. */
  const refocusAfterSuggestion = useRef(false)
  const suggestion = snap && season.preset === 'calendar' ? snap.seasonSuggestion : null

  // Apply removes the banner at once; Ignore when the recalculated snapshot arrives. Either way the button that had
  // focus disappears, so keep keyboard users in place on the (now) selected Season type option, unless they have
  // already moved on.
  useEffect(() => {
    if (suggestion || !refocusAfterSuggestion.current) return
    refocusAfterSuggestion.current = false
    const active = document.activeElement
    if (active && active !== document.body && active.isConnected) return
    controlsRef.current?.querySelector<HTMLInputElement>('.segmented input:checked')?.focus()
  }, [suggestion])

  if (!snap) return null

  const shown = draft ?? season
  const errors = draft ? seasonErrors(draft) : []
  const stale = state.computing || !sameSeason(snap.config.season, season)
  const summary = seasonSummary(snap.analysis)
  const seasonList = seasonListText(snap.analysis)

  const apply = (next: SeasonConfig) => {
    if (seasonErrors(next).length) {
      setDraft(next)
      return
    }
    setDraft(null)
    actions.updateConfig((c) => setSeason(c, next))
  }

  const onPreset = (p: SeasonPreset) => {
    setDraft(null)
    if (p === 'custom') actions.updateConfig((c) => setSeason(c, { ...c.season, preset: 'custom' }))
    else actions.updateConfig((c) => setSeason(c, { ...c.season, ...SEASON_PRESETS[p], preset: p }))
  }

  return (
    <Card
      id="step-season"
      step={4}
      title="Season"
      collapsible
      open={open}
      onOpenChange={setOpen}
      summary={seasonCardSummary(season)}
    >
      {suggestion && (
        <Banner
          level="info"
          title={suggestion.preset === 'winter' ? 'Suggestion: use the Winter season' : 'Suggestion: use the Summer season'}
          actions={
            <>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  refocusAfterSuggestion.current = true
                  actions.updateConfig((c) => setSeason(c, { ...c.season, ...SEASON_PRESETS[suggestion.preset], preset: suggestion.preset }))
                }}
              >
                Apply
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  refocusAfterSuggestion.current = true
                  actions.updateConfig((c) => dismissSuggestion(c, seasonSuggestionId(suggestion.preset)))
                }}
              >
                Ignore
              </Button>
            </>
          }
        >
          {suggestion.message}
        </Banner>
      )}

      <div className="season-controls" ref={controlsRef}>
        <div className="field">
          <span className="field-label">Season type</span>
          <Segmented label="Season type" value={shown.preset} options={PRESET_OPTIONS} onChange={onPreset} />
        </div>

        {shown.preset === 'custom' && (
          <div className="season-custom">
            <BoundaryFields
              legend="Starts"
              month={shown.startMonth}
              day={shown.startDay}
              onChange={(m, d) => apply({ ...shown, preset: 'custom', startMonth: m, startDay: d })}
            />
            <BoundaryFields
              legend="Ends"
              month={shown.endMonth}
              day={shown.endDay}
              onChange={(m, d) => apply({ ...shown, preset: 'custom', endMonth: m, endDay: d })}
            />
            <p className="field-help season-custom-help">Both days are included. A season can run across New Year (for example Oct 15 – Apr 15).</p>
          </div>
        )}
        {errors.length > 0 && (
          <div className="season-errors" role="alert">
            <Icon name="alert" size={16} />
            <div>
              {errors.map((e) => (
                <p key={e}>{e}</p>
              ))}
              <p className="season-errors-note">The season was not changed.</p>
            </div>
          </div>
        )}

        <div className="season-week">
          <Select
            label="Week numbering"
            value={season.weekStart}
            options={WEEK_OPTIONS}
            onChange={(v) => actions.updateConfig((c) => setSeason(c, { ...c.season, weekStart: v }))}
          />
        </div>
      </div>

      <div className={`season-summary${stale ? ' is-stale' : ''}`} aria-live="polite">
        {stale && (
          <span className="season-updating">
            <Spinner label="Updating" />
            Updating…
          </span>
        )}
        {summary.window ? <p className="season-window">{summary.window}</p> : <p className="season-window">No data falls in any season yet.</p>}
        {seasonList && <p className="season-list">{seasonList}</p>}
        <p className="season-outside">{summary.outside}</p>
        {summary.outsideBySite.length > 1 && (
          <ul className="season-outside-list">
            {summary.outsideBySite.map((o) => (
              <li key={o.site}>
                {o.site}: {formatTotal(o.value)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  )
}

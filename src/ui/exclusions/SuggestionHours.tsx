/**
 * Small hourly chart beside a high-day or spike-hour suggestion (SPEC §7.4): users in each hour of the day(s) the
 * suggestion touches, the spike hours set apart and a typical day nearby for comparison, so the user can tell a real
 * event (a race, a busy holiday) from a counter fault before choosing Exclude or Ignore. Sized to sit next to the
 * suggestion's text without making the row taller; the tooltip carries the figures.
 */
import { useMemo } from 'react'
import { EChart } from '../../charts/EChart'
import { buildSuggestionHoursOption, formatUsers, suggestionHoursAriaLabel, TYPICAL_DASH } from '../../charts/suggestionHoursOption'
import { CHART_THEMES, useResolvedTheme } from '../../charts/theme'
import { useMediaQuery } from '../report/useMediaQuery'
import type { SuggestionDayProfile } from '../../lib/types'
import { highlightedHours, type Range } from './logic'

export const SUGGESTION_CHART_HEIGHT = 92
/** Same breakpoint as the stacked layout in exclusions.css (chart under the text instead of beside it). */
const STACKED_QUERY = '(max-width: 640px)'

interface Props {
  site: string
  profiles: readonly SuggestionDayProfile[]
  /** Hours to set apart (spike hours); null for a high day, which is suggested whole. */
  range: Range | null
}

export function SuggestionHours({ site, profiles, range }: Props) {
  const theme = CHART_THEMES[useResolvedTheme()]
  // The tooltip goes beside the chart, over the text: left of it when side by side, above it when stacked.
  const placement = useMediaQuery(STACKED_QUERY) ? 'above' : 'left'
  const days = useMemo(
    () => profiles.map((profile) => ({ profile, highlight: range ? highlightedHours(range, profile.date) : null })),
    [profiles, range],
  )
  const hasHourly = profiles.some((p) => p.hours.some((v) => v !== null))
  const option = useMemo(
    () => (hasHourly ? buildSuggestionHoursOption({ days, theme, placement }) : null),
    [hasHourly, days, theme, placement],
  )

  if (!option) {
    const coarse = profiles.reduce((sum, p) => sum + p.coarseUsers, 0)
    return (
      <div className="exc-sugg-side">
        <p className="exc-sugg-note">
          No hour-by-hour counts: {formatUsers(coarse)} {coarse === 1 ? 'user was' : 'users were'} recorded as daily or multi-hour totals.
        </p>
      </div>
    )
  }

  const highlighted = days.some((d) => d.highlight !== null)
  const typical = profiles.some((p) => p.typical !== null)
  return (
    <div className="exc-sugg-side">
      <div className="exc-sugg-chart">
        <EChart option={option} height={SUGGESTION_CHART_HEIGHT} ariaLabel={suggestionHoursAriaLabel(site, days)} />
      </div>
      <ul className="exc-legend exc-sugg-legend" aria-label="Legend">
        <li>
          <span className="exc-key-box" style={{ background: theme.series[0] }} aria-hidden="true" />
          Users per hour
        </li>
        {highlighted && (
          <li>
            <span className="exc-key-box" style={{ background: theme.series[1] }} aria-hidden="true" />
            Suggested
          </li>
        )}
        {typical && (
          <li>
            <svg className="exc-key-dash" width="16" height="4" viewBox="0 0 16 4" aria-hidden="true" focusable="false">
              <line x1="1" y1="2" x2="15" y2="2" stroke={theme.other} strokeWidth="2" strokeLinecap="round" strokeDasharray={TYPICAL_DASH.join(' ')} />
            </svg>
            Typical day
          </li>
        )}
      </ul>
    </div>
  )
}

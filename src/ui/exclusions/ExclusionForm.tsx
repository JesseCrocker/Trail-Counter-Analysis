/**
 * Add / edit an exclusion (SPEC §7.4): target, whole-day range (first day + last day included) with an optional
 * "Include hours" switch, reason, and a live summary before saving.
 */
import { useId, type FormEvent, type RefObject } from 'react'
import { Button, Select, Toggle } from '../primitives'
import { END_HOUR_OPTIONS, START_HOUR_OPTIONS, type FormValues, type TargetOption } from './logic'

interface Props {
  mode: 'add' | 'edit'
  values: FormValues
  onChange: (values: FormValues) => void
  targets: TargetOption[]
  hours: { allowed: boolean; note: string | null }
  /** Live summary ("Feb 1–3, 2025 · 3 days · 72 hours · 1,234 users removed"), when the range is valid. */
  summary: string | null
  /** Problem with the range (shown once the user tried to save, or straight away for contradictions). */
  error: string | null
  /** Earliest / latest data day as "YYYY-MM-DD" (date picker bounds). */
  minDate?: string
  maxDate?: string
  onSave: () => void
  onCancel: () => void
  firstFieldRef?: RefObject<HTMLSelectElement | null>
}

export function ExclusionForm({ mode, values, onChange, targets, hours, summary, error, minDate, maxDate, onSave, onCancel, firstFieldRef }: Props) {
  const id = useId()
  const set = (patch: Partial<FormValues>) => onChange({ ...values, ...patch })
  const showHours = values.includeHours && hours.allowed
  const titleId = `${id}-title`
  const summaryId = `${id}-summary`

  const submit = (e: FormEvent) => {
    e.preventDefault()
    onSave()
  }

  return (
    <form className="exc-form" aria-labelledby={titleId} onSubmit={submit} noValidate>
      <h3 className="exc-form-title" id={titleId}>
        {mode === 'edit' ? 'Edit exclusion' : 'Add an exclusion'}
      </h3>

      <div className="exc-form-grid">
        <div className="field exc-field-target">
          <label className="field-label" htmlFor={`${id}-target`}>
            Exclude data from
          </label>
          <select
            ref={firstFieldRef}
            id={`${id}-target`}
            className="select"
            value={values.target}
            onChange={(e) => set({ target: e.target.value })}
          >
            {targets.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>

        <div className="exc-form-dates">
          <div className="field">
            <label className="field-label" htmlFor={`${id}-start`}>
              First day
            </label>
            <input
              id={`${id}-start`}
              className="input"
              type="date"
              value={values.startDate}
              min={minDate}
              max={maxDate}
              required
              onChange={(e) => {
                const startDate = e.target.value
                // Keep the range sensible: an empty or earlier last day follows the first day ("YYYY-MM-DD" sorts as text).
                const endDate = startDate && (!values.endDate || values.endDate < startDate) ? startDate : values.endDate
                set({ startDate, endDate })
              }}
            />
          </div>
          {showHours && (
            <Select
              label="Start time (first day)"
              value={String(values.startHour)}
              options={START_HOUR_OPTIONS}
              onChange={(v) => set({ startHour: Number(v) })}
            />
          )}
          <div className="field">
            <label className="field-label" htmlFor={`${id}-end`}>
              Last day (included)
            </label>
            <input
              id={`${id}-end`}
              className="input"
              type="date"
              value={values.endDate}
              min={values.startDate || minDate}
              max={maxDate}
              required
              onChange={(e) => set({ endDate: e.target.value })}
            />
          </div>
          {showHours && (
            <Select
              label="End time (last day)"
              value={String(values.endHour)}
              options={END_HOUR_OPTIONS}
              onChange={(v) => set({ endHour: Number(v) })}
            />
          )}
        </div>

        <div className="exc-form-hours">
          <Toggle
            label="Include hours"
            checked={showHours}
            disabled={!hours.allowed}
            onChange={(v) => set({ includeHours: v })}
            help={
              hours.note ??
              (showHours
                ? 'The range runs from the start time on the first day up to the end time on the last day.'
                : 'Whole days are excluded unless you include hours.')
            }
          />
        </div>

        <div className="field exc-field-reason">
          <label className="field-label" htmlFor={`${id}-reason`}>
            Reason (optional)
          </label>
          <input
            id={`${id}-reason`}
            className="input"
            type="text"
            value={values.reason}
            maxLength={300}
            placeholder="For example: counter knocked over"
            onChange={(e) => set({ reason: e.target.value })}
          />
        </div>
      </div>

      <p className={`exc-form-summary${error ? ' is-error' : summary ? '' : ' is-empty'}`} id={summaryId} aria-live="polite">
        {error ?? summary ?? 'Choose the first and last day, or drag across the timeline.'}
      </p>

      <div className="exc-form-actions">
        <Button type="submit" variant="primary" icon="check" aria-describedby={summaryId}>
          {mode === 'edit' ? 'Save changes' : 'Save exclusion'}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

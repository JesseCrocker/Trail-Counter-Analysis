/**
 * Step 3 — Exclusions (SPEC §7.4, A9): per-site timeline with zoom and range selection, the add/edit form with a
 * live summary, suggested exclusions (Exclude / Ignore / Show on timeline), the ignored suggestions (collapsed;
 * Exclude / Restore / Show on timeline) and the list of excluded ranges.
 * Collapsible; starts collapsed after a restore, expanded otherwise.
 */
import { useId, useMemo, useRef, useState } from 'react'
import { prefersReducedMotion } from '../../charts/theme'
import type { TimelineSuggestionMark } from '../../charts/timelineOption'
import { addExclusion, dismissSuggestion, exclusionRangeMs, removeExclusion, undismissSuggestions, updateExclusion } from '../../lib/config'
import { formatDate } from '../../lib/time'
import type { Exclusion, TimelineDay } from '../../lib/types'
import { useApp } from '../../state/store'
import { Badge, Button, Card, EmptyState } from '../primitives'
import { ExclusionForm } from './ExclusionForm'
import { ExclusionList } from './ExclusionList'
import { ExclusionSuggestions, IgnoredSuggestions } from './ExclusionSuggestions'
import {
  anyHourlyChart,
  cardSummary,
  decodeTarget,
  emptyForm,
  encodeTarget,
  excludeIgnoredGroup,
  exclusionForGroup,
  exclusionFromForm,
  exclusionKey,
  exclusionRangesForSite,
  formatRange,
  formFromExclusion,
  formRange,
  formWithRange,
  groupRange,
  hoursAllowedFor,
  previewRemoval,
  profileKey,
  rangeSummary,
  siteOfRawName,
  suggestionKindLabel,
  suggestionLists,
  suggestionMarks,
  type SuggestionLists,
  targetLabel,
  targetOptions,
  type FormValues,
  type Range,
  type SuggestionGroup,
} from './logic'
import { Timeline, type ZoomRequest } from './Timeline'
import './exclusions.css'

const NO_DAYS: TimelineDay[] = []
const NO_SUGGESTIONS: SuggestionLists = { review: [], ignored: [] }
const CHARTS_HELP = 'The charts show users per hour on those days, with a typical day nearby to compare.'

interface FormState {
  mode: 'add' | 'edit'
  /** Exclusion being edited. */
  id: string | null
  values: FormValues
  /** The user pressed Save at least once (show "choose a day" problems from then on). */
  tried: boolean
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function ExclusionsCard() {
  const { state, actions } = useApp()
  const snap = state.snapshot
  const config = state.config
  const restored = state.restored
  const [open, setOpen] = useState(() => restored === null)
  // A restore collapses the card (adjusting state during render, as the other step cards do).
  const [seenRestored, setSeenRestored] = useState(restored)
  if (restored !== seenRestored) {
    setSeenRestored(restored)
    if (restored) setOpen(false)
  }

  const [siteSel, setSiteSel] = useState<string | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  const [showIgnored, setShowIgnored] = useState(false)
  const [zoomReq, setZoomReq] = useState<ZoomRequest | null>(null)
  const [announce, setAnnounce] = useState('')
  const timelineRef = useRef<HTMLDivElement>(null)
  const formFieldRef = useRef<HTMLSelectElement>(null)
  const listHeadingRef = useRef<HTMLHeadingElement>(null)
  const suggHeadingRef = useRef<HTMLHeadingElement>(null)
  const ignHeadingRef = useRef<HTMLHeadingElement>(null)
  const id = useId()
  const formId = `${id}-form`
  const addId = `${id}-add`
  const ignBodyId = `${id}-ign-body`

  const sites = useMemo(() => snap?.sites ?? [], [snap])
  const timelines = useMemo(() => snap?.analysis.timelines ?? [], [snap])
  const site = siteSel !== null && timelines.some((t) => t.site === siteSel) ? siteSel : (timelines[0]?.site ?? null)

  const days = useMemo(() => (site === null ? NO_DAYS : (timelines.find((t) => t.site === site)?.days ?? NO_DAYS)), [timelines, site])
  const excludedRanges = useMemo(() => {
    if (site === null) return []
    const ref = sites.find((s) => s.site === site) ?? { site, rawNames: [] }
    return exclusionRangesForSite(config.exclusions, ref)
  }, [config.exclusions, sites, site])

  // Split by the current config, so Ignore and Restore move a suggestion at once (before the engine recomputes).
  const lists = useMemo(() => (snap ? suggestionLists(snap, config, sites) : NO_SUGGESTIONS), [snap, config, sites])
  const visibleGroups = lists.review
  const ignoredGroups = lists.ignored
  const dayProfiles = useMemo(() => new Map((snap?.suggestionDays ?? []).map((p) => [profileKey(p.site, p.date), p])), [snap])
  // Whether a list draws any hourly chart (its help text mentions them only then).
  const reviewCharts = useMemo(() => anyHourlyChart(visibleGroups, dayProfiles), [visibleGroups, dayProfiles])
  const ignoredCharts = useMemo(() => anyHourlyChart(ignoredGroups, dayProfiles), [ignoredGroups, dayProfiles])
  const marks = useMemo<TimelineSuggestionMark[]>(() => suggestionMarks(lists, site, focusId), [lists, site, focusId])

  const targets = useMemo(() => targetOptions(sites), [sites])
  const computedKeys = useMemo(() => new Set((snap?.config.exclusions ?? []).map(exclusionKey)), [snap])
  const dateBounds = useMemo(() => {
    let min: number | null = null
    let max: number | null = null
    for (const t of timelines) {
      if (t.days.length === 0) continue
      const a = t.days[0].date
      const b = t.days[t.days.length - 1].date
      if (min === null || a < min) min = a
      if (max === null || b > max) max = b
    }
    return { min: min === null ? undefined : formatDate(min), max: max === null ? undefined : formatDate(max) }
  }, [timelines])

  /* ---- Form-derived values ---- */
  const formTarget = form ? decodeTarget(form.values.target) : null
  const hours = form && formTarget ? hoursAllowedFor(formTarget, sites, snap?.rawNames ?? []) : { allowed: true, note: null }
  const hoursAllowed = hours.allowed
  const rangeRes = form ? formRange(form.values, hoursAllowed) : null
  // Memoised on the form so the chart option is only rebuilt when the form changes.
  const selection = useMemo<Range | null>(() => {
    if (!form) return null
    const t = decodeTarget(form.values.target)
    const allowed = t ? hoursAllowedFor(t, sites, snap?.rawNames ?? []).allowed : true
    return formRange(form.values, allowed).range ?? null
  }, [form, sites, snap])

  if (!snap) return null

  const removedTotal = sites.reduce((sum, s) => sum + s.excludedValue, 0)
  const summary = cardSummary(config.exclusions.length, removedTotal, visibleGroups.length)

  let formSummary: string | null = null
  let formError: string | null = null
  if (form) {
    if (!formTarget) formError = 'Choose what to exclude.'
    else if (rangeRes?.range) {
      const p = previewRemoval(formTarget, rangeRes.range, sites, timelines)
      formSummary = rangeSummary(rangeRes.range, p.users, p.daysWithData)
    } else if (rangeRes?.error) {
      const missing = !form.values.startDate || !form.values.endDate
      if (form.tried || !missing) formError = rangeRes.error
    }
  }
  const formTargets =
    form && formTarget && !targets.some((o) => o.value === form.values.target)
      ? [...targets, { value: form.values.target, label: `${targetLabel(formTarget, sites)} (no data loaded)`, target: formTarget }]
      : targets

  /* ---- Helpers ---- */
  const smooth: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth'
  const afterRender = (fn: () => void) => requestAnimationFrame(() => requestAnimationFrame(fn))
  const siteTarget = site !== null ? encodeTarget({ kind: 'site', name: site }) : 'all'
  const hasSite = (s: string | null): s is string => s !== null && timelines.some((t) => t.site === s)

  const showRange = (siteName: string | null, r: Range) => {
    if (hasSite(siteName)) setSiteSel(siteName)
    setZoomReq((z) => ({ range: r, n: (z?.n ?? 0) + 1 }))
    afterRender(() => timelineRef.current?.scrollIntoView({ block: 'nearest', behavior: smooth }))
  }

  const siteOfTarget = (t: Exclusion['appliesTo']): string | null =>
    t.kind === 'all' ? null : t.kind === 'site' ? t.name : siteOfRawName(t.name, sites)

  const openAdd = () => {
    setForm({ mode: 'add', id: null, values: emptyForm(siteTarget), tried: false })
    afterRender(() => {
      document.getElementById(formId)?.scrollIntoView({ block: 'nearest', behavior: smooth })
      formFieldRef.current?.focus({ preventScroll: true })
    })
  }

  const onPick = (r: Range) => {
    setForm((f) =>
      f ? { ...f, values: formWithRange(f.values, r) } : { mode: 'add', id: null, values: formWithRange(emptyForm(siteTarget), r), tried: false },
    )
    setAnnounce(`Selected ${formatRange(r)}. The form below is filled in.`)
    afterRender(() => document.getElementById(formId)?.scrollIntoView({ block: 'nearest', behavior: smooth }))
  }

  const onFormChange = (values: FormValues) => {
    const prevTarget = form?.values.target
    setForm((f) => (f ? { ...f, values } : f))
    if (values.target !== prevTarget) {
      const t = decodeTarget(values.target)
      const s = t ? siteOfTarget(t) : null
      if (hasSite(s)) setSiteSel(s)
    }
  }

  const focusAdd = () => afterRender(() => document.getElementById(addId)?.focus())

  const save = () => {
    if (!form) return
    const target = decodeTarget(form.values.target)
    const res = formRange(form.values, hours.allowed)
    if (!target || !res.range) {
      setForm({ ...form, tried: true })
      return
    }
    let ex: Omit<Exclusion, 'id'>
    try {
      ex = exclusionFromForm(form.values, hours.allowed)
    } catch (e) {
      actions.notify({ kind: 'generic', level: 'error', title: "Couldn't save the exclusion", body: messageOf(e), dismissible: true })
      return
    }
    const what = `${targetLabel(ex.appliesTo, sites)}, ${formatRange(res.range)}`
    if (form.mode === 'edit' && form.id !== null) {
      const editId = form.id
      actions.updateConfig((c) => updateExclusion(c, editId, { appliesTo: ex.appliesTo, start: ex.start, end: ex.end, reason: ex.reason }))
      setAnnounce(`Exclusion saved: ${what}.`)
    } else {
      actions.updateConfig((c) => addExclusion(c, ex))
      setAnnounce(`Exclusion added: ${what}.`)
    }
    setForm(null)
    focusAdd()
  }

  const cancel = () => {
    setForm(null)
    focusAdd()
  }

  const edit = (ex: Exclusion) => {
    const values = formFromExclusion(ex)
    if (!values) return
    setForm({ mode: 'edit', id: ex.id, values, tried: false })
    const r = exclusionRangeMs(ex)
    if (r) showRange(siteOfTarget(ex.appliesTo), r)
    afterRender(() => {
      document.getElementById(formId)?.scrollIntoView({ block: 'nearest', behavior: smooth })
      formFieldRef.current?.focus({ preventScroll: true })
    })
  }

  const showExclusion = (ex: Exclusion) => {
    const r = exclusionRangeMs(ex)
    if (r) showRange(siteOfTarget(ex.appliesTo), r)
  }

  const remove = (ex: Exclusion) => {
    actions.updateConfig((c) => removeExclusion(c, ex.id))
    if (form?.id === ex.id) setForm(null)
    setAnnounce(`Exclusion deleted: ${targetLabel(ex.appliesTo, sites)}.`)
    afterRender(() => listHeadingRef.current?.focus())
  }

  const describeGroup = (g: SuggestionGroup) => {
    const r = groupRange(g)
    return `${suggestionKindLabel(g)} at ${g.site}${r ? `, ${formatRange(r)}` : ''}`
  }

  /**
   * After the change renders, focus the first of these headings that is still there. Choosing after the render
   * matters: one exclusion can cover several suggestions (a high day and its spike hours), so a whole list may go.
   * The Excluded ranges heading is always there.
   */
  const focusFirst = (...refs: { current: HTMLElement | null }[]) =>
    afterRender(() => [...refs, listHeadingRef].find((r) => r.current)?.current?.focus())

  const exclude = (g: SuggestionGroup) => {
    actions.updateConfig((c) => addExclusion(c, exclusionForGroup(g)))
    if (focusId === g.id) setFocusId(null)
    setAnnounce(`Excluded: ${describeGroup(g)}.`)
    focusFirst(suggHeadingRef)
  }

  const ignore = (g: SuggestionGroup) => {
    actions.updateConfig((c) => g.ids.reduce((acc, sid) => dismissSuggestion(acc, sid), c))
    if (focusId === g.id) setFocusId(null)
    setAnnounce(`Suggestion ignored: ${describeGroup(g)}. It is listed under Ignored suggestions.`)
    focusFirst(suggHeadingRef, ignHeadingRef)
  }

  const excludeIgnored = (g: SuggestionGroup) => {
    actions.updateConfig((c) => excludeIgnoredGroup(c, g))
    if (focusId === g.id) setFocusId(null)
    setAnnounce(`Excluded: ${describeGroup(g)}.`)
    focusFirst(ignHeadingRef)
  }

  const restore = (g: SuggestionGroup) => {
    actions.updateConfig((c) => undismissSuggestions(c, g.ids))
    setAnnounce(`Suggestion restored: ${describeGroup(g)}. It is back under Suggested exclusions.`)
    focusFirst(ignHeadingRef, suggHeadingRef)
  }

  const showSuggestion = (g: SuggestionGroup) => {
    setFocusId(g.id)
    const r = groupRange(g)
    if (r) showRange(g.site, r)
  }

  const addButton = !form && (
    <Button id={addId} size="sm" variant="primary" icon="plus" onClick={openAdd}>
      Add exclusion
    </Button>
  )

  return (
    <Card id="step-exclusions" step={3} title="Exclusions" collapsible open={open} onOpenChange={setOpen} summary={summary}>
      <p className="exc-intro">
        Leave out times when a counter was faulty, moved or covered (for example by snow). Excluded time is treated as missing, not zero. Your
        files are not changed.
      </p>

      <div ref={timelineRef} className="exc-timeline-wrap">
        {site !== null ? (
          <Timeline
            sites={timelines.map((t) => t.site)}
            site={site}
            onSiteChange={(s) => {
              setSiteSel(s)
              setFocusId(null)
            }}
            days={days}
            excluded={excludedRanges}
            suggestions={marks}
            selection={selection}
            focusId={focusId}
            zoomRequest={zoomReq}
            hourPrecision={!!form?.values.includeHours && hours.allowed}
            onPick={onPick}
            updating={state.computing}
            actions={addButton}
          />
        ) : (
          <EmptyState icon="chart" title="No counts to show">
            None of the loaded files has counts yet, so there is nothing to exclude.
          </EmptyState>
        )}
      </div>

      {form && (
        <div id={formId} className="exc-form-wrap">
          <ExclusionForm
            mode={form.mode}
            values={form.values}
            onChange={onFormChange}
            targets={formTargets}
            hours={hours}
            summary={formSummary}
            error={formError}
            minDate={dateBounds.min}
            maxDate={dateBounds.max}
            onSave={save}
            onCancel={cancel}
            firstFieldRef={formFieldRef}
          />
        </div>
      )}

      {visibleGroups.length > 0 && (
        <section className="exc-section" aria-labelledby={`${id}-sugg`}>
          <div className="exc-section-head">
            <h3 className="exc-section-title" id={`${id}-sugg`} ref={suggHeadingRef} tabIndex={-1}>
              Suggested exclusions <Badge tone="warning">{visibleGroups.length}</Badge>
            </h3>
          </div>
          <p className="exc-section-help">
            These look unusual for the site.
            {reviewCharts && ` ${CHARTS_HELP}`} Nothing is excluded until you choose Exclude. Ignore moves a suggestion to Ignored
            suggestions, where you can restore it.
          </p>
          <ExclusionSuggestions groups={visibleGroups} profiles={dayProfiles} focusId={focusId} onExclude={exclude} onIgnore={ignore} onShow={showSuggestion} />
        </section>
      )}

      {ignoredGroups.length > 0 && (
        <section className="exc-section" aria-labelledby={`${id}-ign`}>
          <div className="exc-section-head">
            <h3 className="exc-section-title" id={`${id}-ign`} ref={ignHeadingRef} tabIndex={-1}>
              Ignored suggestions <Badge>{ignoredGroups.length}</Badge>
            </h3>
            <Button
              size="sm"
              variant="ghost"
              icon={showIgnored ? 'chevron-down' : 'chevron-right'}
              aria-expanded={showIgnored}
              aria-controls={showIgnored ? ignBodyId : undefined}
              aria-describedby={`${id}-ign`}
              onClick={() => setShowIgnored((v) => !v)}
            >
              {showIgnored ? 'Hide' : 'Show'}
            </Button>
          </div>
          {showIgnored && (
            <div id={ignBodyId} className="exc-section-body">
              <p className="exc-section-help">
                You chose to ignore these, so they aren't counted as suggestions to review.
                {ignoredCharts && ` ${CHARTS_HELP}`} Restore puts one back under Suggested exclusions.
              </p>
              <IgnoredSuggestions
                groups={ignoredGroups}
                profiles={dayProfiles}
                focusId={focusId}
                onExclude={excludeIgnored}
                onRestore={restore}
                onShow={showSuggestion}
              />
            </div>
          )}
        </section>
      )}

      <section className="exc-section" aria-labelledby={`${id}-list`}>
        <div className="exc-section-head">
          <h3 className="exc-section-title" id={`${id}-list`} ref={listHeadingRef} tabIndex={-1}>
            Excluded ranges {config.exclusions.length > 0 && <Badge>{config.exclusions.length}</Badge>}
          </h3>
          {site === null && addButton}
        </div>
        {config.exclusions.length === 0 ? (
          <p className="exc-empty">
            Nothing is excluded yet. Drag across the timeline, choose Add exclusion, or accept a suggestion.
          </p>
        ) : (
          <ExclusionList
            exclusions={config.exclusions}
            sites={sites}
            timelines={timelines}
            computedKeys={computedKeys}
            editingId={form?.mode === 'edit' ? form.id : null}
            onShow={showExclusion}
            onEdit={edit}
            onDelete={remove}
          />
        )}
      </section>

      <div className="visually-hidden" aria-live="polite">
        {announce}
      </div>
    </Card>
  )
}

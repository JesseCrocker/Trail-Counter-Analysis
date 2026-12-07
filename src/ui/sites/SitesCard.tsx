/**
 * Step 2 — Sites (SPEC §7.3): merge suggestions, the counters in the loaded files (each assigned to a site), the
 * sites with their settings, and the sites removed from the results. All edits go through the immutable operations
 * in src/lib/config.ts via actions.updateConfig. Rows follow the current config at once; data facts come from the
 * latest snapshot.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  assignCounter,
  dismissSuggestion,
  renameSite,
  resetSiteSettings,
  separateCounter,
  setSiteRemoved,
  setSiteSettings,
  siteOf,
} from '../../lib/config'
import { normalizeName } from '../../lib/names'
import type { ProjectConfig, SiteSettings } from '../../lib/types'
import { useApp } from '../../state/store'
import { Banner, Button, Card, EmptyState } from '../primitives'
import { CombineDialog, type CombineRequest } from './CombineDialog'
import { CounterTable } from './CounterTable'
import { MergeSuggestions } from './MergeSuggestions'
import { RemovedSites } from './RemovedSites'
import { SiteTable, type SiteTableHandlers } from './SiteTable'
import {
  applyCombine,
  applyConfigOp,
  combineMessage,
  deriveCounterRows,
  deriveMergeViews,
  deriveRemovedSiteRows,
  deriveSiteRows,
  q,
  rawNamesBySite,
  relatedExclusions,
  removeMessage,
  restoreMessage,
  separateMessage,
  settingsDifferences,
  sitesSummary,
  type CounterRow,
  type MergeView,
} from './sitesModel'

/** A result line, optionally with one follow-up action (e.g. Undo after Remove). */
interface Status {
  text: string
  action?: { label: string; run: () => void }
}
import './sites.css'

export function SitesCard() {
  const { state, actions } = useApp()
  const snap = state.snapshot
  const config = state.config
  const newNames = state.newCounterNames

  // Expanded on a first visit, collapsed after a restore (SPEC §7.1) — but opened when new counter names need review.
  const [open, setOpen] = useState(() => state.restored === null || newNames.length > 0)
  const [seenRestored, setSeenRestored] = useState(state.restored)
  if (state.restored !== seenRestored) {
    setSeenRestored(state.restored)
    if (state.restored) setOpen(false)
  }
  const newKey = newNames.join('\n')
  const [seenNew, setSeenNew] = useState(newKey)
  if (newKey !== seenNew) {
    setSeenNew(newKey)
    if (newKey) setOpen(true)
  }

  const [status, setStatus] = useState<Status | null>(null)
  const [combineReq, setCombineReq] = useState<CombineRequest | null>(null)
  const statusRef = useRef<HTMLDivElement>(null)
  const focusStatus = useRef(false)
  useEffect(() => {
    if (status && focusStatus.current) statusRef.current?.focus()
    focusStatus.current = false
  }, [status])

  const siteRows = useMemo(() => (snap ? deriveSiteRows(snap, config) : []), [snap, config])
  const removedRows = useMemo(() => (snap ? deriveRemovedSiteRows(snap, config) : []), [snap, config])
  const counterRows = useMemo(() => (snap ? deriveCounterRows(snap, config, newNames) : []), [snap, config, newNames])
  const mergeViews = useMemo(() => (snap ? deriveMergeViews(snap, config, newNames) : []), [snap, config, newNames])
  const groups = useMemo(() => (snap ? rawNamesBySite(snap.rawNames, config) : new Map<string, string[]>()), [snap, config])
  const fileNames = useMemo(() => new Map((snap?.files ?? []).map((f) => [f.id, f.name])), [snap])

  if (!snap) return null

  /** Show a result line; `moveFocus` when the control that was used has disappeared (combine/separate/remove). */
  const report = (text: string, moveFocus = false, action?: Status['action']) => {
    focusStatus.current = moveFocus
    setStatus({ text, action })
    if (moveFocus && text === status?.text) statusRef.current?.focus()
  }
  const notifyError = (title: string, body: string) => actions.notify({ kind: 'generic', level: 'error', title, body, dismissible: true })

  /* ---- Combine ---- */
  const settingsOf = (site: string): SiteSettings | null => siteRows.find((r) => r.site === site)?.settings ?? null

  const doCombine = (from: string, into: string) => {
    const fromRaw = groups.get(from) ?? [from]
    const { error, converted } = applyCombine(actions, from, into, fromRaw)
    if (error) {
      notifyError("Those sites couldn't be combined", error)
      return
    }
    report(combineMessage(from, into, fromRaw, converted), true)
  }

  /** Combine now, or ask first when the user must choose a target, settings differ, or `confirm` is set. */
  const requestCombine = (from: string, into: string | null, confirm = false) => {
    const a = settingsOf(from)
    const b = into !== null ? settingsOf(into) : null
    if (into === null || confirm || !a || !b || settingsDifferences(a, b).length > 0) {
      setCombineReq({ from, into })
      return
    }
    doCombine(from, into)
  }

  /* ---- Remove / restore ---- */
  const removedNames = removedRows.map((r) => r.site)
  /** Error for a site name that belongs to a removed site, or null. */
  const removedNameError = (name: string): string | null =>
    removedNames.includes(name)
      ? `There is a removed site called ${q(name)}. Restore it under “Removed sites” first, or choose a different name.`
      : null
  const setRemoved = (site: string, removed: boolean): boolean => {
    const err = applyConfigOp(actions, (c) => setSiteRemoved(c, site, removed))
    if (err) notifyError(removed ? "That site couldn't be removed" : "That site couldn't be restored", err)
    return err === null
  }
  const restore = (site: string) => {
    if (setRemoved(site, false)) report(restoreMessage(site), true)
  }

  /* ---- Sites table ---- */
  const handlers: SiteTableHandlers = {
    onRename: (row, to) => {
      const clash = removedNameError(normalizeName(to))
      if (clash) return clash
      const existing = [...siteRows.filter((r) => r.site !== row.site).map((r) => r.site), ...removedNames]
      const err = applyConfigOp(actions, (c) => renameSite(c, row.site, to, existing, row.rawNames))
      if (err === null) report(`Renamed ${q(row.site)} to ${q(normalizeName(to))}.`)
      return err
    },
    onSettings: (row, patch) => {
      const err = applyConfigOp(actions, (c) => setSiteSettings(c, row.site, patch))
      if (err) notifyError("That setting couldn't be changed", err)
    },
    onSeparate: (row, raw) => {
      const exclusions = relatedExclusions(config, row.site, row.rawNames)
      let next = null as ProjectConfig | null
      const err = applyConfigOp(actions, (c) => (next = separateCounter(c, raw)))
      if (err || !next) {
        if (err) notifyError("That counter couldn't be separated", err)
        return
      }
      const other = row.rawNames.find((r) => r !== raw)
      const remaining = other !== undefined ? siteOf(next, other) : null
      report(separateMessage(raw, row.site, remaining, exclusions), true)
    },
    onCombine: (row, into) => requestCombine(row.site, into, into !== null),
    onRemove: (row) => {
      if (setRemoved(row.site, true)) report(removeMessage(row.site), true, { label: 'Undo', run: () => restore(row.site) })
    },
  }

  /* ---- Counters table ---- */
  const onAssign = (row: CounterRow, target: string): string | null => {
    if (target === row.site) return null
    const raw = row.info.rawName
    if (row.removed && row.alone) {
      // Leaving a removed site that has no other counter: combine it away (its settings don't matter any more).
      const { error, converted } = applyCombine(actions, row.site, target, groups.get(row.site) ?? [raw])
      if (error) notifyError("That counter couldn't be moved", error)
      else report(combineMessage(row.site, target, groups.get(row.site) ?? [raw], converted))
      return error
    }
    if (row.alone) {
      // The counter is its whole site: moving it is combining that site into the target (exclusions are kept).
      requestCombine(row.site, target)
      return null
    }
    const err = applyConfigOp(actions, (c) => assignCounter(c, raw, target))
    if (err) notifyError("That counter couldn't be moved", err)
    else report(`${q(raw)} is now part of ${q(target)}.`)
    return err
  }

  const onNewSite = (row: CounterRow, name: string): string | null => {
    const raw = row.info.rawName
    const n = normalizeName(name)
    if (!n) return 'Type a name for the new site.'
    if (n === row.site) return null
    if (siteRows.some((r) => r.site === n)) {
      return `There is already a site called ${q(n)}. To add this counter to it, choose ${q(n)} in the list.`
    }
    const clash = removedNameError(n)
    if (clash) return clash
    // A new site starts with default settings, even if an old settings entry for that name is left over.
    const err = applyConfigOp(actions, (c) =>
      n === normalizeName(raw) ? separateCounter(c, raw) : resetSiteSettings(assignCounter(c, raw, n), n),
    )
    if (err === null) {
      report(
        n === normalizeName(raw)
          ? `${q(raw)} is now a separate site, with default settings.`
          : `${q(raw)} is now in a new site, ${q(n)}, with default settings.`,
      )
    }
    return err
  }

  /* ---- Merge suggestions ---- */
  const onMergeCombine = (v: MergeView) => {
    if (v.fromSite === null) return
    const fromSite = v.fromSite
    const a = settingsOf(fromSite)
    const b = settingsOf(v.intoSite)
    if (!a || !b || settingsDifferences(a, b).length > 0) {
      setCombineReq({ from: fromSite, into: v.intoSite })
      return
    }
    const { error, converted } = applyCombine(actions, fromSite, v.intoSite, v.fromRawNames)
    if (error) notifyError("Those sites couldn't be combined", error)
    else report(combineMessage(fromSite, v.intoSite, v.fromRawNames, converted), true)
  }
  const onMergeDismiss = (v: MergeView) => {
    actions.updateConfig((c) => dismissSuggestion(c, v.suggestion.id))
    report(`Kept ${q(v.suggestion.a)} and ${q(v.suggestion.b)} apart. This suggestion won’t be shown again.`, true)
  }

  const siteNames = siteRows.map((r) => r.site)
  const hasCounters = counterRows.length > 0

  return (
    <Card
      id="step-sites"
      step={2}
      title="Sites"
      collapsible
      open={open}
      onOpenChange={setOpen}
      summary={hasCounters ? sitesSummary(siteRows, mergeViews.length, removedRows.length) : 'No counters found'}
    >
      {!hasCounters ? (
        <EmptyState icon="table" title="No counters found">
          None of the loaded files has any counts yet. Add counter files in step 1.
        </EmptyState>
      ) : (
        <>
          <p className="sites-intro">
            Each name in your counter files becomes a site. Combine names that belong to the same counter location, and set how
            each site is counted.
          </p>

          {status && (
            <div ref={statusRef} tabIndex={-1} className="sites-status">
              <Banner
                level="success"
                title={status.text}
                actions={
                  status.action && (
                    <Button size="sm" onClick={status.action.run}>
                      {status.action.label}
                    </Button>
                  )
                }
                onDismiss={() => setStatus(null)}
              />
            </div>
          )}

          <MergeSuggestions views={mergeViews} onCombine={onMergeCombine} onDismiss={onMergeDismiss} />

          <section className="sites-section" aria-labelledby="sites-counters-heading">
            <h3 className="sites-heading" id="sites-counters-heading">
              Counters in your files
            </h3>
            <p className="sites-section-help">
              Choose a different site to combine a counter with another, or pick “New site…” to give it a site of its own.
            </p>
            <CounterTable rows={counterRows} siteNames={siteNames} fileNames={fileNames} onAssign={onAssign} onNewSite={onNewSite} />
          </section>

          <section className="sites-section" aria-labelledby="sites-sites-heading">
            <h3 className="sites-heading" id="sites-sites-heading">
              Sites
            </h3>
            {siteRows.length > 0 ? (
              <SiteTable rows={siteRows} handlers={handlers} />
            ) : removedRows.length > 0 ? (
              <p className="muted">Every site is removed, so there is nothing to report on. Restore a site below to see results.</p>
            ) : (
              <p className="muted">None of these counters recorded any data yet, so there are no sites to report on.</p>
            )}
          </section>

          <RemovedSites rows={removedRows} onRestore={(row) => restore(row.site)} />

          <CombineDialog
            request={combineReq}
            rows={siteRows}
            config={config}
            onClose={() => setCombineReq(null)}
            onConfirm={(from, into) => {
              setCombineReq(null)
              doCombine(from, into)
            }}
          />
        </>
      )}
    </Card>
  )
}

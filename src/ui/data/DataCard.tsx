/**
 * Step 1 — Data (SPEC §7.1, §7.2): add files, the loaded file list, files not used, and the data-quality panel.
 * Collapsible with a one-line summary; starts collapsed after a restore, expanded otherwise.
 */
import { useEffect, useRef, useState } from 'react'
import { countIssues, dataFrom, dataThrough, issueCountsText, plural } from '../../state/logic'
import { useApp } from '../../state/store'
import { formatDateHuman } from '../../lib/time'
import { Icon } from '../icons'
import { Button, Card, Dialog } from '../primitives'
import { DropZone, LoadingLine } from './DropZone'
import { useFilePickers } from './useFilePickers'
import { FileList, RejectedFiles } from './FileList'
import { QualityPanel } from './QualityPanel'
import './data.css'

export function DataCard() {
  const { state, actions } = useApp()
  const snap = state.snapshot
  const restored = state.restored
  const [open, setOpen] = useState(() => restored === null)
  const [qualityOpen, setQualityOpen] = useState(false)
  const [confirmStartOver, setConfirmStartOver] = useState(false)
  const addRef = useRef<HTMLButtonElement>(null)
  const chooseRef = useRef<HTMLButtonElement>(null)
  const pickers = useFilePickers()

  // A restore collapses the card (derived during render, React's "adjust state on prop change" pattern).
  const [seenRestored, setSeenRestored] = useState(restored)
  if (restored !== seenRestored) {
    setSeenRestored(restored)
    if (restored) setOpen(false)
  }

  // After a restore, focus the add-files control (SPEC §7.2 "the drop zone is focused").
  const focusedFor = useRef<typeof restored>(null)
  useEffect(() => {
    if (!restored || focusedFor.current === restored || state.loading) return
    focusedFor.current = restored
    ;(addRef.current ?? chooseRef.current)?.focus()
  }, [restored, state.loading])

  if (!snap) return null

  const counters = snap.rawNames.length
  const from = dataFrom(snap.sites)
  const through = dataThrough(snap.sites)
  const counts = countIssues(snap.issues)
  const summaryParts = [plural(snap.files.length, 'file'), plural(counters, 'counter')]
  if (from !== null && through !== null) summaryParts.push(`${formatDateHuman(from)} – ${formatDateHuman(through)}`)
  if (counts.error || counts.warning) summaryParts.push(issueCountsText({ ...counts, info: 0 }))

  const showQuality = () => {
    setQualityOpen(true)
    requestAnimationFrame(() => {
      const el = document.getElementById('data-quality')
      el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      el?.querySelector<HTMLButtonElement>('.quality-toggle')?.focus({ preventScroll: true })
    })
  }

  return (
    <Card
      id="step-data"
      step={1}
      title="Data"
      collapsible
      open={open}
      onOpenChange={setOpen}
      summary={summaryParts.join(' · ')}
      actions={
        !open ? (
          <>
            <button ref={addRef} type="button" className="btn btn-secondary btn-sm" onClick={pickers.openFiles} disabled={pickers.reading || state.loading !== null}>
              <Icon name="upload" size={16} />
              <span>Add files</span>
            </button>
            {pickers.inputs}
            <LoadingLine reading={pickers.reading} />
          </>
        ) : undefined
      }
    >
      <DropZone compact chooseRef={chooseRef} />
      <RejectedFiles />
      <FileList files={snap.files} onShowQuality={showQuality} />
      <QualityPanel issues={snap.issues} open={qualityOpen} onOpenChange={setQualityOpen} />
      <div className="data-footer">
        <Button variant="ghost" size="sm" icon="trash" onClick={() => setConfirmStartOver(true)}>
          Start over
        </Button>
      </div>
      <Dialog
        open={confirmStartOver}
        title="Start over?"
        onClose={() => setConfirmStartOver(false)}
        actions={
          <>
            <Button variant="ghost" onClick={() => setConfirmStartOver(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              icon="trash"
              onClick={() => {
                setConfirmStartOver(false)
                void actions.startOver()
              }}
            >
              Remove everything
            </Button>
          </>
        }
      >
        <p>This removes every file and resets all settings to their defaults.</p>
        {state.dirty && <p>You have unsaved changes. Save the project first if you want to keep them.</p>}
      </Dialog>
    </Card>
  )
}

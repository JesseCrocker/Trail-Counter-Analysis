/**
 * Drop zone + pickers (SPEC §7.2): accepts any files and folders (folders are walked with webkitGetAsEntry).
 * Type is detected by content later (planIngest), so the pickers accept every file type.
 */
import { useRef, useState, type Ref } from 'react'
import { useApp } from '../../state/store'
import { Icon } from '../icons'
import { Spinner } from '../primitives'
import { dragHasFiles, readDataTransfer } from './readInputs'
import { useFilePickers } from './useFilePickers'
import './data.css'

/** Progress line for reading/parsing/calculating. */
export function LoadingLine({ reading }: { reading: boolean }) {
  const { state } = useApp()
  const loading = state.loading
  if (!reading && !loading) return null
  const label = loading?.label ?? 'Reading files…'
  return (
    <div className="loading-line" role="status" aria-live="polite">
      <Spinner label={label} />
      <span>{label}</span>
    </div>
  )
}

export function DropZone({
  compact = false,
  chooseRef,
}: {
  /** One-line variant used once files are loaded. */
  compact?: boolean
  /** Ref to the "Choose files" button (focused after a restore). */
  chooseRef?: Ref<HTMLButtonElement>
}) {
  const { state } = useApp()
  const { openFiles, openFolder, inputs, reading, submit } = useFilePickers()
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  const busy = reading || state.loading !== null

  return (
    <div
      className={`dropzone${compact ? ' dropzone-compact' : ''}${over ? ' is-over' : ''}${busy ? ' is-busy' : ''}`}
      role="group"
      aria-label="Add files"
      onDragEnter={(e) => {
        if (!dragHasFiles(e)) return
        e.preventDefault()
        depth.current++
        setOver(true)
      }}
      onDragOver={(e) => {
        if (!dragHasFiles(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1)
        if (depth.current === 0) setOver(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        depth.current = 0
        setOver(false)
        void submit(readDataTransfer(e.dataTransfer))
      }}
    >
      {!compact && <Icon name="upload" size={32} className="dropzone-icon" />}
      <div className="dropzone-text">
        <p className="dropzone-title">
          {compact ? 'Add more files: drop them here, or' : 'Drop counter files, folders or a saved project (.zip) here'}
        </p>
        {!compact && (
          <p className="dropzone-help">Any file type is fine. The app works out what each file is and tells you if it can't use one.</p>
        )}
      </div>
      <div className="dropzone-buttons">
        <button
          ref={chooseRef}
          type="button"
          className={`btn ${compact ? 'btn-secondary btn-sm' : 'btn-primary btn-md'}`}
          onClick={openFiles}
          disabled={busy}
        >
          <Icon name="file" size={compact ? 16 : 18} />
          <span>Choose files</span>
        </button>
        <button type="button" className={`btn btn-secondary ${compact ? 'btn-sm' : 'btn-md'}`} onClick={openFolder} disabled={busy}>
          <Icon name="folder" size={compact ? 16 : 18} />
          <span>Choose a folder</span>
        </button>
      </div>
      <LoadingLine reading={reading} />
      {inputs}
    </div>
  )
}

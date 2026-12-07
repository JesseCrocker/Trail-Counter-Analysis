/**
 * Accept files dropped anywhere on the page (outside the drop zone too) and stop the browser from opening a
 * dropped file in place of the app. Shows an overlay while files are dragged over the window.
 */
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../../state/store'
import { Icon } from '../icons'
import { dragHasFiles, readDataTransfer } from './readInputs'
import './data.css'

export function WindowDrop() {
  const { state, actions } = useApp()
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  const blocked = state.restoreRequest !== null
  const blockedRef = useRef(blocked)
  const addRef = useRef(actions.addInputs)
  useEffect(() => {
    blockedRef.current = blocked
    addRef.current = actions.addInputs
  }, [blocked, actions.addInputs])

  useEffect(() => {
    const onEnter = (e: DragEvent) => {
      if (!dragHasFiles(e)) return
      e.preventDefault()
      depth.current++
      if (!blockedRef.current) setOver(true)
    }
    const onOver = (e: DragEvent) => {
      if (!dragHasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = blockedRef.current ? 'none' : 'copy'
    }
    const onLeave = () => {
      depth.current = Math.max(0, depth.current - 1)
      if (depth.current === 0) setOver(false)
    }
    // Capture phase: always reset, even when the drop zone handles the drop and stops propagation.
    const onDropCapture = () => {
      depth.current = 0
      setOver(false)
    }
    const onDrop = (e: DragEvent) => {
      if (e.defaultPrevented || !dragHasFiles(e)) return
      e.preventDefault()
      if (blockedRef.current || !e.dataTransfer) return
      void readDataTransfer(e.dataTransfer).then((items) => {
        if (items.length) return addRef.current(items)
      })
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDropCapture, true)
    window.addEventListener('dragend', onDropCapture, true)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('drop', onDropCapture, true)
      window.removeEventListener('dragend', onDropCapture, true)
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  if (!over) return null
  return (
    <div className="window-drop" aria-hidden="true">
      <div className="window-drop-inner">
        <Icon name="upload" size={36} />
        <p>Drop to add files</p>
      </div>
    </div>
  )
}

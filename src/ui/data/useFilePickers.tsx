/** Hidden file + folder inputs (any file type; folders via webkitdirectory) and the functions that open them. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { InputItem } from '../../lib/ingest'
import { useApp } from '../../state/store'
import { readFileList } from './readInputs'

export function useFilePickers(): {
  openFiles: () => void
  openFolder: () => void
  inputs: ReactNode
  reading: boolean
  submit: (p: Promise<InputItem[]>) => Promise<void>
} {
  const { actions } = useApp()
  const fileInput = useRef<HTMLInputElement>(null)
  const dirInput = useRef<HTMLInputElement>(null)
  const [reading, setReading] = useState(false)

  useEffect(() => {
    // Not in React's attribute types; enables picking a whole folder.
    dirInput.current?.setAttribute('webkitdirectory', '')
  }, [])

  const submit = async (p: Promise<InputItem[]>) => {
    setReading(true)
    let items: InputItem[] = []
    try {
      items = await p
    } finally {
      setReading(false)
    }
    if (items.length) await actions.addInputs(items)
  }

  const onPicked = (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? [])
    input.value = '' // allow picking the same file again
    if (files.length) void submit(readFileList(files))
  }

  const inputs = (
    <>
      <input
        ref={fileInput}
        type="file"
        multiple
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="file-input"
        onChange={(e) => onPicked(e.currentTarget)}
      />
      <input
        ref={dirInput}
        type="file"
        multiple
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="folder-input"
        onChange={(e) => onPicked(e.currentTarget)}
      />
    </>
  )

  return {
    openFiles: () => fileInput.current?.click(),
    openFolder: () => dirInput.current?.click(),
    inputs,
    reading,
    submit,
  }
}

/**
 * Turn dropped / picked files and folders into InputItems (relative path + bytes). No network: files are read
 * locally with File.arrayBuffer().
 */
import type { DragEvent as ReactDragEvent } from 'react'
import type { InputItem } from '../../lib/ingest'

interface PendingFile {
  path: string
  file: File
}

async function toItems(pending: PendingFile[]): Promise<InputItem[]> {
  const out: InputItem[] = []
  for (const p of pending) {
    try {
      out.push({ path: p.path || p.file.name, bytes: new Uint8Array(await p.file.arrayBuffer()) })
    } catch {
      // Unreadable (permission revoked, file moved): an empty item is rejected with "This file is empty".
      out.push({ path: p.path || p.file.name, bytes: new Uint8Array(0) })
    }
  }
  return out
}

/** Files from an <input type="file"> (uses webkitRelativePath for folder pickers). */
export function readFileList(files: FileList | File[]): Promise<InputItem[]> {
  return toItems(Array.from(files).map((file) => ({ path: file.webkitRelativePath || file.name, file })))
}

function fileOf(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject))
}

function readBatch(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject))
}

async function walk(entry: FileSystemEntry, out: PendingFile[]): Promise<void> {
  if (entry.isFile) {
    try {
      const file = await fileOf(entry as FileSystemFileEntry)
      out.push({ path: entry.fullPath.replace(/^\/+/, '') || file.name, file })
    } catch {
      // Skip entries the browser refuses to open.
    }
    return
  }
  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    // readEntries returns results in batches; keep reading until an empty batch.
    for (;;) {
      let batch: FileSystemEntry[]
      try {
        batch = await readBatch(reader)
      } catch {
        return
      }
      if (batch.length === 0) return
      for (const e of batch) await walk(e, out)
    }
  }
}

/**
 * Files and folders from a drop. Entries must be taken synchronously inside the drop handler (the DataTransfer is
 * cleared afterwards), so call this directly from the event handler and await the returned promise.
 */
export function readDataTransfer(dt: DataTransfer): Promise<InputItem[]> {
  const entries: FileSystemEntry[] = []
  const loose: File[] = []
  const items = dt.items ? Array.from(dt.items) : []
  if (items.length > 0) {
    for (const item of items) {
      if (item.kind !== 'file') continue
      const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null
      if (entry) entries.push(entry)
      else {
        const f = item.getAsFile()
        if (f) loose.push(f)
      }
    }
  } else {
    loose.push(...Array.from(dt.files ?? []))
  }
  return (async () => {
    const pending: PendingFile[] = loose.map((file) => ({ path: file.name, file }))
    for (const e of entries) await walk(e, pending)
    return toItems(pending)
  })()
}

/** True when a drag carries files (not text or links). */
export function dragHasFiles(e: DragEvent | ReactDragEvent): boolean {
  const types = e.dataTransfer?.types
  return !!types && Array.from(types).includes('Files')
}

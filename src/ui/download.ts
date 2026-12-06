/** Trigger a browser download of in-memory data (no network). */
export function downloadData(data: Uint8Array | string | Blob, fileName: string, mime: string): void {
  const blob =
    data instanceof Blob ? data : new Blob([typeof data === 'string' ? data : (data as Uint8Array<ArrayBuffer>)], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoke after the click has been processed.
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export const MIME = {
  zip: 'application/zip',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv;charset=utf-8',
  png: 'image/png',
  svg: 'image/svg+xml',
  json: 'application/json',
} as const

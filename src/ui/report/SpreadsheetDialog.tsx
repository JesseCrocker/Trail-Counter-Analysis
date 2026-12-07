/**
 * Spreadsheet download dialog (SPEC §8.2): "Include hourly data" is on by default up to 300,000 rows, off above
 * that, and impossible above 1,000,000. Without it, a separate "Hourly data (.csv)" download is offered.
 */
import { useState } from 'react'
import { formatTotal } from '../../lib/format'
import { Button, Dialog, Spinner, Toggle } from '../primitives'
import { HOURLY_DEFAULT_ROWS, HOURLY_MAX_SHEET_ROWS } from './reportLogic'

export function SpreadsheetDialog({
  open,
  onClose,
  hourlyRows,
  onDownload,
  onDownloadCsv,
}: {
  open: boolean
  onClose: () => void
  hourlyRows: number
  onDownload: (includeHourly: boolean) => Promise<void>
  onDownloadCsv: () => Promise<void>
}) {
  const tooMany = hourlyRows > HOURLY_MAX_SHEET_ROWS
  const defaultOn = !tooMany && hourlyRows > 0 && hourlyRows <= HOURLY_DEFAULT_ROWS
  // The user's choice, if any; cleared on close so the default (which depends on the row count) applies next time.
  const [choice, setChoice] = useState<boolean | null>(null)
  const include = choice ?? defaultOn
  const [busy, setBusy] = useState<null | 'xlsx' | 'csv'>(null)
  const close = () => {
    setChoice(null)
    onClose()
  }

  const rows = `${formatTotal(hourlyRows)} ${hourlyRows === 1 ? 'row' : 'rows'}`
  const help = tooMany
    ? `Not available: ${rows} is more than one spreadsheet sheet can hold (limit ${formatTotal(HOURLY_MAX_SHEET_ROWS)}). Download the hourly data as a CSV file instead.`
    : hourlyRows === 0
      ? 'There are no records to list.'
      : hourlyRows > HOURLY_DEFAULT_ROWS
        ? `Adds a sheet with every record (${rows}). Off by default because it makes the file large and slow to open.`
        : `Adds a sheet with every record (${rows}): site, date and time, users.`

  const run = async (kind: 'xlsx' | 'csv') => {
    setBusy(kind)
    try {
      if (kind === 'xlsx') await onDownload(include && !tooMany)
      else await onDownloadCsv()
      if (kind === 'xlsx') close()
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog
      open={open}
      title="Download the spreadsheet"
      onClose={() => {
        if (!busy) close()
      }}
      actions={
        <>
          {busy && <Spinner label="Creating the file…" />}
          <Button variant="ghost" onClick={close} disabled={busy !== null}>
            Cancel
          </Button>
          <Button variant="primary" icon="download" onClick={() => void run('xlsx')} disabled={busy !== null}>
            Download spreadsheet (.xlsx)
          </Button>
        </>
      }
    >
      <div className="report-dialog-body">
        <p>
          One workbook with an About sheet (settings and how the figures are calculated), report-ready tables for every
          chart, and tidy data sheets for your own analysis.
        </p>
        <Toggle checked={include && !tooMany} onChange={setChoice} disabled={tooMany || hourlyRows === 0} label="Include hourly data" help={help} />
        {(!include || tooMany) && hourlyRows > 0 && (
          <div className="report-dialog-alt">
            <p className="small muted">The hourly data can also be downloaded on its own:</p>
            <Button size="sm" icon="download" onClick={() => void run('csv')} disabled={busy !== null}>
              Hourly data (.csv)
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  )
}

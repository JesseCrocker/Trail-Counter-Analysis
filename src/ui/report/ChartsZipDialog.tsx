/**
 * "All charts (.zip)" dialog (SPEC §8.1): this scope or all scopes; renders one chart at a time with progress and
 * Cancel, then downloads `<project>-charts-YYYY-MM-DD.zip`.
 */
import { useEffect, useRef, useState } from 'react'
import { buildChartsZip, planChartsZip, type ChartsZipProgress } from '../../charts/chartsZip'
import { exportFileName } from '../../lib/naming'
import { nowIsoLocal } from '../../lib/time'
import type { AnalysisResult, ProjectConfig, ScopeAnalysis } from '../../lib/types'
import { downloadData, MIME } from '../download'
import { Button, Dialog, Segmented } from '../primitives'

type Choice = 'scope' | 'all'

export function ChartsZipDialog({
  open,
  onClose,
  analysis,
  scope,
  config,
  onDone,
  onError,
}: {
  open: boolean
  onClose: () => void
  analysis: AnalysisResult
  scope: ScopeAnalysis
  config: () => ProjectConfig
  onDone: (fileName: string, files: number, skipped: number) => void
  onError: (title: string, e: unknown) => void
}) {
  const [choice, setChoice] = useState<Choice>('scope')
  const [progress, setProgress] = useState<ChartsZipProgress | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const running = progress !== null

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [open])
  useEffect(() => () => abortRef.current?.abort(), [])

  const scopes = choice === 'all' ? analysis.scopes : [scope]
  const count = planChartsZip(analysis, scopes).length

  const start = async () => {
    const ac = new AbortController()
    abortRef.current = ac
    setProgress({ done: 0, total: count, label: 'Starting…' })
    try {
      const generatedAt = nowIsoLocal()
      const cfg = config()
      const res = await buildChartsZip({ config: cfg, analysis, scopes, generatedAt, signal: ac.signal, onProgress: setProgress })
      if (ac.signal.aborted) return
      const fileName = exportFileName(cfg, 'charts', generatedAt)
      downloadData(res.zip, fileName, MIME.zip)
      onDone(fileName, res.files.length, res.skipped.length)
      onClose()
    } catch (e) {
      if ((e as { name?: string })?.name !== 'AbortError') onError("Couldn't create the charts zip", e)
    } finally {
      if (abortRef.current === ac) abortRef.current = null
      setProgress(null)
    }
  }

  const cancel = () => {
    abortRef.current?.abort()
    setProgress(null)
  }

  return (
    <Dialog
      open={open}
      title="Download all charts"
      onClose={() => {
        cancel()
        onClose()
      }}
      actions={
        running ? (
          <Button variant="secondary" onClick={cancel}>
            Cancel
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" icon="download" onClick={() => void start()}>
              Create zip ({count} {count === 1 ? 'chart' : 'charts'})
            </Button>
          </>
        )
      }
    >
      <div className="report-dialog-body">
        <p>
          Every chart as a PNG image (light background, 1600 × 900), in one folder per site. Hour-of-day, day-of-week
          and heatmap charts come twice: all {analysis.periodNoun.toLowerCase()}s combined and the most recent one.
          Charts with nothing to draw are skipped and listed in README.txt.
        </p>
        {!running && (
          <Segmented
            label="Charts to include"
            value={choice}
            onChange={setChoice}
            options={[
              { value: 'scope', label: `This scope (${scope.label})` },
              { value: 'all', label: `All scopes (${analysis.scopes.length})` },
            ]}
          />
        )}
        {running && (
          <div className="report-progress" role="status" aria-live="polite">
            <progress max={progress.total} value={progress.done} aria-label="Charts rendered" />
            <p className="small">
              {progress.done < progress.total ? `Chart ${progress.done + 1} of ${progress.total}: ${progress.label}` : progress.label}
            </p>
          </div>
        )}
      </div>
    </Dialog>
  )
}

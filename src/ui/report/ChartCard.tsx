/**
 * One report chart (SPEC §7.6): title + one-line definition, the chart (or a specific empty state), a Table toggle
 * with the same numbers, and PNG / SVG / CSV downloads (exports always light theme, 1600 × 900, SPEC §8.1).
 */
import { useId, useMemo, useState } from 'react'
import { EChart } from '../../charts/EChart'
import { chartExportFileName, exportChartFile, type ExportContext } from '../../charts/exportChart'
import { buildChart } from '../../charts/options/index'
import { METRIC_CHARTS, SCREEN_FRAME, SEASON_FILTERED, WIDTH_AWARE, type ChartId, type Metric } from '../../charts/options/types'
import { buildTable, tableToCsv } from '../../charts/tableData'
import type { ChartTheme } from '../../charts/theme'
import type { AnalysisResult, ScopeAnalysis, SeasonSel } from '../../lib/types'
import { downloadData, MIME } from '../download'
import { Icon } from '../icons'
import { Button, EmptyState, Segmented } from '../primitives'
import { ChartLegend, ColorScaleLegend } from './ChartLegend'
import { ChartTable } from './ChartTable'
import { useElementWidth } from './useMediaQuery'

const WIDE: readonly ChartId[] = ['A3', 'A4', 'A5', 'A8', 'A10']

const METRIC_OPTIONS: { value: Metric; label: string }[] = [
  { value: 'total', label: 'Total' },
  { value: 'avg', label: 'Avg per complete day' },
]

export function ChartCard({
  id,
  analysis,
  scope,
  season,
  theme,
  exportContext,
  onError,
}: {
  id: ChartId
  analysis: AnalysisResult
  scope: ScopeAnalysis
  season: SeasonSel
  theme: ChartTheme
  /** Config + generated-at for export headers/footnotes (called at click time). */
  exportContext: () => Omit<ExportContext, 'analysis' | 'scope'>
  onError: (title: string, e: unknown) => void
}) {
  const [metric, setMetric] = useState<Metric>('total')
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const titleId = useId()
  const seasonFiltered = SEASON_FILTERED.includes(id)
  const sel = seasonFiltered ? season : 'all'
  // Charts that lay out to their width (A10's grid of pies) get the body's measured width in the frame.
  const widthAware = WIDTH_AWARE.includes(id)
  const [bodyRef, bodyWidth] = useElementWidth<HTMLDivElement>(widthAware)
  const width = widthAware ? bodyWidth : null

  const model = useMemo(
    () => buildChart(id, { analysis, scope, season: sel, metric, theme }, width === null ? SCREEN_FRAME : { ...SCREEN_FRAME, width }),
    [id, analysis, scope, sel, metric, theme, width],
  )
  const table = useMemo(() => buildTable(id, { analysis, scope, season: sel, metric }), [id, analysis, scope, sel, metric])

  const spec = { id, season: sel, metric }
  const download = (kind: 'png' | 'svg' | 'csv') => {
    const ctx: ExportContext = { ...exportContext(), analysis, scope }
    try {
      if (kind === 'csv') {
        downloadData(tableToCsv(table), chartExportFileName(spec, ctx, 'csv'), MIME.csv)
        return
      }
      const file = exportChartFile(spec, ctx, kind)
      if (file) downloadData(file.data, file.fileName, file.mime)
    } catch (e) {
      onError(`Couldn't create the ${kind.toUpperCase()} file`, e)
    }
  }

  const empty = model.empty !== null
  return (
    <section className={`chart-card${WIDE.includes(id) ? ' chart-card-wide' : ''}`} aria-labelledby={titleId} data-chart={id}>
      <header className="chart-card-head">
        <div className="chart-card-titles">
          <h3 className="chart-card-title" id={titleId}>
            {model.title}
          </h3>
          <p className="chart-card-def">{model.definition}</p>
          {seasonFiltered && !empty && <p className="chart-card-season">{model.seasonText}</p>}
        </div>
        <div className="chart-card-tools">
          <Button
            size="sm"
            variant={view === 'table' ? 'secondary' : 'ghost'}
            icon="table"
            aria-pressed={view === 'table'}
            onClick={() => setView(view === 'table' ? 'chart' : 'table')}
          >
            Table
          </Button>
          <span className="chart-card-downloads" role="group" aria-label={`Download ${model.title}`}>
            <Button size="sm" variant="ghost" icon="download" disabled={empty} aria-label={`Download ${model.title} as PNG image`} onClick={() => download('png')}>
              PNG
            </Button>
            <Button size="sm" variant="ghost" disabled={empty} aria-label={`Download ${model.title} as SVG image`} onClick={() => download('svg')}>
              SVG
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={table.rows.length === 0}
              aria-label={`Download ${model.title} table as CSV`}
              onClick={() => download('csv')}
            >
              CSV
            </Button>
          </span>
        </div>
      </header>

      {METRIC_CHARTS.includes(id) && (
        <div className="chart-card-controls">
          <Segmented label={`${model.title}: show`} value={metric} onChange={setMetric} options={METRIC_OPTIONS} />
        </div>
      )}

      {view === 'chart' ? (
        <>
          {!empty && <ChartLegend items={model.legend} />}
          <div className="chart-card-body" ref={bodyRef}>
            {empty || !model.option ? (
              <EmptyState title={model.empty?.title ?? 'Nothing to show'}>{model.empty?.body}</EmptyState>
            ) : (
              <EChart option={model.option} height={model.height} ariaLabel={model.ariaLabel} />
            )}
          </div>
          {!empty && model.scale && <ColorScaleLegend scale={model.scale} />}
        </>
      ) : (
        <div className="chart-card-body">
          <ChartTable table={table} />
        </div>
      )}

      {view === 'chart' && (model.cautions.length > 0 || model.notes.length > 0) && (
        <ul className="chart-notes">
          {model.cautions.map((c) => (
            <li key={c} className="chart-caution">
              <Icon name="alert" size={16} />
              <span>{c}</span>
            </li>
          ))}
          {model.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </section>
  )
}

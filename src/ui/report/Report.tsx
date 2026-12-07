/**
 * Report (SPEC §6–§8.1): header with Spreadsheet (.xlsx) / All charts (.zip) / Save project; scope tabs (All sites
 * first); coverage summary and notes; the season filter for the hour and weekday charts; chart cards A1–A8 (and A10,
 * share of users by site, on the All-sites tab), each with a table view and PNG / SVG / CSV downloads. While the engine recomputes, the charts stay visible under an
 * "Updating…" overlay.
 */
import { useCallback, useId, useState } from 'react'
import { CHART_IDS, chartApplies } from '../../charts/options/types'
import { effectiveSeasonSel, scopeSeasons, seasonFilterOptions } from '../../charts/options/seasons'
import { CHART_THEMES, useResolvedTheme } from '../../charts/theme'
import type { Snapshot } from '../../engine/protocol'
import { removedSitesOf } from '../../lib/config'
import { nowIsoLocal } from '../../lib/time'
import { ALL_SITES, type ProjectConfig, type SeasonSel } from '../../lib/types'
import { useApp } from '../../state/store'
import { Button, Card, EmptyState, Select, Spinner } from '../primitives'
import { ChartCard } from './ChartCard'
import { ChartsZipDialog } from './ChartsZipDialog'
import { scopeTabId } from './reportLogic'
import { ScopeNav } from './ScopeNav'
import { ScopeSummary } from './ScopeSummary'
import { SpreadsheetDialog } from './SpreadsheetDialog'
import { useScopeTabs } from './useMediaQuery'
import './report.css'

export function Report() {
  const { state } = useApp()
  if (!state.snapshot) return null
  return <ReportBody snapshot={state.snapshot} />
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function ReportBody({ snapshot }: { snapshot: Snapshot }) {
  const { state, actions } = useApp()
  const analysis = snapshot.analysis
  const scopes = analysis.scopes
  const [scopeId, setScopeId] = useState<string>(ALL_SITES)
  const [seasonSel, setSeasonSel] = useState<SeasonSel>('all')
  const [dialog, setDialog] = useState<null | 'xlsx' | 'zip'>(null)
  const theme = CHART_THEMES[useResolvedTheme()]
  const tabs = useScopeTabs(scopes.length)
  const idBase = useId()
  const panelId = `${idBase}-panel`

  const scopeIndex = Math.max(
    0,
    scopes.findIndex((s) => s.scope === scopeId),
  )
  const scope = scopes[scopeIndex]
  const noun = analysis.periodNoun
  const sel = scope ? effectiveSeasonSel(seasonSel, scope) : 'all'

  // Export headers use the snapshot's config (the numbers were computed from it) with the current project name.
  const projectName = state.config.projectName
  const exportConfig = useCallback((): ProjectConfig => ({ ...snapshot.config, projectName }), [snapshot.config, projectName])
  const exportContext = useCallback(() => ({ config: exportConfig(), generatedAt: nowIsoLocal() }), [exportConfig])
  const onError = useCallback(
    (title: string, e: unknown) => actions.notify({ kind: 'generic', level: 'error', title, body: messageOf(e), dismissible: true }),
    [actions],
  )

  const busy = state.loading !== null
  const headerActions = (
    <>
      <Button icon="download" onClick={() => setDialog('xlsx')} disabled={busy}>
        Spreadsheet (.xlsx)
      </Button>
      <Button icon="image" onClick={() => setDialog('zip')} disabled={busy || !scope}>
        All charts (.zip)
      </Button>
      <Button icon="save" onClick={() => void actions.saveProject()} disabled={busy}>
        Save project
      </Button>
    </>
  )

  return (
    <Card id="report" title="Report" actions={headerActions} className="report">
      {!scope ? (
        removedSitesOf(snapshot.rawNames, snapshot.config).length > 0 ? (
          <EmptyState title="Every site is removed">Restore a site under Sites (step 2) to see the report.</EmptyState>
        ) : (
          <EmptyState title="No sites with data yet">Add counter files with data to see the report.</EmptyState>
        )
      ) : (
        <>
          <ScopeNav scopes={scopes} value={scope.scope} onChange={setScopeId} tabs={tabs} idBase={idBase} panelId={panelId} />
          <div
            id={panelId}
            className="report-panel"
            {...(tabs ? { role: 'tabpanel', 'aria-labelledby': scopeTabId(idBase, scopeIndex) } : { role: 'region', 'aria-label': `Report for ${scope.label}` })}
          >
            <ScopeSummary analysis={analysis} scope={scope} />
            {scope.seasonKeys.length > 0 && (
              <div className="report-filter">
                <Select
                  label={`${noun} for the hour, weekday and heatmap charts`}
                  value={sel}
                  onChange={setSeasonSel}
                  options={seasonFilterOptions(scopeSeasons(analysis, scope), noun)}
                />
              </div>
            )}
            <div className={`report-charts${state.computing ? ' is-updating' : ''}`} aria-busy={state.computing}>
              {state.computing && (
                <div className="report-updating" role="status">
                  <Spinner label="Updating" />
                  <span>Updating…</span>
                </div>
              )}
              {CHART_IDS.filter((id) => chartApplies(id, scope)).map((id) => (
                <ChartCard
                  key={id}
                  id={id}
                  analysis={analysis}
                  scope={scope}
                  season={sel}
                  theme={theme}
                  exportContext={exportContext}
                  onError={onError}
                />
              ))}
            </div>
          </div>
        </>
      )}

      <SpreadsheetDialog
        open={dialog === 'xlsx'}
        onClose={() => setDialog(null)}
        hourlyRows={snapshot.hourlyRows}
        onDownload={(includeHourly) => actions.downloadWorkbook({ includeHourly })}
        onDownloadCsv={() => actions.downloadHourlyCsv()}
      />
      {scope && (
        <ChartsZipDialog
          open={dialog === 'zip'}
          onClose={() => setDialog(null)}
          analysis={analysis}
          scope={scope}
          config={exportConfig}
          onError={onError}
          onDone={(fileName, files, skipped) =>
            actions.notify({
              kind: 'generic',
              level: 'success',
              title: `Saved ${fileName}`,
              body: `${files} ${files === 1 ? 'chart' : 'charts'}${skipped ? `; ${skipped} skipped because there was nothing to draw (listed in README.txt)` : ''}.`,
              dismissible: true,
            })
          }
        />
      )}
    </Card>
  )
}

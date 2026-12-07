/**
 * "All charts (.zip)" (SPEC §8.1): every chart of the chosen scope(s) as a PNG, rendered one at a time with progress
 * and Cancel. A1, A2 and A8 come twice (all seasons combined + the most recent season); the others once (totals).
 * A10 (share of users by site) is in the All-sites folder only. Organised as `<scope>/<NN>-<analysis>[-<season>].png`,
 * where NN is the chart's place in the report order, so a chart has the same number in every folder; empty charts are
 * skipped and listed in README.txt.
 */
import { zipSync, strToU8, type Zippable } from 'fflate'
import { describeWindow } from '../lib/season'
import { slugify } from '../lib/naming'
import type { AnalysisResult, ProjectConfig, ScopeAnalysis } from '../lib/types'
import { APP_NAME } from '../lib/version'
import type { EChartsOption } from './echarts'
import { buildExportOption, dataUrlToBytes, EXPORT_HEIGHT, EXPORT_WIDTH, fileSeasonPart, renderPngDataUrl, type ExportSpec } from './exportChart'
import { buildChart } from './options/index'
import { latestSeasonKey, seasonSelText, scopeSeasons } from './options/seasons'
import { chartExportTitle } from './options/text'
import { CHART_IDS, chartApplies, SEASON_FILTERED } from './options/types'
import { CHART_THEMES } from './theme'

export interface ChartsZipJob {
  scope: ScopeAnalysis
  spec: ExportSpec
  /** Path inside the zip. */
  path: string
  /** "All sites · Users per hour of day · All seasons combined" */
  description: string
}

export interface ChartsZipProgress {
  done: number
  total: number
  label: string
}

export interface ChartsZipResult {
  zip: Uint8Array
  files: string[]
  skipped: { description: string; reason: string }[]
}

/** The charts to render, in order, with their zip paths. */
export function planChartsZip(analysis: AnalysisResult, scopes: ScopeAnalysis[]): ChartsZipJob[] {
  const jobs: ChartsZipJob[] = []
  const usedFolders = new Set<string>()
  const noun = analysis.periodNoun
  for (const scope of scopes) {
    let folder = slugify(scope.label, 'scope')
    for (let n = 2; usedFolders.has(folder); n++) folder = `${slugify(scope.label, 'scope')}-${n}`
    usedFolders.add(folder)
    const seasons = scopeSeasons(analysis, scope)
    CHART_IDS.forEach((id, idx) => {
      if (!chartApplies(id, scope)) return
      const nn = String(idx + 1).padStart(2, '0')
      const sels = ['all']
      if (SEASON_FILTERED.includes(id)) {
        const latest = latestSeasonKey(scope)
        if (latest !== null) sels.push(String(latest))
      }
      for (const season of sels) {
        const spec: ExportSpec = { id, season, metric: 'total' }
        const title = chartExportTitle(id, noun, 'total')
        const part = fileSeasonPart(spec, analysis, scope)
        const path = `${folder}/${nn}-${slugify(title, 'chart')}${part ? `-${slugify(part, 'season')}` : ''}.png`
        const desc = [scope.label, title]
        if (SEASON_FILTERED.includes(id)) desc.push(seasonSelText(season, seasons, noun))
        jobs.push({ scope, spec, path, description: desc.join(' · ') })
      }
    })
  }
  return jobs
}

function abortError(): Error {
  return typeof DOMException !== 'undefined' ? new DOMException('Cancelled', 'AbortError') : Object.assign(new Error('Cancelled'), { name: 'AbortError' })
}

export function readmeText(o: {
  config: ProjectConfig
  analysis: AnalysisResult
  generatedAt: string
  files: { path: string; description: string }[]
  skipped: { description: string; reason: string }[]
}): string {
  const s = o.analysis.season
  const noun = o.analysis.periodNoun
  const lines = [
    `Charts: ${o.config.projectName || 'Trail counts'}`,
    `Generated ${o.generatedAt.slice(0, 16).replace('T', ' ')} with ${APP_NAME}.`,
    '',
    `${noun}: ${describeWindow(s)}. Week numbering: ${s.weekStart === 'iso' ? 'ISO weeks (Mon–Sun)' : `weeks from ${noun.toLowerCase()} start`}.`,
    `Each image is ${EXPORT_WIDTH} × ${EXPORT_HEIGHT} (drawn at twice that many pixels). The footnote of each image lists the sites, settings and data range behind it.`,
    'Figures are calculated by this tool from your counter files; the spreadsheet download has every number in table form.',
    '',
    `Files (${o.files.length})`,
    ...o.files.map((f) => `  ${f.path}  —  ${f.description}`),
  ]
  if (o.skipped.length) {
    lines.push('', `Skipped because there is nothing to draw (${o.skipped.length})`, ...o.skipped.map((x) => `  ${x.description}: ${x.reason}`))
  }
  return lines.join('\r\n') + '\r\n'
}

/**
 * Render the planned charts into a zip. `render` turns an export option into PNG bytes (defaults to the offscreen
 * canvas renderer; tests inject a stub). Yields to the browser between charts; throws an AbortError when cancelled.
 */
export async function buildChartsZip(o: {
  config: ProjectConfig
  analysis: AnalysisResult
  scopes: ScopeAnalysis[]
  generatedAt: string
  signal?: AbortSignal
  onProgress?: (p: ChartsZipProgress) => void
  render?: (option: EChartsOption) => Uint8Array
}): Promise<ChartsZipResult> {
  const render = o.render ?? ((opt: EChartsOption) => dataUrlToBytes(renderPngDataUrl(opt)))
  const jobs = planChartsZip(o.analysis, o.scopes)
  const files: Zippable = {}
  const written: { path: string; description: string }[] = []
  const skipped: { description: string; reason: string }[] = []
  for (let i = 0; i < jobs.length; i++) {
    if (o.signal?.aborted) throw abortError()
    const job = jobs[i]
    o.onProgress?.({ done: i, total: jobs.length, label: job.description })
    await new Promise((r) => setTimeout(r, 0))
    if (o.signal?.aborted) throw abortError()
    const ctx = { config: o.config, analysis: o.analysis, scope: job.scope, generatedAt: o.generatedAt }
    const probe = buildChart(job.spec.id, { analysis: o.analysis, scope: job.scope, season: job.spec.season, metric: job.spec.metric, theme: CHART_THEMES.light })
    const built = probe.empty ? null : buildExportOption(job.spec, ctx)
    if (!built) {
      skipped.push({ description: job.description, reason: probe.empty?.title ?? 'Nothing to draw' })
      continue
    }
    files[job.path] = [render(built.option), { level: 0 }]
    written.push({ path: job.path, description: job.description })
  }
  o.onProgress?.({ done: jobs.length, total: jobs.length, label: 'Packing the zip file…' })
  files['README.txt'] = strToU8(readmeText({ config: o.config, analysis: o.analysis, generatedAt: o.generatedAt, files: written, skipped }))
  return { zip: zipSync(files), files: written.map((f) => f.path), skipped }
}

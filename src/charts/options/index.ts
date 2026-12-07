/**
 * Chart registry: build any report chart (A1–A8, A10) as a ChartModel. Pure — used by the on-screen cards, the PNG/SVG
 * exports and the charts zip.
 */
import { buildDaily } from './daily'
import { buildDayOfWeek } from './dayOfWeek'
import { buildHeatmap } from './heatmap'
import { buildHourOfDay } from './hourOfDay'
import { buildMonthly } from './monthly'
import { buildSeasonChange } from './seasonChange'
import { buildSeasonTotals } from './seasonTotals'
import { buildSiteShare } from './siteShare'
import { SCREEN_FRAME, type ChartId, type ChartInput, type ChartModel, type Frame } from './types'
import { buildWeekly } from './weekly'

const BUILDERS: Record<ChartId, (input: ChartInput, frame: Frame) => ChartModel> = {
  A1: buildHourOfDay,
  A2: buildDayOfWeek,
  A3: buildDaily,
  A4: buildWeekly,
  A5: buildMonthly,
  A6: buildSeasonTotals,
  A7: buildSeasonChange,
  A8: buildHeatmap,
  A10: buildSiteShare,
}

export function buildChart(id: ChartId, input: ChartInput, frame: Frame = SCREEN_FRAME): ChartModel {
  return BUILDERS[id](input, frame)
}

export * from './types'
export { chartDefinition, chartExportTitle, chartTitle, ESTIMATED_MARKER } from './text'
export {
  capSeasons,
  effectiveSeasonSel,
  latestSeasonKey,
  MAX_CHART_SEASONS,
  scopeSeasons,
  seasonDisplay,
  seasonFilterOptions,
  seasonSelText,
  statusText,
  type ScopeSeason,
} from './seasons'

/**
 * Types shared by the pure chart builders (A1–A8, SPEC §6.2; A10, SPEC §6.3). A builder turns analysis data + a theme + a frame into
 * a ChartModel: the ECharts option plus everything the card and the exports show around it (title, definition,
 * legend, notes, empty state). Builders never touch the DOM, so they are unit-tested directly and reused by the
 * offscreen exports (src/charts/exportChart.ts) and the charts zip (src/charts/chartsZip.ts).
 */
import type { EChartsOption } from '../echarts'
import type { ChartTheme } from '../theme'
import type { AnalysisResult, ScopeAnalysis, SeasonSel } from '../../lib/types'

export type ChartId = 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6' | 'A7' | 'A8' | 'A10'

/** Report order (cards, charts zip numbering). A10 is last so the other charts keep their zip numbers. */
export const CHART_IDS: readonly ChartId[] = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A10']

/** Charts that follow the season filter ("All seasons combined" or one season). */
export const SEASON_FILTERED: readonly ChartId[] = ['A1', 'A2', 'A8']

/** Charts with a Total / Avg per complete day toggle. */
export const METRIC_CHARTS: readonly ChartId[] = ['A4', 'A5', 'A10']

/** Charts shown only on the All-sites scope (they compare the sites in it). */
export const ALL_SITES_ONLY: readonly ChartId[] = ['A10']

/** Charts whose layout depends on the width they are drawn at (the card passes its width in the frame). */
export const WIDTH_AWARE: readonly ChartId[] = ['A10']

/** Whether a chart belongs on a scope's report (cards, charts zip). */
export function chartApplies(id: ChartId, scope: { isAll: boolean }): boolean {
  return !ALL_SITES_ONLY.includes(id) || scope.isAll
}

export type Metric = 'total' | 'avg'

export interface ChartInput {
  analysis: AnalysisResult
  scope: ScopeAnalysis
  /** "all" or a season key (A1, A2, A8 only). */
  season: SeasonSel
  /** Total or average per complete day (A4, A5, A10 only). */
  metric: Metric
  theme: ChartTheme
}

/**
 * Space and type size around the plot. On screen the card supplies the title and legend in HTML; in an export the
 * header, legend and footnote are drawn into the image, so the frame reserves room for them.
 */
export interface Frame {
  export: boolean
  /** Base font size for axis labels (px). */
  font: number
  /** Space above the plot area reserved for the export header + legend (px). */
  top: number
  /** Space below the plot area reserved for the export footnote (px). */
  bottom: number
  /** Left / right padding (px). */
  side: number
  /**
   * Full drawing width in CSS px, when known (WIDTH_AWARE charts lay out to it: the card's measured width on screen,
   * the image width in an export). Others ignore it.
   */
  width?: number
  /** Full drawing height in CSS px (exports only; on screen a chart picks its own height). */
  height?: number
}

export const SCREEN_FRAME: Frame = { export: false, font: 12, top: 0, bottom: 0, side: 0 }

/** How a legend swatch is drawn (mirrors the mark). */
export type LegendMark = 'line' | 'bar' | 'hollow' | 'hatched' | 'diamond'

export interface LegendItem {
  name: string
  color: string
  mark: LegendMark
  /** Drawn lighter (partial or in-progress season). */
  faded?: boolean
}

export interface ChartEmpty {
  title: string
  body?: string
}

export interface ChartModel {
  id: ChartId
  title: string
  /** One-line definition under the title. */
  definition: string
  /** The season(s) shown, e.g. "All seasons combined" or "2022–23 to 2024–25". */
  seasonText: string
  /** Set instead of an option when there is nothing to draw (specific empty state, SPEC §7.6). */
  empty: ChartEmpty | null
  option: EChartsOption | null
  /** Series and encoding keys (always ≥ 2 entries when there are ≥ 2 series). */
  legend: LegendItem[]
  /** Plain-language notes shown under the chart (and in export footnotes). */
  notes: string[]
  /** Cautions shown with a warning marker (estimated averages, few days). */
  cautions: string[]
  ariaLabel: string
  /** Suggested on-screen height in px. */
  height: number
  /**
   * Colour-scale legend for the heatmap. On screen it is drawn in HTML under the chart (so it fits any width); in an
   * export the chart's own visualMap draws it.
   */
  scale?: ColorScale
}

export interface ColorScale {
  /** Ramp, low → high. */
  colors: string[]
  min: string
  max: string
  label: string
}

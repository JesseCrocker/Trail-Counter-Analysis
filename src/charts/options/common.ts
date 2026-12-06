/**
 * Shared chart anatomy (data-viz method): one value axis, recessive solid hairline grid, text in text colours (never
 * series colours), thin marks (columns ≤ 24px with a 4px rounded data end and a square baseline; 2px lines; markers
 * ≥ 8px with a surface ring), tooltips whose value leads and whose rows are keyed by a short line in the series
 * colour. Colours come only from the ChartTheme (src/charts/theme.ts).
 */
import { formatAxis } from '../../lib/format'
import type { ChartTheme } from '../theme'
import type { Frame, LegendItem } from './types'

export const BAR_MAX_WIDTH = 24
export const LINE_WIDTH = 2
/** Filled marker: 10px including its 2px surface ring (≥ 8px of colour). */
export const MARKER_SIZE = 10
/** Hollow marker: surface fill with a 2px ring in the series colour. */
export const HOLLOW_SIZE = 9
/** Opacity of partial / in-progress seasons and partial periods ("drawn lighter"). */
export const FADED_OPACITY = 0.5

type Obj = Record<string, unknown>

/* ------------------------------------------------------------------ */
/* Text and colour utilities                                           */
/* ------------------------------------------------------------------ */

/** Escape text for the HTML tooltip (labels can come from user files). */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

/** "#rrggbb" / "#rgb" → "rgba(r, g, b, a)". Other colour strings are returned unchanged. */
export function withAlpha(color: string, alpha: number): string {
  let hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)?.[1]
  if (!hex) return color
  if (hex.length === 3) hex = hex.replace(/./g, (c) => c + c)
  const n = parseInt(hex, 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

/* ------------------------------------------------------------------ */
/* Option skeleton                                                     */
/* ------------------------------------------------------------------ */

export function baseOption(theme: ChartTheme, frame: Frame): Obj {
  const o: Obj = {
    backgroundColor: frame.export ? theme.surface : 'transparent',
    textStyle: { fontFamily: theme.fontFamily, fontSize: frame.font, color: theme.textSecondary },
    useUTC: true,
  }
  if (frame.export) o.animation = false
  return o
}

/**
 * Plot area. The bounds include axis labels and axis names (outerBoundsContain 'all'), so long labels never clip;
 * the frame adds room for the export header and footnote.
 */
export function gridFor(frame: Frame, extra: { top?: number; bottom?: number; right?: number } = {}): Obj {
  return {
    left: frame.side + 2,
    right: frame.side + (extra.right ?? 12),
    top: frame.top + 4 + (extra.top ?? 0),
    bottom: frame.bottom + 2 + (extra.bottom ?? 0),
    outerBoundsMode: 'same',
    outerBoundsContain: 'all',
  }
}

export function categoryAxis(
  theme: ChartTheme,
  frame: Frame,
  data: string[],
  opts: {
    name?: string
    interval?: number | 'auto' | ((index: number, value: string) => boolean)
    formatter?: (value: string, index: number) => string
    boundaryGap?: boolean
    inverse?: boolean
    vertical?: boolean
  } = {},
): Obj {
  return {
    type: 'category',
    data,
    inverse: opts.inverse ?? false,
    boundaryGap: opts.boundaryGap ?? true,
    name: opts.name,
    nameLocation: 'middle',
    nameGap: Math.round(frame.font * 2.2),
    nameTextStyle: { color: theme.textSecondary, fontSize: frame.font },
    axisLine: { show: !opts.vertical, lineStyle: { color: theme.axis, width: 1 } },
    axisTick: { show: false },
    axisLabel: {
      color: theme.textSecondary,
      fontSize: frame.font,
      interval: opts.interval ?? 'auto',
      hideOverlap: true,
      ...(opts.formatter ? { formatter: opts.formatter } : {}),
    },
    splitLine: { show: false },
  }
}

export function valueAxis(
  theme: ChartTheme,
  frame: Frame,
  name: string,
  opts: { formatter?: (v: number) => string; min?: number | ((e: { min: number }) => number) } = {},
): Obj {
  return {
    type: 'value',
    name,
    nameLocation: 'end',
    nameGap: Math.round(frame.font * 1.1),
    nameTextStyle: { color: theme.textSecondary, fontSize: frame.font, align: 'left' },
    min: opts.min ?? 0,
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { color: theme.textSecondary, fontSize: frame.font, formatter: opts.formatter ?? formatAxis },
    splitLine: { show: true, lineStyle: { color: theme.grid, width: 1, type: 'solid' } },
  }
}

/* ------------------------------------------------------------------ */
/* Tooltip                                                             */
/* ------------------------------------------------------------------ */

export interface TipRow {
  /** Series colour for the line key. */
  color?: string
  value: string
  label?: string
  /** Secondary line under the row (e.g. "partial: 18 of 24 h"). */
  detail?: string
}

/** Tooltip body: header, rows keyed by a short line, value strong, label secondary. All text is escaped here. */
export function tooltipHtml(theme: ChartTheme, header: string, rows: TipRow[], footer: string[] = []): string {
  const sec = `color:${theme.textSecondary}`
  const out: string[] = [`<div style="font-weight:600;margin-bottom:4px;color:${theme.textPrimary}">${escapeHtml(header)}</div>`]
  for (const r of rows) {
    const key = r.color
      ? `<span style="display:inline-block;width:12px;height:2px;border-radius:1px;background:${r.color};flex:none"></span>`
      : ''
    out.push(
      `<div style="display:flex;align-items:center;gap:8px;line-height:1.5">${key}` +
        `<span style="font-weight:600;color:${theme.textPrimary};font-variant-numeric:tabular-nums">${escapeHtml(r.value)}</span>` +
        (r.label ? `<span style="${sec}">${escapeHtml(r.label)}</span>` : '') +
        `</div>`,
    )
    if (r.detail) out.push(`<div style="${sec};font-size:11px;padding-left:${r.color ? 20 : 0}px">${escapeHtml(r.detail)}</div>`)
  }
  for (const f of footer) out.push(`<div style="${sec};font-size:11px;margin-top:4px;max-width:280px;white-space:normal">${escapeHtml(f)}</div>`)
  return out.join('')
}

export function tooltip(
  theme: ChartTheme,
  trigger: 'axis' | 'item',
  formatter: (params: unknown) => string,
  pointer: 'line' | 'shadow' | 'none' = 'none',
): Obj {
  const axisPointer =
    pointer === 'line'
      ? { type: 'line', snap: true, lineStyle: { color: theme.axis, width: 1, type: 'solid' } }
      : pointer === 'shadow'
        ? { type: 'shadow', shadowStyle: { color: withAlpha(theme.textSecondary, 0.08) } }
        : { type: 'none' }
  return {
    show: true,
    trigger,
    confine: true,
    axisPointer,
    backgroundColor: theme.surface,
    borderColor: theme.axis,
    borderWidth: 1,
    padding: [8, 10],
    textStyle: { color: theme.textPrimary, fontSize: 12, fontFamily: theme.fontFamily },
    extraCssText: `border-radius:6px;box-shadow:0 2px 10px ${withAlpha(theme.textPrimary, 0.12)};`,
    formatter,
  }
}

/** Category index of an axis-tooltip param (works for `[index, value]` pairs and plain values). */
export function paramIndex(p: unknown): number {
  const q = p as { dataIndex?: number; value?: unknown; data?: unknown }
  const v = (q.data && typeof q.data === 'object' && 'value' in (q.data as Obj) ? (q.data as Obj).value : q.value) as unknown
  if (Array.isArray(v) && typeof v[0] === 'number') return v[0]
  return q.dataIndex ?? 0
}

export function asParams(p: unknown): { seriesIndex: number; dataIndex: number; seriesName: string; value: unknown; data: unknown }[] {
  return (Array.isArray(p) ? p : [p]) as { seriesIndex: number; dataIndex: number; seriesName: string; value: unknown; data: unknown }[]
}

/* ------------------------------------------------------------------ */
/* Marks                                                               */
/* ------------------------------------------------------------------ */

/** 45° tone-on-tone hatch for partial periods (the non-colour cue next to "lighter"). */
export function hatchDecal(color: string): Obj {
  return {
    symbol: 'rect',
    symbolSize: 1,
    color: withAlpha(color, 0.75),
    dashArrayX: [1, 0],
    dashArrayY: [2, 3],
    rotation: -Math.PI / 4,
  }
}

/** Column style: 4px rounded data end, square at the baseline; partial = lighter + hatched. */
export function barItemStyle(color: string, opts: { partial?: boolean; negative?: boolean } = {}): Obj {
  const s: Obj = {
    color: opts.partial ? withAlpha(color, 0.4) : color,
    borderRadius: opts.negative ? [0, 0, 4, 4] : [4, 4, 0, 0],
  }
  if (opts.partial) s.decal = hatchDecal(color)
  return s
}

export function barSeries(name: string, data: unknown[], color: string, extra: Obj = {}): Obj {
  return {
    type: 'bar',
    name,
    data,
    barMaxWidth: BAR_MAX_WIDTH,
    barGap: '12%',
    barCategoryGap: '24%',
    itemStyle: { color, borderRadius: [4, 4, 0, 0] },
    emphasis: { focus: 'none', itemStyle: { opacity: 0.85 } },
    ...extra,
  }
}

/** A 2px line series aligned on a category axis with `[index, value | null]` points (null = gap). */
export function lineSeries(theme: ChartTheme, name: string, data: unknown[], color: string, opts: { faded?: boolean; z?: number } = {}): Obj {
  const opacity = opts.faded ? FADED_OPACITY + 0.15 : 1
  return {
    type: 'line',
    name,
    data,
    connectNulls: false,
    smooth: false,
    showSymbol: true,
    showAllSymbol: true,
    symbol: 'circle',
    symbolSize: MARKER_SIZE,
    z: opts.z ?? 2,
    lineStyle: { width: LINE_WIDTH, color, opacity, cap: 'round', join: 'round' },
    itemStyle: { color, borderColor: theme.surface, borderWidth: 2, opacity },
    emphasis: { focus: 'series', lineStyle: { width: LINE_WIDTH + 0.5 } },
    blur: { lineStyle: { opacity: 0.25 }, itemStyle: { opacity: 0.25 } },
  }
}

/** Filled marker with a 2px surface ring. */
export function filledPoint(theme: ChartTheme, color: string): Obj {
  return { symbol: 'circle', symbolSize: MARKER_SIZE, itemStyle: { color, borderColor: theme.surface, borderWidth: 2 } }
}

/** Hollow marker (partial period): surface fill, 2px ring in the series colour. */
export function hollowPoint(theme: ChartTheme, color: string): Obj {
  return { symbol: 'circle', symbolSize: HOLLOW_SIZE, itemStyle: { color: theme.surface, borderColor: color, borderWidth: 2 } }
}

/* ------------------------------------------------------------------ */
/* Export legend (drawn as graphic elements so every mark type fits)   */
/* ------------------------------------------------------------------ */

function textWidth(s: string, font: number): number {
  return Math.ceil(s.length * font * 0.52)
}

/** Lay out legend items in rows across `width`, starting at (left, top). Returns graphic elements and the height. */
export function legendGraphic(items: LegendItem[], theme: ChartTheme, font: number, left: number, top: number, width: number): { elements: Obj[]; height: number } {
  const elements: Obj[] = []
  if (items.length === 0) return { elements, height: 0 }
  const rowH = Math.round(font * 1.8)
  const sw = Math.round(font * 1.2)
  let x = left
  let y = top
  for (const it of items) {
    const w = sw + 8 + textWidth(it.name, font) + 22
    if (x > left && x + w > left + width) {
      x = left
      y += rowH
    }
    const cy = y + rowH / 2
    const op = it.faded ? FADED_OPACITY + 0.15 : 1
    if (it.mark === 'line') {
      elements.push({ type: 'rect', shape: { x, y: cy - 1.5, width: sw, height: 3, r: 1.5 }, style: { fill: it.color, opacity: op } })
    } else if (it.mark === 'hollow') {
      elements.push({ type: 'circle', shape: { cx: x + sw / 2, cy, r: 4.5 }, style: { fill: theme.surface, stroke: it.color, lineWidth: 2 } })
    } else if (it.mark === 'diamond') {
      const r = 6
      const cx = x + sw / 2
      elements.push({ type: 'polygon', shape: { points: [[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy]] }, style: { fill: it.color } })
    } else {
      const s = Math.round(font * 0.9)
      elements.push({
        type: 'rect',
        shape: { x: x + (sw - s) / 2, y: cy - s / 2, width: s, height: s, r: 2 },
        style: it.mark === 'hatched' ? { fill: withAlpha(it.color, 0.4), stroke: it.color, lineWidth: 1 } : { fill: it.color, opacity: op },
      })
    }
    elements.push({
      type: 'text',
      x: x + sw + 8,
      y: cy,
      style: { text: it.name, fill: theme.textSecondary, font: `${font}px ${theme.fontFamily}`, verticalAlign: 'middle' },
    })
    x += w
  }
  return { elements, height: y + rowH - top }
}

/** Height the export legend would take (same layout as legendGraphic). */
export function legendHeight(items: LegendItem[], font: number, width: number): number {
  return legendGraphic(items, { surface: '', textSecondary: '', fontFamily: '' } as unknown as ChartTheme, font, 0, 0, width).height
}

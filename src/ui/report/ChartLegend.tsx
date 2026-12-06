/**
 * HTML legend for a chart card (wraps at any width). The swatch mirrors the mark: a short line for lines, a square
 * for columns, a hollow ring for partial points, a hatched square for partial columns, a diamond for the raw-change
 * marker. Swatch colours come from the chart theme; the text uses text colours.
 */
import type { CSSProperties } from 'react'
import type { ColorScale, LegendItem } from '../../charts/options/types'

export function ChartLegend({ items }: { items: LegendItem[] }) {
  if (items.length === 0) return null
  return (
    <ul className="chart-legend" aria-label="Legend">
      {items.map((it) => (
        <li key={`${it.mark}:${it.name}`} className="chart-legend-item">
          <span
            className={`chart-swatch chart-swatch-${it.mark}${it.faded ? ' is-faded' : ''}`}
            style={{ '--swatch': it.color } as CSSProperties}
            aria-hidden="true"
          />
          <span>{it.name}</span>
        </li>
      ))}
    </ul>
  )
}

/** Continuous colour scale (heatmap): label, then min ▭▭▭ max. */
export function ColorScaleLegend({ scale }: { scale: ColorScale }) {
  return (
    <div className="chart-scale" aria-label={`Colour scale: ${scale.label}, from ${scale.min} to ${scale.max}`} role="img">
      <span className="chart-scale-label">{scale.label}</span>
      <span className="chart-scale-row" aria-hidden="true">
        <span>{scale.min}</span>
        <span className="chart-scale-bar" style={{ background: `linear-gradient(to right, ${scale.colors.join(', ')})` }} />
        <span>{scale.max}</span>
      </span>
    </div>
  )
}

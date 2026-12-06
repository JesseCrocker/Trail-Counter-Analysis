/**
 * Tiny inline-SVG daily sparkline for merge-suggestion evidence (SPEC §6.4). No ECharts: it is decorative evidence
 * with an accessible text label; the same dates are written out next to it. Every sparkline of a pair shares one
 * day domain (and one y scale), so their date ranges line up.
 */
import type { Ms, TimelineDay } from '../../lib/types'
import { domainX, sparklinePaths } from './sitesModel'

const W = 240
const H = 28

export function Sparkline({
  days,
  domain,
  yMax,
  label,
}: {
  days: Pick<TimelineDay, 'date' | 'value' | 'hoursCovered'>[]
  domain: [Ms, Ms]
  yMax: number
  label: string
}) {
  const { line, area } = sparklinePaths(days, domain, yMax, W, H)
  return (
    <svg className="sparkline" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label} focusable="false">
      <line className="sparkline-base" x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} />
      {area && <path className="sparkline-area" d={area} />}
      {line && <path className="sparkline-line" d={line} vectorEffect="non-scaling-stroke" />}
    </svg>
  )
}

/** Fallback when daily values can't be shown for one name: a bar from its first to its last record. */
export function RangeBar({ first, last, domain, label }: { first: Ms; last: Ms; domain: [Ms, Ms]; label: string }) {
  const x0 = domainX(first, domain, W)
  const x1 = Math.max(x0 + 2, domainX(last, domain, W))
  return (
    <svg className="sparkline" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label} focusable="false">
      <line className="sparkline-base" x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} />
      <rect className="sparkline-range" x={x0} y={H / 2 - 4} width={x1 - x0} height={8} rx={2} />
    </svg>
  )
}

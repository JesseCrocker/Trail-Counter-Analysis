/**
 * Chart theme values (mirror src/styles/tokens.css). The categorical order is the CVD-safety
 * mechanism of the validated palette — never reorder or cycle it. Exports always use `light`.
 */
import { useEffect, useState } from 'react'

export type ResolvedTheme = 'light' | 'dark'

export interface ChartTheme {
  mode: ResolvedTheme
  surface: string
  page: string
  textPrimary: string
  textSecondary: string
  grid: string
  axis: string
  /** Categorical slots 0..7 (season colour slot = seasonKey mod 8). */
  series: string[]
  /**
   * De-emphasis grey for a folded "Other" part (A10). Validated next to its neighbours in a pie, slots 4 and 0 (CVD
   * ΔE 15.1 light / 12.0 dark, normal-vision ΔE ≥ 18).
   */
  other: string
  /**
   * Sequential ramp, near-zero first. Near zero recedes toward the surface and the busiest end stands furthest from it,
   * so "quiet" looks like empty background in both modes: darker means busier in light mode, brighter in dark mode.
   */
  sequential: string[]
  divergingNeg: string
  divergingMid: string
  divergingPos: string
  /** Tint for excluded / non-data spans (e.g. timeline exclusions). */
  excludedFill: string
  fontFamily: string
}

const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"

export const CHART_THEMES: Record<ResolvedTheme, ChartTheme> = {
  light: {
    mode: 'light',
    surface: '#ffffff',
    page: '#f9f9f9',
    textPrimary: '#191919',
    textSecondary: '#666666',
    grid: '#e7e7e7',
    axis: '#c2c2c2',
    series: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
    other: '#6b6b6b',
    sequential: ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'],
    divergingNeg: '#ec4647',
    divergingMid: '#efefef',
    divergingPos: '#257de0',
    excludedFill: 'rgba(236, 70, 71, 0.12)',
    fontFamily: FONT,
  },
  dark: {
    mode: 'dark',
    surface: '#191919',
    page: '#0b0b0b',
    textPrimary: '#efefef',
    textSecondary: '#9c9c9c',
    grid: '#303030',
    axis: '#474747',
    series: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'],
    other: '#b4b4b4',
    // The light ramp mirrored for the dark surface, matching its contrast with its own surface at both ends (near zero
    // 1.32:1 here vs 1.31:1 in light, busiest 10.1:1 vs 10.6:1) with even OKLCH lightness steps (0.31 → 0.82). The first
    // two steps are greyer blues between the surface and the ramp's 600 step: starting at the saturated 700 navy made
    // even zero look like a strong colour, so the whole grid read as "busy".
    sequential: ['#203046', '#1f4477', '#1757ac', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7'],
    divergingNeg: '#eb6263',
    divergingMid: '#383838',
    divergingPos: '#338ced',
    excludedFill: 'rgba(235, 98, 99, 0.18)',
    fontFamily: FONT,
  },
}

/** Colour for a season key (stable across sessions): slot = key mod 8. */
export function seasonColor(theme: ChartTheme, seasonKey: number): string {
  return theme.series[((seasonKey % 8) + 8) % 8]
}

function currentTheme(): ResolvedTheme {
  if (typeof document === 'undefined') return 'light'
  const attr = document.documentElement.dataset.theme
  if (attr === 'light' || attr === 'dark') return attr
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/**
 * Resolved on-screen theme. Follows `<html data-theme="light|dark">` (set by the store for an explicit choice;
 * absent for "system") and the OS colour-scheme preference.
 */
export function useResolvedTheme(): ResolvedTheme {
  const [theme, setTheme] = useState<ResolvedTheme>(currentTheme)
  useEffect(() => {
    const update = () => setTheme(currentTheme())
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    mq?.addEventListener('change', update)
    const mo = new MutationObserver(update)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      mq?.removeEventListener('change', update)
      mo.disconnect()
    }
  }, [])
  return theme
}

/** True when the user prefers reduced motion (charts then disable animation). */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

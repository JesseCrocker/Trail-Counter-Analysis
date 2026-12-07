import { useEffect, useLayoutEffect, useState } from 'react'
import { MAX_TABS } from './reportLogic'

/** True while the media query matches (false where matchMedia is unavailable). */
export function useMediaQuery(query: string): boolean {
  const get = () => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches
  const [matches, setMatches] = useState(get)
  useEffect(() => {
    const mq = window.matchMedia?.(query)
    if (!mq) return
    const update = () => setMatches(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [query])
  return matches
}

/** Scope tabs on wide screens with up to MAX_TABS scopes; a select menu otherwise (SPEC §7.1). */
export function useScopeTabs(count: number): boolean {
  const narrow = useMediaQuery('(max-width: 639px)')
  return !narrow && count <= MAX_TABS
}

/**
 * Content width of an element in CSS px, kept up to date with a ResizeObserver; null until measured (or where
 * ResizeObserver is unavailable). Width changes under 8px are ignored, so a layout that depends on it does not churn
 * while a scrollbar comes and goes. Pass `enabled = false` to skip measuring.
 */
export function useElementWidth<T extends HTMLElement>(enabled = true): [(el: T | null) => void, number | null] {
  const [el, setEl] = useState<T | null>(null)
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (!enabled || !el) return
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width)
      if (w > 0) setWidth((prev) => (prev !== null && Math.abs(prev - w) < 8 ? prev : w))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el, enabled])
  return [setEl, width]
}

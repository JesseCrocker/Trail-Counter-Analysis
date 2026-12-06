import { useEffect, useState } from 'react'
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

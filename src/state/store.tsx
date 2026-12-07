/**
 * App state store: implements src/state/api.ts (AppProvider + useApp).
 * The state and actions live in ./controller.ts; this file binds them to React (useSyncExternalStore) and adds the
 * beforeunload prompt while there are unsaved changes (SPEC §7.2).
 */
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createEngine } from '../engine/client'
import type { EngineApi } from '../engine/protocol'
import type { AppContextValue } from './api'
import { createAppController } from './controller'

/* ================================================================== */
/* React binding                                                       */
/* ================================================================== */

const AppContext = createContext<AppContextValue | null>(null)

export function AppProvider({ children, engine }: { children: ReactNode; engine?: EngineApi }) {
  const [controller] = useState(() => createAppController(engine ?? (() => createEngine())))
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState)

  useEffect(() => {
    // SPEC §1.2: no requests after the page loads, so start the engine worker now rather than on first use.
    controller.warmUp()
    return () => controller.dispose()
  }, [controller])

  // SPEC §7.2: prompt before leaving while there are unsaved changes. Only while files are loaded: with no files
  // there is nothing that could be saved (Save project is disabled and the top bar shows no "Unsaved changes"), e.g.
  // after renaming the project on the landing page or removing every file.
  const dirty = state.dirty && state.snapshot !== null
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const value = useMemo<AppContextValue>(() => ({ state, actions: controller.actions }), [state, controller])
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp() must be used inside <AppProvider>')
  return ctx
}

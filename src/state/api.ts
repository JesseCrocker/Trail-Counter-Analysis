/**
 * App state + actions contract shared by all UI components.
 * Implemented by src/state/store.tsx (AppProvider + useApp).
 */
import type { Snapshot } from '../engine/protocol'
import type { InputItem } from '../lib/ingest'
import type { ProjectConfig } from '../lib/types'

export type Theme = 'system' | 'light' | 'dark'

export type NoticeKind =
  | 'save-reminder' // "This app doesn't store your data…" (SPEC §7.2)
  | 'restored' // "Project restored (saved …)…"
  | 'new-counters' // "New counter names found: review sites"
  | 'files-added' // per-add summary
  | 'saved' // "Saved trail-counts-project-2026-12-06.zip"
  | 'generic'

export interface Notice {
  id: string
  kind: NoticeKind
  level: 'info' | 'success' | 'warning' | 'error'
  title: string
  body?: string
  /** Detail lines (e.g. one per added file). */
  details?: string[]
  dismissible: boolean
  /** Optional buttons (e.g. "Load the data files only"). Running an action does not dismiss automatically. */
  actions?: { label: string; run: () => void; primary?: boolean }[]
}

/** Pending choice when a project is dropped while a non-default config is open (SPEC §7.2). */
export interface RestoreRequest {
  source: string
  projectName: string
  savedAt?: string
  fileCount: number
}

export interface Progress {
  label: string
  done: number
  total: number
}

export interface AppState {
  /** Current (possibly unsaved) config — the source of truth for edits. */
  config: ProjectConfig
  /** Latest engine snapshot for `config` (null before any data is loaded). */
  snapshot: Snapshot | null
  /** Engine is recomputing after a change (keep showing the previous snapshot). */
  computing: boolean
  /** Files are being read/parsed. */
  loading: Progress | null
  /** Any file added/removed or config change since last save/restore (SPEC §7.2). */
  dirty: boolean
  lastSave: { at: string; fileName: string } | null
  /** Set after a project restore in this session. */
  restored: { source: string; savedAt?: string } | null
  notices: Notice[]
  restoreRequest: RestoreRequest | null
  /** Inputs rejected during the latest loads (shown inline in the file list). */
  rejected: { name: string; reason: string }[]
  /** Raw counter names not in config.knownCounterNames (only meaningful after a restore). */
  newCounterNames: string[]
  theme: Theme
  /** Fatal-ish error message (engine crash etc.). */
  error: string | null
}

export interface AppActions {
  /** Implements the loading rules (SPEC §7.2): projects first, then counter files. */
  addInputs(items: InputItem[]): Promise<void>
  /** Load the synthetic example data (src/lib/sample.ts). */
  loadSample(): Promise<void>
  removeFile(id: string): Promise<void>
  dismissRejected(name: string): void
  /** Remove all files and reset the config to defaults (asks for confirmation in the UI first). */
  startOver(): Promise<void>
  /** Apply an immutable config update (see src/lib/config.ts helpers); marks dirty and recomputes. */
  updateConfig(update: (c: ProjectConfig) => ProjectConfig): void
  /** Answer the pending restore dialog. */
  resolveRestore(choice: 'open' | 'add-data' | 'cancel'): void
  saveProject(): Promise<void>
  downloadWorkbook(opts: { includeHourly: boolean }): Promise<void>
  downloadHourlyCsv(): Promise<void>
  dismissNotice(id: string): void
  notify(n: Omit<Notice, 'id'>): void
  setTheme(t: Theme): void
}

export interface AppContextValue {
  state: AppState
  actions: AppActions
}

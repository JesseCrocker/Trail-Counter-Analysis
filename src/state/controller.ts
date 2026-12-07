/**
 * App store controller behind src/state/store.tsx (AppProvider + useApp implement src/state/api.ts).
 *
 * The state lives in this small external store so async flows always read the latest state; React subscribes with
 * useSyncExternalStore. Decision logic and copy live in ./logic.ts (pure, unit-tested). No React and no engine
 * construction here (the provider passes createEngine), so tests drive it with the in-process Engine.
 *
 * Loading rules (SPEC §7.2): planIngest → project first (adopt when nothing is loaded or the config is still all
 * defaults, otherwise ask) → counter candidates → engine.compute → snapshot. File operations run one at a time
 * through a queue; config edits recompute after a short debounce and keep the previous snapshot meanwhile.
 */
import type { AddFilesResult, EngineApi, EngineFileInput, FileSummary, Snapshot } from '../engine/protocol'
import { defaultConfig, isDefaultConfig } from '../lib/config'
import { planIngest, type IngestPlan, type InputItem } from '../lib/ingest'
import { exportFileName } from '../lib/naming'
import { generateSampleFiles } from '../lib/sample'
import { nowIsoLocal } from '../lib/time'
import type { FileStats, ProjectConfig } from '../lib/types'
import { downloadData, MIME } from '../ui/download'
import type { AppActions, AppState, Notice, NoticeKind, Theme } from './api'
import {
  classifyPlan,
  dataThrough,
  duplicateLines,
  filesAddedNotice,
  findNewCounterNames,
  mergeRejected,
  missingFileLines,
  nextDirty,
  parseTheme,
  plainErrorMessage,
  projectFileInputs,
  removeLines,
  removeNoticeKind,
  restoreDecision,
  restoredNoticeText,
  SAVE_REMINDER_TEXT,
  shouldShowSaveReminder,
  undismissedNames,
  unusableConfigReason,
  upsertNotice,
  withoutListedFiles,
} from './logic'

/* ================================================================== */
/* Environment helpers (guarded so the controller also runs in Node)   */
/* ================================================================== */

export const THEME_STORAGE_KEY = 'trail-counter-analysis.theme'

type ThemeStorage = Pick<Storage, 'getItem' | 'setItem'>

function defaultStorage(): ThemeStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

/** Stored theme preference ('system' when missing or storage is unavailable). */
export function readStoredTheme(storage: ThemeStorage | null = defaultStorage()): Theme {
  try {
    return parseTheme(storage?.getItem(THEME_STORAGE_KEY))
  } catch {
    return 'system'
  }
}

/** `<html data-theme>`: set for an explicit light/dark choice, removed for "system". */
export function applyThemeToDocument(theme: Theme): void {
  if (typeof document === 'undefined') return
  const el = document.documentElement
  if (theme === 'system') delete el.dataset.theme
  else el.dataset.theme = theme
}

/** Scroll a card into view and move focus to its heading control (used by notice actions). */
export function scrollToCard(id: string): void {
  if (typeof document === 'undefined') return
  const el = document.getElementById(id)
  if (!el) return
  const reduced = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
  // The card's disclosure button first (a selector list would match its parent <h2> first), then a heading.
  const target = el.querySelector<HTMLElement>('.card-toggle') ?? el.querySelector<HTMLElement>('h2, h3') ?? el
  if (!target.hasAttribute('tabindex') && !(target instanceof HTMLButtonElement)) target.setAttribute('tabindex', '-1')
  target.focus({ preventScroll: true })
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

const toInputs = (c: { name: string; bytes: Uint8Array }[]): EngineFileInput[] => c.map(({ name, bytes }) => ({ name, bytes }))

/** Kinds cleared when another project replaces the current one. */
const PROJECT_NOTICE_KINDS: NoticeKind[] = ['files-added', 'save-reminder', 'new-counters', 'saved', 'restored']

/**
 * Kinds cleared when a project is adopted into a session that already had files: the earlier add summary was measured
 * in the old file order and the save reminder may no longer apply (the restore re-issues it when files are unsaved).
 */
const ADOPT_STALE_KINDS: NoticeKind[] = ['files-added', 'save-reminder', 'saved']

/** Kinds that describe loaded files and mean nothing once the last file is removed. */
const NO_FILES_STALE_KINDS: NoticeKind[] = ['files-added', 'save-reminder']

const PROJECT_WARNINGS_TITLE = 'Some parts of the saved project need attention'

/* ================================================================== */
/* Controller                                                          */
/* ================================================================== */

export interface ControllerDeps {
  download?: (data: Uint8Array | string, fileName: string, mime: string) => void
  /** Local wall clock "YYYY-MM-DDTHH:mm:ss". */
  now?: () => string
  /** Debounce for config edits (ms). */
  debounceMs?: number
  /** Theme persistence (null = none). Defaults to localStorage when available. */
  storage?: ThemeStorage | null
  applyTheme?: (t: Theme) => void
  plan?: (items: InputItem[]) => Promise<IngestPlan>
  scrollTo?: (id: string) => void
}

export interface AppController {
  getState(): AppState
  subscribe(listener: () => void): () => void
  actions: AppActions
  /** Create the engine now (so its worker script loads with the page, not after it). */
  warmUp(): void
  /** Resolves when every queued file operation and pending recompute has finished (tests). */
  idle(): Promise<void>
  dispose(): void
}

export function initialState(theme: Theme): AppState {
  return {
    config: defaultConfig(),
    snapshot: null,
    computing: false,
    loading: null,
    dirty: false,
    lastSave: null,
    restored: null,
    notices: [],
    restoreRequest: null,
    rejected: [],
    newCounterNames: [],
    theme,
    error: null,
  }
}

type ProjectPlan = NonNullable<IngestPlan['project']>

interface PendingRestore {
  project: ProjectPlan
  /** Loose counter files from the same selection (loaded after the project). */
  candidates: { name: string; bytes: Uint8Array }[]
}

/**
 * Create the store. `engine` may be a factory so no engine (worker) is created until it is first needed (React
 * StrictMode runs state initialisers twice).
 */
export function createAppController(engine: EngineApi | (() => EngineApi), deps: ControllerDeps = {}): AppController {
  const download = deps.download ?? downloadData
  const now = deps.now ?? nowIsoLocal
  const debounceMs = deps.debounceMs ?? 150
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage
  const applyTheme = deps.applyTheme ?? applyThemeToDocument
  const plan = deps.plan ?? ((items: InputItem[]) => planIngest(items))
  const scrollTo = deps.scrollTo ?? scrollToCard

  let engineInstance: EngineApi | null = null
  const E = (): EngineApi => (engineInstance ??= typeof engine === 'function' ? engine() : engine)

  let state = initialState(readStoredTheme(storage))
  applyTheme(state.theme)
  const listeners = new Set<() => void>()
  const set = (patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => {
    const p = typeof patch === 'function' ? patch(state) : patch
    state = { ...state, ...p }
    for (const l of listeners) l()
  }

  /* ---- File operations run one at a time ---- */
  let queue: Promise<void> = Promise.resolve()
  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const run = queue.then(task)
    queue = run.catch(() => undefined)
    return run
  }

  /** Project waiting for the restore dialog's answer. */
  let pendingRestore: PendingRestore | null = null

  /* ---- Notices ---- */
  let noticeSeq = 0
  const dismissedNew = new Set<string>()
  const pushNotice = (n: Omit<Notice, 'id'>): string => {
    const id = `notice-${++noticeSeq}`
    set((s) => ({ notices: upsertNotice(s.notices, { ...n, id }) }))
    return id
  }
  const dropKind = (kind: NoticeKind) => {
    if (state.notices.some((n) => n.kind === kind)) set((s) => ({ notices: removeNoticeKind(s.notices, kind) }))
  }
  const dropKinds = (kinds: NoticeKind[]) => {
    if (state.notices.some((n) => kinds.includes(n.kind))) set((s) => ({ notices: s.notices.filter((n) => !kinds.includes(n.kind)) }))
  }
  const dismissNotice = (id: string) => {
    const n = state.notices.find((x) => x.id === id)
    if (!n) return
    if (n.kind === 'new-counters') for (const name of state.newCounterNames) dismissedNew.add(name)
    set((s) => ({ notices: s.notices.filter((x) => x.id !== id) }))
  }
  const fail = (title: string, e: unknown) => {
    const msg = messageOf(e)
    set({ error: msg })
    pushNotice({ kind: 'generic', level: 'error', title, body: plainErrorMessage(msg), dismissible: true })
  }

  /** "The saved project settings couldn't be used", with "Load the data files only" when there are any (SPEC §4). */
  const offerDataFilesOnly = (body: string | undefined, files: EngineFileInput[]) => {
    const id: string = pushNotice({
      kind: 'generic',
      level: 'error',
      title: "The saved project settings couldn't be used",
      body,
      dismissible: true,
      actions: files.length
        ? [
            {
              label: 'Load the data files only',
              primary: true,
              run: () => {
                dismissNotice(id)
                void enqueue(async () => {
                  try {
                    await loadFiles(files)
                  } catch (e) {
                    fail("Couldn't add the files", e)
                  } finally {
                    set({ loading: null })
                  }
                })
              },
            },
          ]
        : undefined,
    })
  }

  /* ---- The restored project's warnings ---- */
  /** The warning notice of the latest project, and the line of each file it couldn't find (by sha256). */
  let projectWarnings: { id: string; details: string[]; missing: Map<string, string> } | null = null

  const showProjectWarnings = (project: ProjectPlan) => {
    if (projectWarnings) dismissNotice(projectWarnings.id)
    projectWarnings = null
    if (!project.warnings.length) return
    const id = pushNotice({ kind: 'generic', level: 'warning', title: PROJECT_WARNINGS_TITLE, details: project.warnings, dismissible: true })
    projectWarnings = { id, details: project.warnings, missing: missingFileLines(project.files, project.warnings) }
  }

  /** Drop "… is listed in the project but wasn't found …" once that file has been added again. */
  const pruneProjectWarnings = (snap: Snapshot | null) => {
    const pw = projectWarnings
    if (!pw || !snap || pw.missing.size === 0) return
    if (!state.notices.some((n) => n.id === pw.id)) {
      projectWarnings = null
      return
    }
    const found: string[] = []
    for (const f of snap.files) {
      const line = pw.missing.get(f.id.toLowerCase())
      if (line === undefined) continue
      found.push(line)
      pw.missing.delete(f.id.toLowerCase())
    }
    if (found.length === 0) return
    pw.details = removeLines(pw.details, found)
    if (pw.details.length === 0) {
      dismissNotice(pw.id)
      projectWarnings = null
      return
    }
    const details = pw.details
    set((s) => ({ notices: s.notices.map((n) => (n.id === pw.id ? { ...n, details } : n)) }))
  }
  const showSaveReminder = () =>
    pushNotice({
      kind: 'save-reminder',
      level: 'info',
      title: SAVE_REMINDER_TEXT,
      dismissible: true,
      actions: [{ label: 'Save project', primary: true, run: () => void actions.saveProject() }],
    })

  const syncNewCountersNotice = (names: string[]) => {
    const show = undismissedNames(names, dismissedNew)
    if (show.length === 0) {
      dropKind('new-counters')
      return
    }
    const existing = state.notices.find((n) => n.kind === 'new-counters')
    if (existing && existing.details?.join('\n') === show.join('\n')) return
    pushNotice({
      kind: 'new-counters',
      level: 'info',
      title: 'New counter names found: review sites',
      body:
        show.length === 1
          ? 'This name in your counter files was not in the project when it was last saved. Check which site it belongs to: it may be a new counter or a misspelling.'
          : 'These names in your counter files were not in the project when it was last saved. Check which site each belongs to: they may be new counters or misspellings.',
      details: show,
      dismissible: true,
      actions: [{ label: 'Review sites', primary: true, run: () => scrollTo('step-sites') }],
    })
  }

  /* ---- Compute ---- */
  let latestRev = -1
  let inFlight = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastSent: ProjectConfig | null = null
  let epoch = 0
  let computeChain: Promise<unknown> = Promise.resolve()

  const settleComputing = () => {
    if (inFlight === 0 && timer === null && state.computing) set({ computing: false })
  }

  const applySnapshot = (snap: Snapshot) => {
    const hasFiles = snap.files.length > 0
    const names = hasFiles ? findNewCounterNames(snap.rawNames.map((r) => r.rawName), state.config.knownCounterNames) : []
    set({ snapshot: hasFiles ? snap : null, newCounterNames: names, error: null })
    syncNewCountersNotice(names)
  }

  /** Compute a snapshot for the current config. Returns it even when a newer one already arrived (not applied then). */
  const compute = async (): Promise<Snapshot | null> => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const config = state.config
    const myEpoch = epoch
    lastSent = config
    inFlight++
    if (!state.computing) set({ computing: true })
    const run = (async () => {
      try {
        const snap = await E().compute(config)
        if (myEpoch !== epoch) return null
        if (snap.rev > latestRev) {
          latestRev = snap.rev
          applySnapshot(snap)
        }
        return snap
      } catch (e) {
        if (myEpoch === epoch) fail('Something went wrong while calculating', e)
        return null
      } finally {
        inFlight--
        settleComputing()
      }
    })()
    computeChain = computeChain.then(() => run)
    return run
  }

  const scheduleCompute = () => {
    if (timer !== null) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void compute()
    }, debounceMs)
    if (!state.computing) set({ computing: true })
  }

  /** Make sure the engine has computed the current config (the engine builds exports from its last config). */
  const flush = async () => {
    if (timer !== null || lastSent !== state.config) await compute()
  }

  /* ---- Loading ---- */
  const addToEngine = async (inputs: EngineFileInput[], label: string): Promise<AddFilesResult> => {
    if (inputs.length === 0) return { added: [], duplicates: [], rejected: [] }
    set({ loading: { label, done: 0, total: inputs.length } })
    const res = await E().addFiles(inputs)
    set({ loading: { label, done: inputs.length, total: inputs.length } })
    return res
  }

  const reportAddResult = (res: AddFilesResult) => {
    if (res.rejected.length) set((s) => ({ rejected: mergeRejected(s.rejected, res.rejected) }))
    if (res.duplicates.length) {
      pushNotice({
        kind: 'generic',
        level: 'info',
        title: res.duplicates.length === 1 ? 'A file was already loaded' : `${res.duplicates.length} files were already loaded`,
        details: duplicateLines(res.duplicates),
        dismissible: true,
      })
    }
  }

  /**
   * Per-file stats of just-added files measured against every file loaded before them (SPEC §7.2: "M already
   * loaded"). The snapshot's stats follow canonical order, which puts files listed in config.files first, so a listed
   * file added again (missing from the restored project, or removed and added back) would count every hour as new.
   * Only then is a stats-only pass run with those files left out of the list (so they sort after the rest); its
   * snapshot is not applied. Call it before the real compute() so the engine ends on the current config (exports use
   * the engine's last config). Null = the snapshot's own stats already are relative to the earlier files.
   */
  const statsAgainstEarlier = async (added: FileSummary[], hadEarlierFiles: boolean): Promise<Map<string, FileStats> | null> => {
    if (!hadEarlierFiles || added.length === 0) return null
    const ids = new Set(added.map((f) => f.id))
    const files = withoutListedFiles(state.config.files, ids)
    if (files === null) return null
    try {
      const snap = await E().compute({ ...state.config, files })
      const out = new Map<string, FileStats>()
      for (const f of snap.files) if (ids.has(f.id) && f.stats) out.set(f.id, f.stats)
      return out
    } catch {
      return null // fall back to the canonical-order stats
    }
  }

  const summarizeAdded = (
    res: AddFilesResult,
    snap: Snapshot | null,
    prevSites: Snapshot['sites'] | null,
    stats: Map<string, FileStats> | null,
  ) => {
    if (!snap || res.added.length === 0) return
    const ids = new Set(res.added.map((f) => f.id))
    const files = snap.files.filter((f) => ids.has(f.id)).map((f) => ({ ...f, stats: stats?.get(f.id) ?? f.stats }))
    if (files.length === 0) return
    const { title, details } = filesAddedNotice(files, prevSites, snap.sites)
    pushNotice({ kind: 'files-added', level: 'success', title, details, dismissible: true })
  }

  const readingLabel = (n: number) => (n === 1 ? 'Reading 1 file…' : `Reading ${n} files…`)
  const calculating = () => set({ loading: { label: 'Calculating…', done: 0, total: 1 } })

  /** Add counter files (no project): feedback, dirty, recompute, per-file summary, save reminder. */
  const loadFiles = async (inputs: EngineFileInput[]) => {
    if (inputs.length === 0) return
    const hadFiles = state.snapshot !== null
    const prevSites = state.snapshot?.sites ?? null
    const res = await addToEngine(inputs, readingLabel(inputs.length))
    reportAddResult(res)
    if (res.added.length === 0) return
    set((s) => ({ dirty: nextDirty(s.dirty, { type: 'files-added' }) }))
    calculating()
    const stats = await statsAgainstEarlier(res.added, hadFiles)
    const snap = await compute()
    // The restored banner's "Next: add the new files from your counters" is done now; the files-added summary
    // (with how each site's dates grew) takes its place instead of stacking under it.
    dropKind('restored')
    summarizeAdded(res, snap, prevSites, stats)
    pruneProjectWarnings(snap)
    if (shouldShowSaveReminder({ hadFilesBefore: hadFiles, restored: state.restored !== null, hasSaved: state.lastSave !== null })) {
      showSaveReminder()
    }
  }

  /**
   * Adopt a project's config and load its files ('adopt' keeps already-loaded files; 'open' replaces them). Counter
   * files from the same selection are added after the project has been calculated, so the result reads like the
   * two-step flow (restore, then add): the add summary with how each site's dates grew replaces the restored banner.
   */
  const restoreProject = async (p: PendingRestore, mode: 'adopt' | 'open') => {
    const { project, candidates } = p
    const hadFiles = state.snapshot !== null
    const listed = new Set((project.config.files ?? []).map((e) => e?.sha256))
    // Only files the project doesn't list are unsaved additions; files it already holds change nothing.
    const mergedExisting = mode === 'adopt' && (state.snapshot?.files ?? []).some((f) => !listed.has(f.id))
    if (mode === 'open') {
      if (hadFiles) await E().clear()
      dismissedNew.clear()
      set((s) => ({
        snapshot: null,
        lastSave: null,
        notices: s.notices.filter((n) => !PROJECT_NOTICE_KINDS.includes(n.kind)),
      }))
    } else if (hadFiles) {
      dropKinds(ADOPT_STALE_KINDS)
    }
    // Adopt the config first: canonical file order and "In saved project" follow config.files. From here the session
    // matches the project except for merged files; an edit made while the files load is a real unsaved change.
    const adopted = project.config
    set({ config: adopted, dirty: mergedExisting, restored: { source: project.source, savedAt: adopted.savedAt } })
    const res = await addToEngine(projectFileInputs(project.files), 'Opening the saved project…')
    if (res.rejected.length) set((s) => ({ rejected: mergeRejected(s.rejected, res.rejected) }))
    calculating()
    let snap = await compute()
    const projectSnap = snap
    let extra: AddFilesResult | null = null
    let extraStats: Map<string, FileStats> | null = null
    if (candidates.length) {
      extra = await addToEngine(toInputs(candidates), readingLabel(candidates.length))
      reportAddResult(extra)
      if (extra.added.length) {
        calculating()
        extraStats = await statsAgainstEarlier(extra.added, projectSnap !== null)
        snap = await compute()
      }
    }
    const extraAdded = (extra?.added.length ?? 0) > 0
    const unsavedFiles = mergedExisting || extraAdded
    set((s) => ({ dirty: nextDirty(s.dirty, { type: 'restored', unsavedFiles, configChangedSince: s.config !== adopted }) }))

    if (extra && extraAdded) {
      dropKind('restored') // as in loadFiles (an earlier project's banner may still be up)
      summarizeAdded(extra, snap, projectSnap?.sites ?? null, extraStats)
    } else {
      const text = restoredNoticeText({
        savedAt: adopted.savedAt,
        fileCount: snap ? snap.files.filter((f) => f.inProject).length : res.added.length,
        siteCount: snap?.sites.length ?? 0,
        dataThrough: snap ? dataThrough(snap.sites) : null,
      })
      pushNotice({ kind: 'restored', level: 'success', title: text.title, body: text.body, dismissible: true })
    }
    showProjectWarnings(project)
    pruneProjectWarnings(snap)
    if (mergedExisting) {
      pushNotice({
        kind: 'generic',
        level: 'info',
        title: 'Files you had already loaded were kept',
        body: 'They are now part of the restored project. Save the project to keep them with it.',
        dismissible: true,
      })
    }
    if (unsavedFiles) showSaveReminder()
  }

  /* ---- Actions ---- */
  const actions: AppActions = {
    addInputs: (items) =>
      enqueue(async () => {
        if (items.length === 0) return
        set({ loading: { label: 'Checking files…', done: 0, total: items.length } })
        try {
          const p = await plan(items)
          if (p.rejected.length) set((s) => ({ rejected: mergeRejected(s.rejected, p.rejected) }))
          switch (classifyPlan(p)) {
            case 'multiple-projects':
              pushNotice({
                kind: 'generic',
                level: 'error',
                title: 'Nothing was added',
                body: p.projectError ?? 'More than one saved project was found. Please open one project at a time.',
                dismissible: true,
              })
              break
            case 'invalid-project':
              offerDataFilesOnly(p.projectError ?? undefined, toInputs(p.counterCandidates))
              break
            case 'project': {
              const project = p.project as ProjectPlan
              const unusable = unusableConfigReason(project.config)
              if (unusable) {
                offerDataFilesOnly(unusable, [...projectFileInputs(project.files), ...toInputs(p.counterCandidates)])
                break
              }
              const pending: PendingRestore = { project, candidates: p.counterCandidates }
              const decision = restoreDecision({ hasFiles: state.snapshot !== null, configIsDefault: isDefaultConfig(state.config) })
              if (decision === 'ask') {
                pendingRestore = pending
                set({
                  restoreRequest: {
                    source: pending.project.source,
                    projectName: pending.project.config.projectName,
                    savedAt: pending.project.config.savedAt,
                    fileCount: pending.project.config.files.length,
                  },
                })
              } else {
                await restoreProject(pending, 'adopt')
              }
              break
            }
            case 'files':
              await loadFiles(toInputs(p.counterCandidates))
              break
            case 'nothing':
              if (p.rejected.length === 0) {
                pushNotice({
                  kind: 'generic',
                  level: 'info',
                  title: 'No files to add',
                  body: 'The selection was empty, or only held system files, which are skipped.',
                  dismissible: true,
                })
              }
              break
          }
        } catch (e) {
          fail("Couldn't add the files", e)
        } finally {
          set({ loading: null })
        }
      }),

    loadSample: () =>
      enqueue(async () => {
        set({ loading: { label: 'Creating the example data…', done: 0, total: 1 } })
        try {
          // Let the progress label paint before the synchronous generator runs.
          await new Promise((r) => setTimeout(r, 0))
          const enc = new TextEncoder()
          await loadFiles(generateSampleFiles().map((f) => ({ name: f.name, bytes: enc.encode(f.text) })))
        } catch (e) {
          fail("Couldn't load the example data", e)
        } finally {
          set({ loading: null })
        }
      }),

    removeFile: (id) =>
      enqueue(async () => {
        try {
          await E().removeFile(id)
          set((s) => ({ dirty: nextDirty(s.dirty, { type: 'file-removed' }) }))
          const snap = await compute()
          // Back on the landing page: the add summary and the save reminder (whose button needs files) no longer apply.
          if (snap && snap.files.length === 0) dropKinds(NO_FILES_STALE_KINDS)
        } catch (e) {
          fail("Couldn't remove the file", e)
        }
      }),

    dismissRejected: (name) => set((s) => ({ rejected: s.rejected.filter((r) => r.name !== name) })),

    startOver: () =>
      enqueue(async () => {
        epoch++
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        pendingRestore = null
        projectWarnings = null
        dismissedNew.clear()
        try {
          await E().clear()
        } catch (e) {
          fail("Couldn't start over", e)
          return
        }
        lastSent = null
        set({
          config: defaultConfig(),
          snapshot: null,
          computing: false,
          loading: null,
          dirty: nextDirty(state.dirty, { type: 'start-over' }),
          lastSave: null,
          restored: null,
          notices: [],
          restoreRequest: null,
          rejected: [],
          newCounterNames: [],
          error: null,
        })
      }),

    updateConfig: (update) => {
      let next: ProjectConfig
      try {
        next = update(state.config)
      } catch (e) {
        pushNotice({ kind: 'generic', level: 'error', title: "That change couldn't be made", body: messageOf(e), dismissible: true })
        return
      }
      if (next === state.config) return
      set((s) => ({ config: next, dirty: nextDirty(s.dirty, { type: 'config-changed' }) }))
      if (state.snapshot !== null) scheduleCompute()
    },

    resolveRestore: (choice) => {
      const pending = pendingRestore
      pendingRestore = null
      set({ restoreRequest: null })
      if (!pending || choice === 'cancel') return
      void enqueue(async () => {
        try {
          if (choice === 'open') {
            await restoreProject(pending, 'open')
          } else {
            showProjectWarnings(pending.project)
            await loadFiles([...projectFileInputs(pending.project.files), ...toInputs(pending.candidates)])
          }
        } catch (e) {
          fail("Couldn't open the saved project", e)
        } finally {
          set({ loading: null })
        }
      })
    },

    saveProject: () =>
      enqueue(async () => {
        if (state.snapshot === null) return
        try {
          await flush()
          const before = state.config
          const savedAt = now()
          const { zip, config } = await E().buildProjectZip({ savedAt })
          const fileName = exportFileName(config, 'project', savedAt)
          download(zip, fileName, MIME.zip)
          const changed = state.config !== before
          const nextConfig: ProjectConfig = changed
            ? {
                ...state.config,
                files: config.files,
                knownCounterNames: config.knownCounterNames,
                savedAt: config.savedAt,
                appVersion: config.appVersion,
              }
            : config
          dismissedNew.clear()
          set((s) => ({
            config: nextConfig,
            dirty: nextDirty(s.dirty, { type: 'saved', changedDuringSave: changed }),
            lastSave: { at: savedAt, fileName },
            notices: removeNoticeKind(s.notices, 'save-reminder'),
          }))
          pushNotice({
            kind: 'saved',
            level: 'success',
            title: `Saved ${fileName}`,
            body: 'Keep this file somewhere safe. Next time, drop it here first, then add any new files from your counters.',
            dismissible: true,
          })
          // Refresh "In saved project" badges and new counter names.
          await compute()
        } catch (e) {
          fail("Couldn't save the project", e)
        }
      }),

    downloadWorkbook: ({ includeHourly }) =>
      enqueue(async () => {
        if (state.snapshot === null) return
        try {
          await flush()
          const generatedAt = now()
          const bytes = await E().buildWorkbook({ includeHourly, generatedAt })
          download(bytes, exportFileName(state.config, 'report', generatedAt), MIME.xlsx)
        } catch (e) {
          fail("Couldn't create the spreadsheet", e)
        }
      }),

    downloadHourlyCsv: () =>
      enqueue(async () => {
        if (state.snapshot === null) return
        try {
          await flush()
          const generatedAt = now()
          const csv = await E().buildHourlyCsv()
          download(csv, exportFileName(state.config, 'hourly', generatedAt), MIME.csv)
        } catch (e) {
          fail("Couldn't create the hourly data file", e)
        }
      }),

    dismissNotice,

    notify: (n) => {
      pushNotice(n)
    },

    setTheme: (t) => {
      try {
        storage?.setItem(THEME_STORAGE_KEY, t)
      } catch {
        // Storage unavailable (private mode, blocked): the choice still applies for this visit.
      }
      applyTheme(t)
      set({ theme: t })
    },
  }

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    actions,
    warmUp: () => {
      E()
    },
    idle: async () => {
      for (;;) {
        const q = queue
        await q
        await computeChain
        if (timer !== null) await new Promise((r) => setTimeout(r, debounceMs + 1))
        else if (q === queue && inFlight === 0) return
      }
    },
    dispose: () => {
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
  }
}

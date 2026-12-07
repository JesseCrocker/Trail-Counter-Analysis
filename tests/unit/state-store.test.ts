/**
 * App store controller (src/state/controller.ts, bound to React by src/state/store.tsx) driven by the real in-process Engine and synthetic example data
 * (src/lib/sample.ts): loading rules, restore flows, dirty tracking, notices, save, theme (SPEC §7.2).
 */
import { describe, expect, it, vi } from 'vitest'
import { Engine } from '../../src/engine/Engine'
import { combineSites, defaultConfig, renameSite, SEASON_PRESETS, setSeason, setSiteSettings } from '../../src/lib/config'
import type { InputItem } from '../../src/lib/ingest'
import { generateSampleFiles } from '../../src/lib/sample'
import type { AppState, Theme } from '../../src/state/api'
import { createAppController, THEME_STORAGE_KEY, type ControllerDeps } from '../../src/state/controller'

const enc = new TextEncoder()
const sample = generateSampleFiles()
const sampleItem = (i: number): InputItem => ({ path: sample[i].name, bytes: enc.encode(sample[i].text) })

interface Download {
  data: Uint8Array | string
  fileName: string
  mime: string
}

function setup(deps: ControllerDeps = {}) {
  const downloads: Download[] = []
  const store = new Map<string, string>()
  const themes: Theme[] = []
  const c = createAppController(new Engine(), {
    download: (data, fileName, mime) => downloads.push({ data, fileName, mime }),
    now: () => '2026-12-06T10:15:00',
    debounceMs: 5,
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
    applyTheme: (t) => themes.push(t),
    scrollTo: () => undefined,
    ...deps,
  })
  const s = (): AppState => c.getState()
  const kinds = () => s().notices.map((n) => n.kind)
  return { c, s, kinds, downloads, store, themes }
}

/** Load both sample files, save, and return the project zip bytes. */
async function savedSampleProject(edit?: Parameters<ReturnType<typeof setup>['c']['actions']['updateConfig']>[0]) {
  const t = setup()
  await t.c.actions.loadSample()
  if (edit) {
    t.c.actions.updateConfig(edit)
    await t.c.idle()
  }
  await t.c.actions.saveProject()
  const zip = t.downloads[0].data as Uint8Array
  return { zip, fileName: t.downloads[0].fileName, t }
}

describe('first load', () => {
  it('loads the synthetic example data, computes and shows the summary + save reminder', async () => {
    const { c, s, kinds } = setup()
    expect(s().snapshot).toBeNull()
    await c.actions.loadSample()
    await c.idle()
    const st = s()
    expect(st.snapshot?.files.map((f) => f.name)).toEqual(sample.map((f) => f.name))
    expect(st.loading).toBeNull()
    expect(st.computing).toBe(false)
    expect(st.dirty).toBe(true)
    expect(st.newCounterNames).toEqual([]) // nothing known yet in a new project
    expect(kinds()).toEqual(['files-added', 'save-reminder'])
    const added = st.notices[0]
    expect(added.title).toBe('Added 2 files')
    // The second file overlaps the first by two months (re-download) → identical hours reported.
    expect(added.details?.[0]).toMatch(/^demo-download-2024-06\.TXT: [\d,]+ new hours, 0 already loaded \(identical\)/)
    expect(added.details?.[1]).toMatch(/^demo-download-2025-06\.TXT: [\d,]+ new hours, [1-9][\d,]* already loaded \(identical\)/)
    expect(st.snapshot?.files.every((f) => !f.inProject)).toBe(true)
  })

  it('adding the same file again reports a duplicate and changes nothing', async () => {
    const { c, s, kinds } = setup()
    await c.actions.addInputs([sampleItem(0)])
    const rev = s().snapshot?.rev
    await c.actions.addInputs([sampleItem(0)])
    expect(s().snapshot?.rev).toBe(rev)
    expect(kinds()).toContain('generic')
    expect(s().notices.find((n) => n.kind === 'generic')?.details).toEqual(['demo-download-2024-06.TXT is already loaded, so it was skipped.'])
  })

  it('a second add reports how site date ranges grew; no second save reminder after dismissing it', async () => {
    const { c, s, kinds } = setup()
    await c.actions.addInputs([sampleItem(0)])
    c.actions.dismissNotice(s().notices.find((n) => n.kind === 'save-reminder')!.id)
    await c.actions.addInputs([sampleItem(1)])
    expect(kinds()).toEqual(['files-added'])
    const details = s().notices[0].details ?? []
    expect(details.some((l) => /^Nordic Loop: data now runs to Jun 2, 2025/.test(l))).toBe(true)
    expect(details.some((l) => l.startsWith('New site Ridge Trial'))).toBe(true)
  })

  it('rejects non-counter inputs inline and keeps them until dismissed', async () => {
    const { c, s } = setup()
    await c.actions.addInputs([
      { path: 'notes.txt', bytes: enc.encode('hello, this is not a counter file\n') },
      { path: 'photo.jpg', bytes: new Uint8Array([0xff, 0xd8, 0, 0, 1, 2]) },
    ])
    expect(s().snapshot).toBeNull()
    expect(s().rejected.map((r) => r.name).sort()).toEqual(['notes.txt', 'photo.jpg'])
    c.actions.dismissRejected('photo.jpg')
    expect(s().rejected.map((r) => r.name)).toEqual(['notes.txt'])
  })
})

describe('config updates', () => {
  it('marks dirty, debounces the recompute and keeps the previous snapshot meanwhile', async () => {
    const { c, s } = setup()
    await c.actions.loadSample()
    await c.actions.saveProject()
    expect(s().dirty).toBe(false)
    const before = s().snapshot
    c.actions.updateConfig((cfg) => setSeason(cfg, { ...cfg.season, ...SEASON_PRESETS.winter, preset: 'winter' }))
    c.actions.updateConfig((cfg) => setSiteSettings(cfg, 'Valley Path', { halve: true }))
    expect(s().dirty).toBe(true)
    expect(s().computing).toBe(true)
    expect(s().snapshot).toBe(before)
    await c.idle()
    expect(s().computing).toBe(false)
    expect(s().snapshot?.config).toBe(s().config)
    expect(s().snapshot?.analysis.periodNoun).toBe('Season')
  })

  it('shows an error notice and leaves the config alone when an update throws', async () => {
    const { c, s } = setup()
    await c.actions.loadSample()
    const cfg = s().config
    const sites = s().snapshot!.sites.map((x) => x.site)
    c.actions.updateConfig((x) => renameSite(x, 'Ridge Trail', 'Nordic Loop', sites, ['Ridge Trail']))
    expect(s().config).toBe(cfg)
    const err = s().notices.find((n) => n.level === 'error')
    expect(err?.body).toMatch(/already exists/)
  })
})

describe('save and restore (SPEC §7.2, §8.4)', () => {
  it('saves a project zip, adopts the returned config and clears dirty + reminder', async () => {
    const { t, fileName } = await savedSampleProject()
    const st = t.s()
    expect(fileName).toBe('trail-counts-project-2026-12-06.zip')
    expect(t.downloads[0].mime).toBe('application/zip')
    expect(st.dirty).toBe(false)
    expect(st.lastSave).toEqual({ at: '2026-12-06T10:15:00', fileName })
    expect(st.config.savedAt).toBe('2026-12-06T10:15:00')
    expect(st.config.files).toHaveLength(2)
    expect(st.config.knownCounterNames).toContain('Ridge Trial')
    expect(t.kinds()).not.toContain('save-reminder')
    expect(t.kinds()).toContain('saved')
    expect(st.snapshot?.files.every((f) => f.inProject)).toBe(true)
  })

  it('restores into an empty session: adopts the config, clean, restored banner', async () => {
    const { zip, fileName } = await savedSampleProject((cfg) => ({ ...cfg, projectName: 'Winter counts' }))
    const { c, s, kinds } = setup()
    await c.actions.addInputs([{ path: fileName, bytes: zip }])
    const st = s()
    expect(st.config.projectName).toBe('Winter counts')
    expect(st.restored).toEqual({ source: fileName, savedAt: '2026-12-06T10:15:00' })
    expect(st.dirty).toBe(false)
    expect(st.snapshot?.files.every((f) => f.inProject)).toBe(true)
    expect(kinds()).toEqual(['restored'])
    expect(st.notices[0].title).toBe('Project restored (saved Dec 6, 2026)')
    expect(st.notices[0].body).toBe('2 files, 4 sites, data through Jun 2, 2025. Next: add the new files from your counters.')
  })

  it('adding new files to a restored project replaces the restored banner with the files-added summary', async () => {
    const one = setup()
    await one.c.actions.addInputs([sampleItem(0)])
    await one.c.actions.saveProject()
    const zip = one.downloads[0].data as Uint8Array

    const { c, s, kinds } = setup()
    await c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    expect(kinds()).toEqual(['restored'])
    await c.actions.addInputs([sampleItem(1)])
    expect(kinds()).not.toContain('restored')
    expect(kinds()).toEqual(expect.arrayContaining(['files-added', 'save-reminder', 'new-counters']))
    expect(s().restored?.source).toBe('p.zip')
    expect(s().dirty).toBe(true)
    // A duplicate adds nothing, so a fresh restored banner would stay.
    const fresh = setup()
    await fresh.c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    await fresh.c.actions.addInputs([sampleItem(0)])
    expect(fresh.kinds()).toEqual(expect.arrayContaining(['restored', 'generic']))
  })

  it('merges already-loaded files when the current config is still all defaults', async () => {
    const one = setup()
    await one.c.actions.addInputs([sampleItem(0)])
    await one.c.actions.saveProject()
    const zip = one.downloads[0].data as Uint8Array

    const { c, s, kinds } = setup()
    await c.actions.addInputs([sampleItem(1)])
    expect(s().restoreRequest).toBeNull()
    await c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    const st = s()
    expect(st.restoreRequest).toBeNull()
    expect(st.restored?.source).toBe('p.zip')
    expect(st.snapshot?.files.map((f) => [f.name, f.inProject])).toEqual([
      ['demo-download-2024-06.TXT', true],
      ['demo-download-2025-06.TXT', false],
    ])
    expect(st.dirty).toBe(true)
    expect(kinds()).toEqual(expect.arrayContaining(['restored', 'save-reminder']))
    expect(st.notices.some((n) => n.title === 'Files you had already loaded were kept')).toBe(true)
    // File 2 brings "Ridge Trial", which the saved project didn't know.
    expect(st.newCounterNames).toEqual(['Ridge Trial'])
    expect(kinds()).toContain('new-counters')
  })

  it('a project plus new counter files in one selection: project first, then the files (dirty, reminder, new names)', async () => {
    const one = setup()
    await one.c.actions.addInputs([sampleItem(0)])
    await one.c.actions.saveProject()
    const zip = one.downloads[0].data as Uint8Array

    const { c, s, kinds } = setup()
    // Counter file listed first: the project is still processed first.
    await c.actions.addInputs([sampleItem(1), { path: 'p.zip', bytes: zip }])
    const st = s()
    expect(st.snapshot?.files.map((f) => f.inProject)).toEqual([true, false])
    expect(st.dirty).toBe(true)
    // As in the two-step flow, the add summary (with how each site's dates grew) replaces the restored banner.
    expect(kinds()).toEqual(expect.arrayContaining(['files-added', 'save-reminder', 'new-counters']))
    expect(kinds()).not.toContain('restored')
    expect(st.restored?.source).toBe('p.zip')
    expect(st.newCounterNames).toEqual(['Ridge Trial'])

    // Dismissed new-counter names stay dismissed across recomputes …
    c.actions.dismissNotice(st.notices.find((n) => n.kind === 'new-counters')!.id)
    c.actions.updateConfig((cfg) => setSiteSettings(cfg, 'Valley Path', { halve: true }))
    await c.idle()
    expect(kinds()).not.toContain('new-counters')
    // … and saving makes them known.
    await c.actions.saveProject()
    expect(s().newCounterNames).toEqual([])
  })

  it('asks before replacing a changed config; cancel drops the selection', async () => {
    const { zip } = await savedSampleProject()
    const { c, s } = setup()
    await c.actions.addInputs([sampleItem(0)])
    c.actions.updateConfig((cfg) => setSiteSettings(cfg, 'Nordic Loop', { halve: true }))
    await c.idle()
    await c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    expect(s().restoreRequest).toEqual({ source: 'p.zip', projectName: 'Trail counts', savedAt: '2026-12-06T10:15:00', fileCount: 2 })
    c.actions.resolveRestore('cancel')
    await c.idle()
    expect(s().restoreRequest).toBeNull()
    expect(s().snapshot?.files).toHaveLength(1)
    expect(s().config.sites['Nordic Loop']?.halve).toBe(true)
  })

  it('"Open this project" replaces settings and files', async () => {
    const { zip } = await savedSampleProject((cfg) => ({ ...cfg, projectName: 'Saved one' }))
    const { c, s, kinds } = setup()
    await c.actions.addInputs([sampleItem(1)])
    c.actions.updateConfig((cfg) => setSiteSettings(cfg, 'Nordic Loop', { halve: true }))
    await c.idle()
    await c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    c.actions.resolveRestore('open')
    await c.idle()
    const st = s()
    expect(st.config.projectName).toBe('Saved one')
    expect(st.config.sites['Nordic Loop']).toBeUndefined()
    expect(st.snapshot?.files.map((f) => f.inProject)).toEqual([true, true])
    expect(st.dirty).toBe(false)
    expect(kinds()).toEqual(['restored'])
  })

  it('"Add its data files only" keeps the current settings', async () => {
    const { zip } = await savedSampleProject((cfg) => ({ ...cfg, projectName: 'Saved one' }))
    const { c, s } = setup()
    await c.actions.addInputs([sampleItem(1)])
    c.actions.updateConfig((cfg) => ({ ...cfg, projectName: 'Mine' }))
    await c.idle()
    await c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    c.actions.resolveRestore('add-data')
    await c.idle()
    const st = s()
    expect(st.config.projectName).toBe('Mine')
    expect(st.restored).toBeNull()
    expect(st.snapshot?.files).toHaveLength(2)
    expect(st.notices.find((n) => n.kind === 'generic' && /already loaded/.test(n.title))?.details).toEqual([
      'demo-download-2025-06.TXT is already loaded, so it was skipped.',
    ])
  })

  it('rejects a selection holding two projects', async () => {
    const { zip } = await savedSampleProject()
    const { c, s } = setup()
    await c.actions.addInputs([
      { path: 'a.zip', bytes: zip },
      { path: 'b.zip', bytes: zip.slice() },
      sampleItem(0),
    ])
    expect(s().snapshot).toBeNull()
    const err = s().notices.find((n) => n.level === 'error')
    expect(err?.title).toBe('Nothing was added')
    expect(err?.body).toMatch(/More than one saved project/)
  })

  it('an invalid config offers "Load the data files only"', async () => {
    const { c, s } = setup()
    await c.actions.addInputs([
      { path: 'proj/config.json', bytes: enc.encode('{ not json') },
      { path: 'proj/data/demo-download-2024-06.TXT', bytes: enc.encode(sample[0].text) },
    ])
    expect(s().snapshot).toBeNull()
    const err = s().notices.find((n) => n.level === 'error')!
    expect(err.body).toMatch(/damaged/)
    expect(err.actions?.[0].label).toBe('Load the data files only')
    err.actions![0].run()
    await c.idle()
    expect(s().snapshot?.files).toHaveLength(1)
    expect(s().notices.some((n) => n.id === err.id)).toBe(false)
  })
})

describe('other actions', () => {
  it('removeFile marks dirty; removing the last file returns to the landing state', async () => {
    const { c, s } = setup()
    await c.actions.loadSample()
    await c.actions.saveProject()
    const [a, b] = s().snapshot!.files
    await c.actions.removeFile(a.id)
    expect(s().dirty).toBe(true)
    expect(s().snapshot?.files.map((f) => f.id)).toEqual([b.id])
    await c.actions.removeFile(b.id)
    expect(s().snapshot).toBeNull()
  })

  it('startOver clears files, config and notices', async () => {
    const { c, s } = setup()
    await c.actions.loadSample()
    c.actions.updateConfig((cfg) => ({ ...cfg, projectName: 'X' }))
    await c.actions.startOver()
    await c.idle()
    const st = s()
    expect(st.snapshot).toBeNull()
    expect(st.config).toEqual(defaultConfig())
    expect(st.dirty).toBe(false)
    expect(st.notices).toEqual([])
    expect(st.rejected).toEqual([])
  })

  it('downloads the workbook and hourly CSV with default names', async () => {
    const { c, downloads } = setup()
    await c.actions.loadSample()
    await c.actions.downloadWorkbook({ includeHourly: false })
    await c.actions.downloadHourlyCsv()
    expect(downloads.map((d) => [d.fileName, d.mime])).toEqual([
      ['trail-counts-report-2026-12-06.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
      ['trail-counts-hourly-data-2026-12-06.csv', 'text/csv;charset=utf-8'],
    ])
    expect((downloads[0].data as Uint8Array)[0]).toBe(0x50) // "PK"
  })

  it('exports use the latest config even right after an edit (pending recompute is flushed)', async () => {
    const { c, s, downloads } = setup()
    await c.actions.loadSample()
    const ridge = s().snapshot!.rawNames.filter((r) => r.site === 'Ridge Trial').map((r) => r.rawName)
    c.actions.updateConfig((cfg) => combineSites(cfg, 'Ridge Trial', 'Ridge Trail', ridge).config)
    await c.actions.saveProject()
    expect(downloads).toHaveLength(1)
    expect(s().config.siteAliases).toEqual({ 'Ridge Trial': 'Ridge Trail' })
    expect(s().dirty).toBe(false)
  })

  it('theme: persisted, applied, and never marks dirty', async () => {
    const { c, s, store, themes } = setup()
    expect(s().theme).toBe('system')
    c.actions.setTheme('dark')
    expect(s().theme).toBe('dark')
    expect(store.get(THEME_STORAGE_KEY)).toBe('dark')
    expect(themes).toEqual(['system', 'dark'])
    expect(s().dirty).toBe(false)

    const again = createAppController(new Engine(), { storage: { getItem: () => 'light', setItem: () => undefined }, applyTheme: () => undefined })
    expect(again.getState().theme).toBe('light')
    const broken = createAppController(new Engine(), {
      storage: {
        getItem: () => {
          throw new Error('blocked')
        },
        setItem: () => {
          throw new Error('blocked')
        },
      },
      applyTheme: () => undefined,
    })
    expect(broken.getState().theme).toBe('system')
    broken.actions.setTheme('dark')
    expect(broken.getState().theme).toBe('dark')
  })

  it('engine failures become state.error plus an error notice', async () => {
    const engine = new Engine()
    vi.spyOn(engine, 'compute').mockRejectedValue(new Error('boom'))
    const c = createAppController(engine, { storage: null, applyTheme: () => undefined })
    await c.actions.loadSample()
    expect(c.getState().error).toBe('boom')
    expect(c.getState().notices.some((n) => n.level === 'error' && n.body === 'boom')).toBe(true)
    expect(c.getState().loading).toBeNull()
  })

  it('creates the engine lazily from a factory', async () => {
    const factory = vi.fn(() => new Engine())
    const c = createAppController(factory, { storage: null, applyTheme: () => undefined })
    expect(factory).not.toHaveBeenCalled()
    await c.actions.addInputs([sampleItem(0)])
    expect(factory).toHaveBeenCalledTimes(1)
  })
})

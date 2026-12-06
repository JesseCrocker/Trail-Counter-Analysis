/**
 * Restore / add / remove flows of the app store controller (src/state/controller.ts) where the notices and the dirty
 * flag must describe the current session (SPEC §7.2): per-add summaries measured against what was loaded before,
 * adopting a project into a session that already has files, project + files in one selection, edits made while a
 * project opens, notices that no longer apply, and project configs that can't be used.
 */
import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { Engine } from '../../src/engine/Engine'
import type { InputItem, IngestPlan } from '../../src/lib/ingest'
import { planIngest } from '../../src/lib/ingest'
import { generateSampleFiles } from '../../src/lib/sample'
import type { AppState } from '../../src/state/api'
import { createAppController, type ControllerDeps } from '../../src/state/controller'

const enc = new TextEncoder()
const sample = generateSampleFiles()
const sampleItem = (i: number): InputItem => ({ path: sample[i].name, bytes: enc.encode(sample[i].text) })

function setup(deps: ControllerDeps = {}, engine: Engine = new Engine()) {
  const downloads: { data: Uint8Array | string; fileName: string }[] = []
  const c = createAppController(engine, {
    download: (data, fileName) => downloads.push({ data, fileName }),
    now: () => '2026-12-06T10:15:00',
    debounceMs: 5,
    storage: null,
    applyTheme: () => undefined,
    scrollTo: () => undefined,
    ...deps,
  })
  const s = (): AppState => c.getState()
  const kinds = () => s().notices.map((n) => n.kind)
  const notice = (kind: string) => s().notices.find((n) => n.kind === kind)
  return { c, s, kinds, notice, downloads, engine }
}

/** Save a project holding the given sample files and return the zip. */
async function projectZip(indexes: number[], name = 'Saved project'): Promise<Uint8Array> {
  const t = setup()
  await t.c.actions.addInputs(indexes.map(sampleItem))
  t.c.actions.updateConfig((cfg) => ({ ...cfg, projectName: name }))
  await t.c.actions.saveProject()
  return t.downloads[0].data as Uint8Array
}

/** The same zip without the data file of sample `i` (config.json still lists it). */
function withoutDataFile(zip: Uint8Array, i: number): Uint8Array {
  const entries = unzipSync(zip)
  const out: Record<string, Uint8Array> = {}
  for (const [path, bytes] of Object.entries(entries)) if (!path.endsWith(sample[i].name)) out[path] = bytes
  return zipSync(out)
}

/** The files-added line for sample `i` when it is added after sample `after` in a fresh session. */
async function referenceLine(i: number, after: number): Promise<string> {
  const t = setup()
  await t.c.actions.addInputs([sampleItem(after)])
  await t.c.actions.addInputs([sampleItem(i)])
  const line = t.notice('files-added')?.details?.[0] ?? ''
  expect(line).toMatch(/[1-9][\d,]* already loaded \(identical\)/) // the two sample files overlap
  return line
}

describe('per-add summary is measured against the files loaded before the add (SPEC §7.2)', () => {
  it('a project file removed and added back is not reported as all new', async () => {
    const zip = await projectZip([0, 1])
    const { c, s, notice } = setup()
    await c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    const first = s().snapshot!.files.find((f) => f.name === sample[0].name)!
    await c.actions.removeFile(first.id)
    await c.actions.addInputs([sampleItem(0)])

    expect(notice('files-added')?.details?.[0]).toBe(await referenceLine(0, 1))
    // The Data card keeps the canonical-order stats (the listed file comes first again) …
    const again = s().snapshot!.files.find((f) => f.name === sample[0].name)!
    expect(again.inProject).toBe(true)
    expect(again.stats?.duplicateBins).toBe(0)
    // … and the engine ends on the current config (exports and saves use it).
    expect(s().snapshot?.config).toBe(s().config)
    await c.actions.saveProject()
    expect(s().config.files.map((f) => f.originalName)).toEqual([sample[0].name, sample[1].name])
  })

  it('adding a file the project listed but did not contain: right numbers, and its missing-file warning goes', async () => {
    const zip = withoutDataFile(await projectZip([0, 1]), 0)
    const { c, s, notice } = setup()
    await c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    const warning = s().notices.find((n) => n.level === 'warning')
    expect(warning?.details?.some((l) => l.includes(`"${sample[0].name}" is listed in the project but wasn't found`))).toBe(true)

    await c.actions.addInputs([sampleItem(0)])
    expect(notice('files-added')?.details?.[0]).toBe(await referenceLine(0, 1))
    expect(s().notices.some((n) => n.id === warning?.id)).toBe(false)
  })

  it('the usual flow (restore, then a new download) needs no extra pass', async () => {
    const zip = await projectZip([0])
    const engine = new Engine()
    const { c, notice } = setup({}, engine)
    await c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    const spy = vi.spyOn(engine, 'compute')
    await c.actions.addInputs([sampleItem(1)])
    expect(spy).toHaveBeenCalledTimes(1)
    expect(notice('files-added')?.details?.[0]).toBe(await referenceLine(1, 0))
  })
})

describe('adopting a project into a session that already has files (SPEC §7.2)', () => {
  it('files the project already holds: clean, no "kept" message, no stale add summary or reminder', async () => {
    const zip = await projectZip([0])
    const { c, s, kinds } = setup()
    await c.actions.addInputs([sampleItem(0)])
    expect(kinds()).toEqual(['files-added', 'save-reminder'])
    await c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    expect(s().config.projectName).toBe('Saved project')
    expect(s().dirty).toBe(false)
    expect(kinds()).toEqual(['restored'])
    expect(s().notices.some((n) => n.title === 'Files you had already loaded were kept')).toBe(false)
  })

  it('files the project does not hold: kept message, reminder, and the old add summary is dropped', async () => {
    const zip = await projectZip([0])
    const { c, s, kinds } = setup()
    await c.actions.addInputs([sampleItem(1)])
    await c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    expect(s().dirty).toBe(true)
    expect(kinds()).not.toContain('files-added')
    expect(kinds()).toEqual(expect.arrayContaining(['restored', 'save-reminder']))
    expect(s().notices.some((n) => n.title === 'Files you had already loaded were kept')).toBe(true)
  })
})

describe('a project and new files in one selection read like the two-step flow (SPEC §7.2)', () => {
  it('the add summary with how each site grew replaces the restored banner', async () => {
    const zip = await projectZip([0])

    const two = setup()
    await two.c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    expect(two.notice('restored')?.body).toMatch(/data through Jun 3, 2024\./)
    await two.c.actions.addInputs([sampleItem(1)])

    const one = setup()
    await one.c.actions.addInputs([sampleItem(1), { path: 'p.zip', bytes: zip }])
    const details = one.notice('files-added')?.details ?? []
    expect(details).toEqual(two.notice('files-added')?.details)
    expect(details.some((l) => l.startsWith('Nordic Loop: data now runs to Jun 2, 2025'))).toBe(true)
    expect(details.some((l) => l.startsWith('New site Ridge Trial'))).toBe(true)
    expect(one.kinds()).not.toContain('restored')
    expect(one.kinds()).toEqual(expect.arrayContaining(['files-added', 'save-reminder']))
    expect(one.s().dirty).toBe(true)
  })

  it('without new files the banner describes the project alone', async () => {
    const zip = await projectZip([0])
    const { c, notice } = setup()
    // A duplicate of a project file adds nothing.
    await c.actions.addInputs([{ path: 'p.zip', bytes: zip }, sampleItem(0)])
    expect(notice('restored')?.body).toBe('1 file, 3 sites, data through Jun 3, 2024. Next: add the new files from your counters.')
  })
})

describe('dirty flag around a restore (SPEC §7.2)', () => {
  it('a rename made while the project is still opening stays unsaved', async () => {
    const zip = await projectZip([0, 1], 'Saved name')
    const engine = new Engine()
    const addFiles = engine.addFiles.bind(engine)
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    vi.spyOn(engine, 'addFiles').mockImplementation(async (files) => {
      await gate
      return addFiles(files)
    })
    const { c, s } = setup({}, engine)
    const done = c.actions.addInputs([{ path: 'p.zip', bytes: zip }])
    await vi.waitFor(() => expect(s().loading?.label).toBe('Opening the saved project…'))
    expect(s().config.projectName).toBe('Saved name')
    expect(s().dirty).toBe(false)
    c.actions.updateConfig((cfg) => ({ ...cfg, projectName: 'Renamed while opening' }))
    expect(s().dirty).toBe(true)
    release()
    await done
    await c.idle()
    expect(s().config.projectName).toBe('Renamed while opening')
    expect(s().dirty).toBe(true)
  })
})

describe('notices follow the session (SPEC §7.2)', () => {
  it('removing the last file drops the add summary and the save reminder (its button would do nothing)', async () => {
    const { c, s, kinds } = setup()
    await c.actions.loadSample()
    expect(kinds()).toEqual(['files-added', 'save-reminder'])
    const [a, b] = s().snapshot!.files
    await c.actions.removeFile(a.id)
    expect(kinds()).toEqual(['files-added', 'save-reminder'])
    await c.actions.removeFile(b.id)
    expect(s().snapshot).toBeNull()
    expect(kinds()).toEqual([])
  })
})

describe('project configs that cannot be used (SPEC §4)', () => {
  /** A plan whose config has an unknown key nested `depth` levels deep (as a crafted config.json would give). */
  async function deepPlan(depth: number): Promise<IngestPlan> {
    const zip = await projectZip([0])
    const p = await planIngest([{ path: 'p.zip', bytes: zip }])
    let deep: Record<string, unknown> = {}
    const root = deep
    for (let i = 0; i < depth; i++) {
      const next: Record<string, unknown> = {}
      deep.a = next
      deep = next
    }
    return { ...p, project: { ...p.project!, config: { ...p.project!.config, deepExtra: root } as never } }
  }

  it('refuses a deeply nested config up front and offers to load the data files only', async () => {
    const p = await deepPlan(20_000)
    const { c, s } = setup({ plan: async () => p })
    await c.actions.addInputs([{ path: 'p.zip', bytes: new Uint8Array([1]) }])
    expect(s().restored).toBeNull()
    expect(s().snapshot).toBeNull()
    expect(s().config.projectName).toBe('Trail counts')
    const err = s().notices.find((n) => n.level === 'error')!
    expect(err.title).toBe("The saved project settings couldn't be used")
    expect(err.body).toMatch(/nested far too deeply/)
    expect(err.actions?.[0].label).toBe('Load the data files only')
    err.actions![0].run()
    await c.idle()
    expect(s().snapshot?.files.map((f) => f.name)).toEqual([sample[0].name])
    expect(s().error).toBeNull()
  })

  it('a moderately nested unknown key still restores', async () => {
    const p = await deepPlan(50)
    const { c, s } = setup({ plan: async () => p })
    await c.actions.addInputs([{ path: 'p.zip', bytes: new Uint8Array([1]) }])
    expect(s().restored).not.toBeNull()
    expect(s().snapshot?.files).toHaveLength(1)
  })

  it('a calculator failure caused by unusable data is explained in plain language', async () => {
    const engine = new Engine()
    vi.spyOn(engine, 'compute').mockRejectedValue(new Error("Failed to execute 'postMessage' on 'Worker': Maximum call stack size exceeded"))
    const { c, s } = setup({}, engine)
    await c.actions.loadSample()
    const err = s().notices.find((n) => n.level === 'error')!
    expect(err.title).toBe('Something went wrong while calculating')
    expect(err.body).not.toMatch(/postMessage|call stack/)
    expect(err.body).toMatch(/too complex/)
    expect(s().error).toMatch(/postMessage/) // the technical message is kept for diagnostics
  })
})

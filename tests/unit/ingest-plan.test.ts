import { createHash } from 'node:crypto'
import { zipSync, type Zippable } from 'fflate'
import { describe, expect, it } from 'vitest'
import type { ValidateResult } from '../../src/lib/config'
import { isJunkPath, normalisePath, planIngest, sniffContent, type InputItem } from '../../src/lib/ingest'
import { buildProjectZip, type ProjectFileInput } from '../../src/lib/project'
import { buildCounterFile, hourlyLog, ms } from '../fixtures/counterText'
import { CONFIG_FORMAT, type ProjectConfig, type ProjectFileEntry } from '../../src/lib/types'

const enc = (s: string) => new TextEncoder().encode(s)
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

/** Accepts any object as a config (the real validator is tested elsewhere). */
const accept = (input: unknown): ValidateResult => ({ ok: true, config: input as ProjectConfig, warnings: [] })

const TEXT_A = enc('Counter log start\r\n  *Counter name   :Example Trail\r\n25-01-27,14:00,00027,00000\r\n')
const TEXT_B = enc('Counter log start\n  *Counter name   :Ridge Loop\n25-02-01,00:00,00000,00000\n')
const TEXT_NEW = enc('Counter log start\n  *Counter name   :Valley Path\n25-03-01,00:00,00004,00000\n')
const BINARY = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])

function cfg(files: ProjectFileEntry[], over: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    format: CONFIG_FORMAT,
    formatVersion: 1,
    projectName: 'Example project',
    files,
    knownCounterNames: ['Example Trail'],
    siteAliases: {},
    sites: {},
    exclusions: [],
    season: { preset: 'winter', startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'season' },
    dismissedSuggestions: [],
    ...over,
  }
}

function entry(path: string, bytes: Uint8Array | null, over: Partial<ProjectFileEntry> = {}): ProjectFileEntry {
  const name = path.split('/').pop() ?? path
  return { path, originalName: name, sha256: bytes ? sha(bytes) : '', size: bytes?.length ?? 0, addedAt: '2026-12-01T09:00:00', ...over }
}

const json = (c: unknown) => enc(JSON.stringify(c, null, 2))

describe('round trip: buildProjectZip -> planIngest', () => {
  const inputs: ProjectFileInput[] = [
    { name: 'ShuttleFile 250101.TXT', bytes: TEXT_A, sha256: sha(TEXT_A), addedAt: '2026-12-01T09:00:00' },
    // Same name as the first: stored as "ShuttleFile 250101 (2).TXT".
    { name: 'ShuttleFile 250101.TXT', bytes: TEXT_B, sha256: sha(TEXT_B), addedAt: '2026-12-02T09:00:00' },
  ]
  const built = buildProjectZip(inputs, cfg([], { futureKey: 'kept' }), { savedAt: '2026-12-06T10:15:00', appVersion: '0.1.0', counterNames: ['Example Trail', 'Ridge Loop'] })

  it('restores the same config and identical file bytes', async () => {
    const plan = await planIngest([{ path: 'example-project-project-2026-12-06.zip', bytes: built.zip }], accept)
    expect(plan.projectError).toBeNull()
    expect(plan.project?.config).toEqual(built.config)
    expect(plan.project?.config.futureKey).toBe('kept')
    expect(plan.project?.source).toBe('example-project-project-2026-12-06.zip')
    expect(plan.project?.warnings).toEqual([])
    expect(plan.project?.files.map((f) => f.entry.path)).toEqual(['data/ShuttleFile 250101.TXT', 'data/ShuttleFile 250101 (2).TXT'])
    expect(plan.project?.files.map((f) => f.problem)).toEqual([undefined, undefined])
    expect(plan.project?.files[0].bytes).toEqual(TEXT_A)
    expect(plan.project?.files[1].bytes).toEqual(TEXT_B)
    // README.txt is skipped; nothing else in the zip.
    expect(plan.counterCandidates).toEqual([])
    expect(plan.rejected).toEqual([])
  })

  it('also restores when new counter files are dropped with the zip, classifying those as candidates', async () => {
    const plan = await planIngest(
      [
        { path: 'new download.TXT', bytes: TEXT_NEW },
        { path: 'project.zip', bytes: built.zip },
      ],
      accept,
    )
    expect(plan.project?.files.every((f) => f.bytes !== null)).toBe(true)
    expect(plan.counterCandidates).toEqual([{ name: 'new download.TXT', bytes: TEXT_NEW }])
  })
})

describe('macOS re-zipped folder', () => {
  it('finds Folder/config.json, resolves paths relative to it and skips clutter', async () => {
    const config = cfg([entry('data/a.TXT', TEXT_A), entry('./data\\b.TXT', TEXT_B)])
    const zippable: Zippable = {
      'Folder/': new Uint8Array(0),
      'Folder/config.json': json(config),
      'Folder/README.txt': enc('saved project readme'),
      'Folder/data/': new Uint8Array(0),
      'Folder/data/a.TXT': TEXT_A,
      'Folder/data/b.TXT': TEXT_B,
      'Folder/data/new.TXT': TEXT_NEW,
      'Folder/.DS_Store': BINARY,
      'Folder/data/._a.TXT': BINARY,
      '__MACOSX/Folder/._config.json': BINARY,
      '__MACOSX/Folder/data/._a.TXT': BINARY,
    }
    const plan = await planIngest([{ path: 'Folder.zip', bytes: zipSync(zippable) }], accept)
    expect(plan.projectError).toBeNull()
    expect(plan.project?.source).toBe('Folder.zip')
    expect(plan.project?.config).toEqual(config)
    expect(plan.project?.files.map((f) => [f.entry.path, f.problem])).toEqual([
      ['data/a.TXT', undefined],
      ['./data\\b.TXT', undefined],
    ])
    expect(plan.project?.files[0].bytes).toEqual(TEXT_A)
    expect(plan.project?.files[1].bytes).toEqual(TEXT_B)
    // The unlisted data file is offered as a counter file; clutter is silently ignored.
    expect(plan.counterCandidates).toEqual([{ name: 'new.TXT', bytes: TEXT_NEW }])
    expect(plan.rejected).toEqual([])
  })
})

describe('folder drops and loose files', () => {
  it('uses folder paths from a folder drop', async () => {
    const config = cfg([entry('data/a.TXT', TEXT_A)])
    const items: InputItem[] = [
      { path: '/My Project/config.json', bytes: json(config) },
      { path: 'My Project/data/a.TXT', bytes: TEXT_A },
      { path: 'My Project/README.txt', bytes: enc('readme') },
      { path: 'My Project/.DS_Store', bytes: BINARY },
      { path: 'My Project/Thumbs.db', bytes: BINARY },
      { path: 'Other/new.TXT', bytes: TEXT_NEW },
    ]
    const plan = await planIngest(items, accept)
    expect(plan.project?.source).toBe('My Project')
    expect(plan.project?.files.map((f) => f.bytes)).toEqual([TEXT_A])
    expect(plan.counterCandidates).toEqual([{ name: 'new.TXT', bytes: TEXT_NEW }])
    expect(plan.rejected).toEqual([])
  })

  it('handles Windows-style backslash paths in folder drops', async () => {
    const config = cfg([entry('data/a.TXT', TEXT_A)])
    const plan = await planIngest(
      [
        { path: 'Saved\\config.json', bytes: json(config) },
        { path: 'Saved\\data\\a.TXT', bytes: TEXT_A },
      ],
      accept,
    )
    expect(plan.project?.source).toBe('Saved')
    expect(plan.project?.files[0].problem).toBeUndefined()
    expect(plan.project?.files[0].bytes).toEqual(TEXT_A)
  })

  it('finds individually picked files by checksum when the folder structure is lost', async () => {
    const config = cfg([entry('data/a.TXT', TEXT_A)])
    const plan = await planIngest(
      [
        { path: 'a.TXT', bytes: TEXT_A },
        { path: 'config.json', bytes: json(config) },
      ],
      accept,
    )
    expect(plan.project?.source).toBe('the selected files')
    expect(plan.project?.files[0]).toEqual({ entry: config.files[0], bytes: TEXT_A })
    expect(plan.project?.warnings).toEqual([])
    expect(plan.counterCandidates).toEqual([])
  })

  it('matches listed paths case-insensitively', async () => {
    const config = cfg([entry('data/A.TXT', TEXT_A)])
    const plan = await planIngest([{ path: 'p.zip', bytes: zipSync({ 'config.json': json(config), 'data/a.txt': TEXT_A }) }], accept)
    expect(plan.project?.files[0].bytes).toEqual(TEXT_A)
    expect(plan.project?.files[0].problem).toBeUndefined()
  })

  it('accepts a listed file without a recorded checksum', async () => {
    const config = cfg([entry('data/a.TXT', TEXT_A, { sha256: '' })])
    const plan = await planIngest([{ path: 'p.zip', bytes: zipSync({ 'config.json': json(config), 'data/a.TXT': TEXT_A }) }], accept)
    expect(plan.project?.files[0]).toEqual({ entry: config.files[0], bytes: TEXT_A })
  })
})

describe('project problems', () => {
  it('rejects more than one project', async () => {
    const one = buildProjectZip([{ name: 'a.TXT', bytes: TEXT_A, sha256: sha(TEXT_A), addedAt: 'x' }], cfg([]), { savedAt: '2026-12-01T00:00', appVersion: '0.1.0', counterNames: [] })
    const two = buildProjectZip([{ name: 'b.TXT', bytes: TEXT_B, sha256: sha(TEXT_B), addedAt: 'x' }], cfg([]), { savedAt: '2026-12-02T00:00', appVersion: '0.1.0', counterNames: [] })
    const plan = await planIngest(
      [
        { path: 'old-project.zip', bytes: one.zip },
        { path: 'new-project.zip', bytes: two.zip },
        { path: 'loose.TXT', bytes: TEXT_NEW },
      ],
      accept,
    )
    expect(plan.project).toBeNull()
    expect(plan.projectError).toContain('More than one saved project')
    expect(plan.projectErrorKind).toBe('multiple')
    expect(plan.projectError).toContain('old-project.zip')
    expect(plan.projectError).toContain('new-project.zip')
    // The rest is still classified; config.json and README.txt files are never counter candidates.
    expect(plan.counterCandidates.map((c) => c.name)).toEqual(['a.TXT', 'b.TXT', 'loose.TXT'])
    expect(plan.rejected).toEqual([])
  })

  it('warns about and still uses a file whose checksum does not match', async () => {
    const config = cfg([entry('data/a.TXT', TEXT_A, { sha256: sha(enc('something else')) })])
    const plan = await planIngest([{ path: 'p.zip', bytes: zipSync({ 'config.json': json(config), 'data/a.TXT': TEXT_A }) }], accept)
    expect(plan.project?.files).toEqual([{ entry: config.files[0], bytes: TEXT_A, problem: 'checksum-mismatch' }])
    expect(plan.project?.warnings).toHaveLength(1)
    expect(plan.project?.warnings[0]).toContain('"a.TXT"')
    expect(plan.project?.warnings[0]).toContain('changed')
    expect(plan.counterCandidates).toEqual([])
  })

  it('prefers another supplied file with the listed checksum over a changed one', async () => {
    const config = cfg([entry('data/a.TXT', TEXT_A)])
    const plan = await planIngest(
      [
        { path: 'p.zip', bytes: zipSync({ 'config.json': json(config), 'data/a.TXT': TEXT_B }) },
        { path: 'a original.TXT', bytes: TEXT_A },
      ],
      accept,
    )
    expect(plan.project?.files).toEqual([{ entry: config.files[0], bytes: TEXT_A }])
    // The changed file at the listed path is not used, so it is offered as a counter file.
    expect(plan.counterCandidates).toEqual([{ name: 'a.TXT', bytes: TEXT_B }])
  })

  it('reports listed files that are missing', async () => {
    const config = cfg([entry('data/a.TXT', TEXT_A), entry('data/gone.TXT', TEXT_B)])
    const plan = await planIngest([{ path: 'p.zip', bytes: zipSync({ 'config.json': json(config), 'data/a.TXT': TEXT_A }) }], accept)
    expect(plan.project?.files.map((f) => f.problem)).toEqual([undefined, 'missing'])
    expect(plan.project?.files[1].bytes).toBeNull()
    expect(plan.project?.warnings).toHaveLength(1)
    expect(plan.project?.warnings[0]).toContain('"gone.TXT"')
    expect(plan.project?.warnings[0]).toContain('treated as missing')
  })

  it('treats paths that climb out of the project as missing', async () => {
    const config = cfg([entry('../outside.TXT', null)])
    const plan = await planIngest([{ path: 'p.zip', bytes: zipSync({ 'config.json': json(config), 'outside.TXT': TEXT_A }) }], accept)
    expect(plan.project?.files.map((f) => f.problem)).toEqual(['missing'])
    expect(plan.counterCandidates.map((c) => c.name)).toEqual(['outside.TXT'])
  })

  it('puts validation warnings first', async () => {
    const config = cfg([entry('data/gone.TXT', TEXT_B)])
    const warn = (input: unknown): ValidateResult => ({ ok: true, config: input as ProjectConfig, warnings: ['An exclusion was dropped.'] })
    const plan = await planIngest([{ path: 'p.zip', bytes: zipSync({ 'config.json': json(config) }) }], warn)
    expect(plan.project?.warnings[0]).toBe('An exclusion was dropped.')
    expect(plan.project?.warnings).toHaveLength(2)
  })

  it('reports an invalid config and offers its data files as counter files', async () => {
    const config = cfg([entry('data/a.TXT', TEXT_A)])
    const reject = (): ValidateResult => ({ ok: false, errors: ['This is not a project file.', 'The season is invalid'] })
    const zip = zipSync({ 'config.json': json(config), 'README.txt': enc('readme'), 'data/a.TXT': TEXT_A })
    const plan = await planIngest([{ path: 'p.zip', bytes: zip }], reject)
    expect(plan.project).toBeNull()
    expect(plan.projectError).toContain('This is not a project file; The season is invalid.')
    expect(plan.projectErrorKind).toBe('invalid')
    expect(plan.projectError).toContain('p.zip')
    expect(plan.counterCandidates).toEqual([{ name: 'a.TXT', bytes: TEXT_A }])
  })

  it('reports a config.json that is not valid JSON', async () => {
    let called = false
    const spy = (input: unknown): ValidateResult => {
      called = true
      return accept(input)
    }
    const plan = await planIngest([{ path: 'p.zip', bytes: zipSync({ 'config.json': enc('{ "format": '), 'data/a.TXT': TEXT_A }) }], spy)
    expect(called).toBe(false)
    expect(plan.project).toBeNull()
    expect(plan.projectError).toContain("damaged and can't be read")
    expect(plan.projectErrorKind).toBe('invalid')
    expect(plan.counterCandidates.map((c) => c.name)).toEqual(['a.TXT'])
  })

  it('passes the parsed JSON (BOM stripped) to the validator', async () => {
    let seen: unknown = null
    const spy = (input: unknown): ValidateResult => {
      seen = input
      return accept(input)
    }
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...json({ format: CONFIG_FORMAT, files: [] })])
    await planIngest([{ path: 'config.json', bytes: withBom }], spy)
    expect(seen).toEqual({ format: CONFIG_FORMAT, files: [] })
  })
})

describe('zips without a project', () => {
  it('unpacks counter files from a plain zip, in order, by base name', async () => {
    const zip = zipSync({ 'downloads/b.TXT': TEXT_B, 'a.TXT': TEXT_A })
    const plan = await planIngest([{ path: 'counters.zip', bytes: zip }], accept)
    expect(plan.project).toBeNull()
    expect(plan.projectError).toBeNull()
    expect(plan.counterCandidates).toEqual([
      { name: 'b.TXT', bytes: TEXT_B },
      { name: 'a.TXT', bytes: TEXT_A },
    ])
  })

  it('opens a zip inside a zip, but not a third level', async () => {
    const inner = zipSync({ 'a.TXT': TEXT_A })
    const mid = zipSync({ 'inner.zip': inner, 'b.TXT': TEXT_B })
    const outer = zipSync({ 'mid.zip': mid, 'c.TXT': TEXT_NEW })
    const plan = await planIngest([{ path: 'outer.zip', bytes: outer }], accept)
    expect(plan.counterCandidates.map((c) => c.name)).toEqual(['b.TXT', 'c.TXT'])
    expect(plan.rejected).toHaveLength(1)
    expect(plan.rejected[0].name).toBe('outer.zip/mid.zip/inner.zip')
    expect(plan.rejected[0].reason).toContain('inside')
  })

  it('finds a project zip inside another zip', async () => {
    const built = buildProjectZip([{ name: 'a.TXT', bytes: TEXT_A, sha256: sha(TEXT_A), addedAt: 'x' }], cfg([]), { savedAt: '2026-12-01T00:00', appVersion: '0.1.0', counterNames: [] })
    const plan = await planIngest([{ path: 'outer.zip', bytes: zipSync({ 'project.zip': built.zip }) }], accept)
    expect(plan.project?.source).toBe('outer.zip/project.zip')
    expect(plan.project?.files[0].bytes).toEqual(TEXT_A)
  })

  it('rejects an empty zip and a zip with only clutter', async () => {
    const plan = await planIngest(
      [
        { path: 'empty.zip', bytes: zipSync({}) },
        { path: 'clutter.zip', bytes: zipSync({ '__MACOSX/._a.TXT': BINARY, '.DS_Store': BINARY }) },
      ],
      accept,
    )
    expect(plan.rejected.map((r) => r.name)).toEqual(['empty.zip', 'clutter.zip'])
    expect(plan.rejected[0].reason).toContain('no files')
  })

  it('rejects office documents (zips with [Content_Types].xml)', async () => {
    const xlsx = zipSync({ '[Content_Types].xml': enc('<Types/>'), 'xl/workbook.xml': enc('<workbook/>') })
    const plan = await planIngest([{ path: 'report.xlsx', bytes: xlsx }], accept)
    expect(plan.counterCandidates).toEqual([])
    expect(plan.rejected).toEqual([{ name: 'report.xlsx', reason: expect.stringContaining('office document') }])
  })
})

describe('damaged zips', () => {
  const good = zipSync({ 'a.TXT': TEXT_A, 'b.TXT': TEXT_B })

  it('rejects a truncated zip with a plain reason', async () => {
    const plan = await planIngest([{ path: 'broken.zip', bytes: good.slice(0, Math.floor(good.length / 2)) }], accept)
    expect(plan.counterCandidates).toEqual([])
    expect(plan.rejected).toEqual([{ name: 'broken.zip', reason: expect.stringContaining("couldn't be opened") }])
  })

  it('rejects a file that only starts like a zip', async () => {
    const fake = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8])
    const plan = await planIngest([{ path: 'fake.zip', bytes: fake }], accept)
    expect(plan.rejected).toEqual([{ name: 'fake.zip', reason: expect.stringContaining("couldn't be opened") }])
  })

  it('salvages the readable files when one entry is damaged', async () => {
    const zip = zipSync({ 'a.TXT': TEXT_A, 'b.TXT': TEXT_B }, { level: 6 })
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    // First local header: compressed size at 18, name length at 26, extra length at 28; data follows.
    const compSize = view.getUint32(18, true)
    const dataStart = 30 + view.getUint16(26, true) + view.getUint16(28, true)
    const broken = zip.slice()
    broken.fill(0xff, dataStart, dataStart + compSize) // deflate block type 3 is invalid
    const plan = await planIngest([{ path: 'partly.zip', bytes: broken }], accept)
    expect(plan.counterCandidates).toEqual([{ name: 'b.TXT', bytes: TEXT_B }])
    expect(plan.rejected).toEqual([{ name: 'partly.zip/a.TXT', reason: expect.stringContaining('damaged') }])
  })

  it('rejects entries using a compression method that cannot be read, keeping the rest', async () => {
    const zip = zipSync({ 'a.TXT': TEXT_A, 'b.TXT': TEXT_B }, { level: 0 })
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    // Patch entry a.TXT to method 12 (bzip2) in its local header (offset 8) and central header (offset 10).
    const eocd = zip.length - 22
    const cdStart = view.getUint32(eocd + 16, true)
    view.setUint16(8, 12, true)
    view.setUint16(cdStart + 10, 12, true)
    const plan = await planIngest([{ path: 'odd.zip', bytes: zip }], accept)
    expect(plan.counterCandidates).toEqual([{ name: 'b.TXT', bytes: TEXT_B }])
    expect(plan.rejected).toEqual([{ name: 'odd.zip/a.TXT', reason: expect.stringContaining('compression method') }])
  })
})

describe('content sniffing', () => {
  it('rejects binary files, loose or inside a zip, and empty files', async () => {
    const plan = await planIngest(
      [
        { path: 'photo.jpg', bytes: BINARY },
        { path: 'mixed.zip', bytes: zipSync({ 'img.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), 'a.TXT': TEXT_A }) },
        { path: 'nothing.TXT', bytes: new Uint8Array(0) },
      ],
      accept,
    )
    expect(plan.counterCandidates).toEqual([{ name: 'a.TXT', bytes: TEXT_A }])
    expect(plan.rejected.map((r) => r.name)).toEqual(['photo.jpg', 'mixed.zip/img.png', 'nothing.TXT'])
    expect(plan.rejected[0].reason).toContain("isn't a plain text file")
    expect(plan.rejected[2].reason).toContain('empty')
  })

  it('accepts a counter file with a few stray NUL bytes, loose or inside a zip, keeping its bytes unchanged', async () => {
    // A terminal program padded the dock's menu screen at the end of the download with NUL bytes.
    const text = buildCounterFile({ logs: [hourlyLog({ from: ms(2025, 1, 1), hours: 48 })], dockTrailer: true })
    const trailerAt = text.indexOf('Dock: ')
    const padded = enc(text.slice(0, trailerAt) + text.slice(trailerAt).replace(/:(?=\S)/g, ':\0').replace(/^/gm, '\0'))
    expect(padded.includes(0)).toBe(true)
    const plan = await planIngest(
      [
        { path: 'Shuttle download.txt', bytes: padded },
        { path: 'old.zip', bytes: zipSync({ 'in zip.txt': padded }) },
      ],
      accept,
    )
    expect(plan.rejected).toEqual([])
    expect(plan.counterCandidates).toEqual([
      { name: 'Shuttle download.txt', bytes: padded },
      { name: 'in zip.txt', bytes: padded },
    ])
  })

  it('lists rejections in input order, whether found while unzipping or by content', async () => {
    const good = zipSync({ 'a.TXT': TEXT_A })
    const plan = await planIngest(
      [
        { path: 'broken.zip', bytes: good.slice(0, 20) },
        { path: 'photo.jpg', bytes: BINARY },
        { path: 'fine.TXT', bytes: TEXT_B },
        { path: 'empty.zip', bytes: zipSync({}) },
        { path: 'blank.TXT', bytes: new Uint8Array(0) },
      ],
      accept,
    )
    expect(plan.rejected.map((r) => r.name)).toEqual(['broken.zip', 'photo.jpg', 'empty.zip', 'blank.TXT'])
    expect(plan.counterCandidates.map((c) => c.name)).toEqual(['fine.TXT'])
  })

  it('accepts any text file by content, whatever its name', async () => {
    const plan = await planIngest([{ path: 'download (1).dat', bytes: TEXT_A }], accept)
    expect(plan.counterCandidates).toEqual([{ name: 'download (1).dat', bytes: TEXT_A }])
  })

  it('ignores clutter files among loose items', async () => {
    const plan = await planIngest(
      [
        { path: '.DS_Store', bytes: BINARY },
        { path: 'Thumbs.db', bytes: BINARY },
        { path: '._a.TXT', bytes: BINARY },
        { path: '__MACOSX/a.TXT', bytes: TEXT_A },
      ],
      accept,
    )
    expect(plan).toEqual({ project: null, projectError: null, counterCandidates: [], rejected: [] })
  })

  it('sniffContent classifies by bytes', () => {
    expect(sniffContent(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0]))).toBe('zip')
    expect(sniffContent(new Uint8Array([0x50, 0x4b, 0x05, 0x06]))).toBe('zip')
    expect(sniffContent(enc('25-01-27,14:00,00027,00000\r\n'))).toBe('text')
    expect(sniffContent(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x0a]))).toBe('text') // latin1 "Café"
    expect(sniffContent(new Uint8Array([...enc('line\r\n'), 0x1a]))).toBe('text') // old end-of-file marker
    expect(sniffContent(enc('PK is a text file'))).toBe('text')
    expect(sniffContent(new Uint8Array([0x41, 0x00, 0x42]))).toBe('binary')
    expect(sniffContent(new Uint8Array([1, 2, 3, 4, 5, 0x41, 0x42, 0x43]))).toBe('binary')
    expect(sniffContent(BINARY)).toBe('binary')
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52])
    expect(sniffContent(png)).toBe('binary')
    expect(sniffContent(new Uint8Array(0))).toBe('empty')
  })

  it('sniffContent classifies synthetic counter files as text for every line ending', () => {
    for (const eol of ['crlf', 'lf', 'cr', 'mixed'] as const) {
      const text = buildCounterFile({ logs: [hourlyLog({ from: ms(2025, 1, 1), hours: 24 })], dockTrailer: true, eol })
      expect(sniffContent(enc(text))).toBe('text')
    }
  })

  it('sniffContent treats NUL like any other control character: up to 5% of the first 64 KiB is still text', () => {
    // Some terminal programs insert a few NUL bytes when saving a dock download (here: after the ":" of each value in
    // the dock's menu screen at the end of the file, as seen in real downloads).
    const text = buildCounterFile({ logs: [hourlyLog({ from: ms(2025, 1, 1), hours: 24 })], dockTrailer: true })
    const trailerAt = text.indexOf('Dock: ')
    const nul = text.slice(0, trailerAt) + text.slice(trailerAt).replace(/:(?=\S)/g, ':\0').replace(/\r\n/g, '\0\r\n')
    expect(nul.includes('\0')).toBe(true)
    expect(sniffContent(enc(nul))).toBe('text')

    const at = (n: number, b: number, every: number) => {
      const out = new Uint8Array(n).fill(0x41)
      for (let i = 0; i < n; i += every) out[i] = b
      return out
    }
    expect(sniffContent(at(1000, 0x00, 25))).toBe('text') // 4%
    expect(sniffContent(at(1000, 0x00, 10))).toBe('binary') // 10%
    expect(sniffContent(at(1000, 0x1b, 100))).toBe('text') // a few stray escape characters
    expect(sniffContent(at(1000, 0x01, 10))).toBe('binary')
    // UTF-16 text is half NUL bytes: not a counter file.
    const utf16 = new Uint8Array([...'Counter log start\r\n'].flatMap((c) => [c.charCodeAt(0), 0]))
    expect(sniffContent(utf16)).toBe('binary')
  })

  it('sniffContent only inspects the first 64 KiB', () => {
    const b = new Uint8Array(70 * 1024).fill(0x41)
    b.fill(0, 64 * 1024) // 6 KiB of NUL padding after the sample: not inspected
    expect(sniffContent(b)).toBe('text')
    b.fill(0, 60 * 1024) // 4 KiB of it inside the sample: 6.25%
    expect(sniffContent(b)).toBe('binary')
  })

  it('normalisePath and isJunkPath', () => {
    expect(normalisePath('./data\\a.TXT')).toBe('data/a.TXT')
    expect(normalisePath('/Folder//data/./a.TXT')).toBe('Folder/data/a.TXT')
    expect(normalisePath('Folder/../data/a.TXT')).toBe('data/a.TXT')
    expect(normalisePath('../a.TXT')).toBeNull()
    expect(normalisePath('Café.TXT')).toBe('Café.TXT')
    expect(isJunkPath('__MACOSX/Folder/a.TXT')).toBe(true)
    expect(isJunkPath('Folder/._a.TXT')).toBe(true)
    expect(isJunkPath('Folder/.DS_Store')).toBe(true)
    expect(isJunkPath('THUMBS.DB')).toBe(true)
    expect(isJunkPath('Folder/a.TXT')).toBe(false)
  })
})

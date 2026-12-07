import { createHash } from 'node:crypto'
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { buildProjectZip, safeFileName, uniqueFileName, type ProjectFileInput } from '../../src/lib/project'
import { CONFIG_FORMAT, type ProjectConfig } from '../../src/lib/types'
import { DISCLAIMER } from '../../src/lib/version'

const enc = (s: string) => new TextEncoder().encode(s)
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

function file(name: string, text: string, addedAt = '2026-12-01T09:00:00'): ProjectFileInput {
  const bytes = enc(text)
  return { name, bytes, sha256: sha(bytes), addedAt }
}

function cfg(over: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    format: CONFIG_FORMAT,
    formatVersion: 1,
    projectName: 'Example project',
    files: [],
    knownCounterNames: [],
    siteAliases: { 'Exmple Trail': 'Example Trail' },
    sites: { 'Example Trail': { halve: true, includeInAll: true, deviceOverlap: 'one', notes: 'Out and back' } },
    exclusions: [
      { id: 'ex_1', appliesTo: { kind: 'site', name: 'Example Trail' }, start: '2025-02-01T00:00', end: '2025-02-04T00:00', reason: 'Knocked over', source: 'manual' },
    ],
    season: { preset: 'winter', startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'season' },
    dismissedSuggestions: ['merge:Ridge|Ridge Loop'],
    ...over,
  }
}

const OPTS = { savedAt: '2026-12-06T10:15:30', appVersion: '0.1.0', counterNames: ['Ridge Loop', 'Example Trail', 'Exmple Trail', 'Ridge Loop'] }

/** Counter-like text with CR, CRLF and LF line endings and trailing spaces (must survive byte for byte). */
const TEXT_A = 'Counter log start\r\n  *Counter name   :Example Trail   \r\n25-01-27,14:00,00027,00000\r25-01-27,15:00,00003,00000\n'
const TEXT_B = 'Counter log start\n  *Counter name   :Ridge Loop\n25-02-01,00:00,00000,00000\n'

describe('buildProjectZip: contents', () => {
  const files = [file('ShuttleFile 250101.TXT', TEXT_A), file('Ridge download.txt', TEXT_B, '2026-12-02T08:30:00')]
  const { zip, config } = buildProjectZip(files, cfg(), OPTS)
  const entries = unzipSync(zip)

  it('holds config.json, README.txt and data/<originalName>', () => {
    expect(Object.keys(entries).sort()).toEqual(['README.txt', 'config.json', 'data/Ridge download.txt', 'data/ShuttleFile 250101.TXT'])
  })

  it('stores data files byte for byte', () => {
    expect(entries['data/ShuttleFile 250101.TXT']).toEqual(files[0].bytes)
    expect(entries['data/Ridge download.txt']).toEqual(files[1].bytes)
  })

  it('writes config.json equal to the returned config', () => {
    expect(JSON.parse(strFromU8(entries['config.json']))).toEqual(config)
  })

  it('updates files, knownCounterNames, savedAt and appVersion', () => {
    expect(config.files).toEqual([
      { path: 'data/ShuttleFile 250101.TXT', originalName: 'ShuttleFile 250101.TXT', sha256: files[0].sha256, size: TEXT_A.length, addedAt: '2026-12-01T09:00:00' },
      { path: 'data/Ridge download.txt', originalName: 'Ridge download.txt', sha256: files[1].sha256, size: TEXT_B.length, addedAt: '2026-12-02T08:30:00' },
    ])
    expect(config.knownCounterNames).toEqual(['Example Trail', 'Exmple Trail', 'Ridge Loop'])
    expect(config.savedAt).toBe('2026-12-06T10:15:30')
    expect(config.appVersion).toBe('0.1.0')
  })

  it('keeps every other setting unchanged', () => {
    const input = cfg()
    expect(config.siteAliases).toEqual(input.siteAliases)
    expect(config.sites).toEqual(input.sites)
    expect(config.exclusions).toEqual(input.exclusions)
    expect(config.season).toEqual(input.season)
    expect(config.dismissedSuggestions).toEqual(input.dismissedSuggestions)
    expect(config.projectName).toBe('Example project')
    expect(config.format).toBe(CONFIG_FORMAT)
    expect(config.formatVersion).toBe(1)
  })

  it('writes readable JSON with format first', () => {
    const json = strFromU8(entries['config.json'])
    expect(json.startsWith('{\n  "format": "trail-counter-analysis-project",\n  "formatVersion": 1,')).toBe(true)
    expect(json.endsWith('}\n')).toBe(true)
  })
})

describe('buildProjectZip: config details', () => {
  it('preserves unknown top-level keys and unknown keys of existing file entries', () => {
    const f = file('a.TXT', TEXT_A)
    const input = cfg({
      futureSetting: { nested: [1, 2, 3] },
      files: [{ path: 'old/a.TXT', originalName: 'a.TXT', sha256: f.sha256, size: 1, addedAt: '2020-01-01T00:00:00', note: 'kept' } as never],
    })
    const { zip, config } = buildProjectZip([f], input, OPTS)
    expect(config.futureSetting).toEqual({ nested: [1, 2, 3] })
    expect(config.files[0]).toEqual({ path: 'data/a.TXT', originalName: 'a.TXT', sha256: f.sha256, size: TEXT_A.length, addedAt: f.addedAt, note: 'kept' })
    expect(JSON.parse(strFromU8(unzipSync(zip)['config.json'])).futureSetting).toEqual({ nested: [1, 2, 3] })
  })

  it('drops config.files entries for files no longer supplied', () => {
    const input = cfg({ files: [{ path: 'data/gone.TXT', originalName: 'gone.TXT', sha256: 'f'.repeat(64), size: 10, addedAt: '2020-01-01T00:00:00' }] })
    const { config } = buildProjectZip([file('a.TXT', TEXT_A)], input, OPTS)
    expect(config.files.map((e) => e.path)).toEqual(['data/a.TXT'])
  })

  it('stores identical files (same sha256) once', () => {
    const a = file('a.TXT', TEXT_A)
    const again = { ...a, name: 'a copy.TXT' }
    const { zip, config } = buildProjectZip([a, again], cfg(), OPTS)
    expect(config.files.map((e) => e.path)).toEqual(['data/a.TXT'])
    expect(Object.keys(unzipSync(zip)).filter((k) => k.startsWith('data/'))).toEqual(['data/a.TXT'])
  })

  it('handles an empty project', () => {
    const { zip, config } = buildProjectZip([], cfg(), { ...OPTS, counterNames: [] })
    expect(config.files).toEqual([])
    expect(config.knownCounterNames).toEqual([])
    expect(Object.keys(unzipSync(zip)).sort()).toEqual(['README.txt', 'config.json'])
  })
})

describe('buildProjectZip: file names', () => {
  it('adds " (2)", " (3)" before the extension on collisions, case-insensitively', () => {
    const files = [
      file('x.TXT', 'one'),
      file('x.TXT', 'two'),
      file('X.txt', 'three'),
      file('noext', 'four'),
      file('noext', 'five'),
      file('x (2).TXT', 'six'),
    ]
    const { zip, config } = buildProjectZip(files, cfg(), OPTS)
    expect(config.files.map((e) => e.path)).toEqual([
      'data/x.TXT',
      'data/x (2).TXT',
      'data/X (3).txt',
      'data/noext',
      'data/noext (2)',
      'data/x (2) (2).TXT',
    ])
    expect(config.files.map((e) => e.originalName)).toEqual(['x.TXT', 'x.TXT', 'X.txt', 'noext', 'noext', 'x (2).TXT'])
    const entries = unzipSync(zip)
    config.files.forEach((e, i) => expect(entries[e.path]).toEqual(files[i].bytes))
  })

  it('keeps unusual but valid names exactly (double spaces, accents)', () => {
    const files = [file('Shuttle  250101-120000.TXT', 'a'), file('Café Trail.TXT', 'b')]
    const { zip, config } = buildProjectZip(files, cfg(), OPTS)
    expect(config.files.map((e) => e.path)).toEqual(['data/Shuttle  250101-120000.TXT', 'data/Café Trail.TXT'])
    const entries = unzipSync(zip)
    expect(entries['data/Café Trail.TXT']).toEqual(files[1].bytes)
  })

  it('uses only the base name and replaces characters that folders cannot hold', () => {
    expect(safeFileName('folder/sub/a.TXT')).toBe('a.TXT')
    expect(safeFileName('C:\\Users\\x\\b.TXT')).toBe('b.TXT')
    expect(safeFileName('a:b?.TXT')).toBe('a_b_.TXT')
    expect(safeFileName('..')).toBe('file')
    expect(safeFileName('')).toBe('file')
    const { config } = buildProjectZip([file('downloads/site a.TXT', 'z')], cfg(), OPTS)
    expect(config.files[0]).toMatchObject({ path: 'data/site a.TXT', originalName: 'site a.TXT' })
  })

  it('uniqueFileName tracks taken names', () => {
    const taken = new Set<string>()
    expect(uniqueFileName('a.txt', taken)).toBe('a.txt')
    expect(uniqueFileName('A.TXT', taken)).toBe('A (2).TXT')
    expect(uniqueFileName('a.txt', taken)).toBe('a (3).txt')
    expect(uniqueFileName('.hidden', taken)).toBe('.hidden')
    expect(uniqueFileName('.hidden', taken)).toBe('.hidden (2)')
  })
})

describe('buildProjectZip: README.txt', () => {
  const files = [file('ShuttleFile 250101.TXT', TEXT_A)]
  const { zip } = buildProjectZip(files, cfg(), OPTS)
  const readme = strFromU8(unzipSync(zip)['README.txt'])

  it('explains how to restore, including the unzipped-folder case', () => {
    expect(readme).toContain('Drop this zip file onto the page')
    expect(readme).toContain('drop the whole unzipped folder')
    expect(readme).toContain('Example project')
    expect(readme).toContain('2026-12-06 10:15')
  })

  it('lists the files with sizes and SHA-256', () => {
    expect(readme).toContain('data/ShuttleFile 250101.TXT')
    expect(readme).toContain(`${TEXT_A.length} bytes, SHA-256 ${files[0].sha256}`)
    expect(readme).toContain('config.json')
  })

  it('includes the disclaimer, and names the manufacturer only inside it', () => {
    expect(readme.split(DISCLAIMER)).toHaveLength(2) // exactly once
    // The manufacturer's mark (taken from the disclaimer itself) appears nowhere else.
    const mark = /supported by (\S+)/.exec(DISCLAIMER)?.[1] ?? ''
    expect(mark.length).toBeGreaterThan(0)
    expect(readme.replace(DISCLAIMER, '')).not.toContain(mark)
    expect(readme).not.toMatch(/https?:|www\./i)
  })

  it('uses CRLF line endings for plain-text editors', () => {
    expect(readme).toContain('\r\n')
    expect(readme.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
  })

  it('formats large sizes with thousands separators', () => {
    const big = new Uint8Array(174_521).fill(0x41)
    const r = strFromU8(unzipSync(buildProjectZip([{ name: 'big.TXT', bytes: big, sha256: sha(big), addedAt: 'x' }], cfg(), OPTS).zip)['README.txt'])
    expect(r).toContain('174,521 bytes')
  })
})

describe('buildProjectZip: determinism', () => {
  it('gives identical bytes for identical inputs', () => {
    const files = [file('a.TXT', TEXT_A)]
    expect(buildProjectZip(files, cfg(), OPTS).zip).toEqual(buildProjectZip(files, cfg(), OPTS).zip)
  })

  it('stamps entries with savedAt as a DOS date/time in every time zone', () => {
    // 2026-12-06 10:15:30 -> time (10 << 11) | (15 << 5) | (30 >> 1) = 20975; date ((2026 − 1980) << 9) | (12 << 5) | 6 = 23942.
    const { zip } = buildProjectZip([file('a.TXT', TEXT_A)], cfg(), OPTS)
    expect(zip[0]).toBe(0x50)
    expect(zip[1]).toBe(0x4b)
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    expect(view.getUint16(10, true)).toBe(20975)
    expect(view.getUint16(12, true)).toBe(23942)
  })

  it('falls back to 1980-01-01 for an unusable savedAt', () => {
    const { zip, config } = buildProjectZip([], cfg(), { ...OPTS, savedAt: 'garbage' })
    expect(config.savedAt).toBe('garbage')
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
    expect(view.getUint16(10, true)).toBe(0)
    expect(view.getUint16(12, true)).toBe((0 << 9) | (1 << 5) | 1)
  })
})

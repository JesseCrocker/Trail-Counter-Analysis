import { describe, expect, it } from 'vitest'
import {
  DEFAULT_PROJECT_NAME,
  SEASON_PRESETS,
  defaultConfig,
  isDefaultConfig,
  seasonErrors,
  validateConfig,
  type ValidateResult,
} from '../../src/lib/config'
import { CONFIG_FORMAT, type ProjectConfig, type SeasonConfig } from '../../src/lib/types'
import { rng } from './process-fixtures'

const base = { format: CONFIG_FORMAT, formatVersion: 1 }

function ok(r: ValidateResult): { config: ProjectConfig; warnings: string[] } {
  if (!r.ok) throw new Error(`expected ok, got errors: ${r.errors.join(' | ')}`)
  return r
}
function bad(r: ValidateResult): string[] {
  if (r.ok) throw new Error('expected a validation error')
  return r.errors
}

describe('defaultConfig / isDefaultConfig', () => {
  it('has the documented defaults', () => {
    const c = defaultConfig()
    expect(c).toEqual({
      format: 'trail-counter-analysis-project',
      formatVersion: 1,
      projectName: 'Trail counts',
      files: [],
      knownCounterNames: [],
      siteAliases: {},
      sites: {},
      exclusions: [],
      season: { preset: 'calendar', startMonth: 1, startDay: 1, endMonth: 12, endDay: 31, weekStart: 'season' },
      dismissedSuggestions: [],
    })
    expect(DEFAULT_PROJECT_NAME).toBe('Trail counts')
  })

  it('returns a fresh object each time', () => {
    const a = defaultConfig()
    a.siteAliases.X = 'Y'
    a.season.startMonth = 5
    expect(defaultConfig().siteAliases).toEqual({})
    expect(defaultConfig().season.startMonth).toBe(1)
  })

  it('is default for a fresh config and ignores files / knownCounterNames / metadata', () => {
    const c = defaultConfig()
    expect(isDefaultConfig(c)).toBe(true)
    c.files = [{ path: 'data/a.TXT', originalName: 'a.TXT', sha256: 'ab', size: 1, addedAt: '' }]
    c.knownCounterNames = ['Example Trail']
    c.savedAt = '2026-01-01T00:00:00'
    expect(isDefaultConfig(c)).toBe(true)
  })

  it('treats identity aliases and default-valued site entries as default', () => {
    const c = defaultConfig()
    c.siteAliases = { 'Example Trail': 'Example Trail' }
    c.sites = { 'Example Trail': { halve: false, includeInAll: true, deviceOverlap: 'one', notes: '' } }
    expect(isDefaultConfig(c)).toBe(true)
  })

  it.each<[string, (c: ProjectConfig) => void]>([
    ['project name', (c) => (c.projectName = 'Valley counts')],
    ['alias', (c) => (c.siteAliases = { 'Exmple Trail': 'Example Trail' })],
    ['halve', (c) => (c.sites = { A: { halve: true, includeInAll: true, deviceOverlap: 'one' } })],
    ['includeInAll', (c) => (c.sites = { A: { halve: false, includeInAll: false, deviceOverlap: 'one' } })],
    ['overlap', (c) => (c.sites = { A: { halve: false, includeInAll: true, deviceOverlap: 'sum' } })],
    ['notes', (c) => (c.sites = { A: { halve: false, includeInAll: true, deviceOverlap: 'one', notes: 'gate' } })],
    ['exclusion', (c) => (c.exclusions = [{ id: 'ex_1', appliesTo: { kind: 'all' }, start: '2025-01-01T00:00', end: '2025-01-02T00:00' }])],
    ['season preset', (c) => (c.season = { ...c.season, preset: 'winter', ...SEASON_PRESETS.winter })],
    ['week start', (c) => (c.season = { ...c.season, weekStart: 'iso' })],
    ['custom preset with calendar dates', (c) => (c.season = { ...c.season, preset: 'custom' })],
    ['dismissal', (c) => (c.dismissedSuggestions = ['merge:A|B'])],
  ])('is not default after changing %s', (_label, change) => {
    const c = defaultConfig()
    change(c)
    expect(isDefaultConfig(c)).toBe(false)
  })
})

describe('validateConfig: top-level rejection', () => {
  it.each([null, undefined, 42, true, [], [base]])('rejects non-object input %j', (input) => {
    expect(bad(validateConfig(input))[0]).toMatch(/project settings/)
  })

  it('rejects text that is not JSON', () => {
    expect(bad(validateConfig('{not json'))[0]).toMatch(/not valid JSON/)
  })

  it('parses a JSON string', () => {
    const { config } = ok(validateConfig(JSON.stringify({ ...base, projectName: 'Valley counts' })))
    expect(config.projectName).toBe('Valley counts')
  })

  it.each([{ formatVersion: 1 }, { format: 'something-else', formatVersion: 1 }, { format: 'TRAIL-COUNTER-ANALYSIS-PROJECT', formatVersion: 1 }])(
    'rejects a missing or wrong format %j',
    (input) => {
      expect(bad(validateConfig(input))[0]).toMatch(/not a Trail Counter Analysis project/)
    },
  )

  it('rejects a future format version with a plain explanation', () => {
    const errors = bad(validateConfig({ format: CONFIG_FORMAT, formatVersion: 2 }))
    expect(errors[0]).toMatch(/newer version/)
    expect(errors[0]).toMatch(/2/)
  })

  it.each([0, -1, 1.5, '1', null, {}])('rejects an invalid format version %j', (v) => {
    expect(bad(validateConfig({ format: CONFIG_FORMAT, formatVersion: v }))[0]).toMatch(/invalid format version/)
  })

  it('reads a missing format version as 1 with a warning', () => {
    const { config, warnings } = ok(validateConfig({ format: CONFIG_FORMAT }))
    expect(config.formatVersion).toBe(1)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/version 1/)
  })
})

describe('validateConfig: defaults and preservation', () => {
  it('fills every default from a minimal config, with no warnings', () => {
    const { config, warnings } = ok(validateConfig(base))
    expect(warnings).toEqual([])
    expect(config).toEqual(defaultConfig())
  })

  it('round-trips a full valid config unchanged', () => {
    const full: ProjectConfig = {
      format: CONFIG_FORMAT,
      formatVersion: 1,
      projectName: 'Valley counts',
      savedAt: '2026-12-06T10:15:00',
      appVersion: '0.1.0',
      files: [{ path: 'data/a.TXT', originalName: 'a.TXT', sha256: 'abcdef', size: 1234, addedAt: '2026-12-06T10:00:00' }],
      knownCounterNames: ['Example Trail', 'Ridge'],
      siteAliases: { 'Exmple Trail': 'Example Trail' },
      sites: { 'Example Trail': { halve: true, includeInAll: false, deviceOverlap: 'sum', notes: 'Out and back' } },
      exclusions: [
        { id: 'ex_1a2b3c', appliesTo: { kind: 'site', name: 'Example Trail' }, start: '2025-02-01T00:00', end: '2025-02-04T00:00', reason: 'Counter knocked over', source: 'manual' },
        { id: 'ex_2', appliesTo: { kind: 'counter', name: 'Ridge' }, start: '2025-03-01T05:00', end: '2025-03-01T09:00', source: 'suggestion' },
        { id: 'ex_3', appliesTo: { kind: 'all' }, start: '2025-04-01T00:00', end: '2025-04-02T00:00' },
      ],
      season: { preset: 'winter', startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'iso' },
      dismissedSuggestions: ['merge:Ridge|Ridge Trail', 'anomaly:Example Trail:high-day:2025-02-27T00:00'],
    }
    const { config, warnings } = ok(validateConfig(JSON.parse(JSON.stringify(full))))
    expect(warnings).toEqual([])
    expect(config).toEqual(full)
  })

  it('preserves unknown top-level keys as a deep copy', () => {
    const input = { ...base, futureThing: { nested: [1, 2, { a: 'b' }] }, note: 'hello' }
    const { config } = ok(validateConfig(input))
    expect(config.futureThing).toEqual({ nested: [1, 2, { a: 'b' }] })
    expect(config.note).toBe('hello')
    ;(input.futureThing.nested[2] as { a: string }).a = 'changed'
    expect(config.futureThing).toEqual({ nested: [1, 2, { a: 'b' }] })
    expect(JSON.parse(JSON.stringify(config)).futureThing).toEqual({ nested: [1, 2, { a: 'b' }] })
  })

  it('does not mutate its input', () => {
    const input = { ...base, siteAliases: { '  Exmple   Trail ': 'Example Trail' }, exclusions: [{ appliesTo: { kind: 'all' }, start: 'x', end: 'y' }] }
    const snapshot = JSON.stringify(input)
    validateConfig(input)
    expect(JSON.stringify(input)).toBe(snapshot)
  })

  it('trims the project name and replaces an empty one with a warning', () => {
    expect(ok(validateConfig({ ...base, projectName: '  Valley counts  ' })).config.projectName).toBe('Valley counts')
    const r = ok(validateConfig({ ...base, projectName: '   ' }))
    expect(r.config.projectName).toBe(DEFAULT_PROJECT_NAME)
    expect(r.warnings).toHaveLength(1)
    expect(ok(validateConfig({ ...base, projectName: 7 })).config.projectName).toBe(DEFAULT_PROJECT_NAME)
  })

  it('drops non-string savedAt / appVersion silently', () => {
    const { config, warnings } = ok(validateConfig({ ...base, savedAt: 5, appVersion: null }))
    expect('savedAt' in config).toBe(false)
    expect('appVersion' in config).toBe(false)
    expect(warnings).toEqual([])
  })

  it('cleans file entries and drops entries without a path', () => {
    const { config, warnings } = ok(
      validateConfig({
        ...base,
        files: [
          { path: 'data/sub/b.TXT', sha256: ' ABCDEF ', size: -5 },
          { originalName: 'no-path.TXT' },
          'junk',
          { path: 'data/c.TXT', originalName: 'c.TXT', sha256: 'ff', size: 10, addedAt: '2026-01-01T00:00:00', extra: 1 },
        ],
      }),
    )
    expect(config.files).toEqual([
      { path: 'data/sub/b.TXT', originalName: 'b.TXT', sha256: 'abcdef', size: 0, addedAt: '' },
      { path: 'data/c.TXT', originalName: 'c.TXT', sha256: 'ff', size: 10, addedAt: '2026-01-01T00:00:00' },
    ])
    expect(warnings).toHaveLength(2)
  })

  it('normalises and de-duplicates knownCounterNames and dismissedSuggestions', () => {
    const { config, warnings } = ok(
      validateConfig({
        ...base,
        knownCounterNames: [' Example   Trail', 'Example Trail', 'Ridge', 3, ''],
        dismissedSuggestions: ['merge:A|B', 'merge:A|B', null, 'anomaly:X:high-day:2025-01-01T00:00'],
      }),
    )
    expect(config.knownCounterNames).toEqual(['Example Trail', 'Ridge'])
    expect(config.dismissedSuggestions).toEqual(['merge:A|B', 'anomaly:X:high-day:2025-01-01T00:00'])
    expect(warnings).toHaveLength(2)
  })

  it('replaces wrongly typed collections with defaults and warns', () => {
    const { config, warnings } = ok(
      validateConfig({ ...base, files: 'x', knownCounterNames: {}, siteAliases: [], sites: 3, exclusions: {}, season: 'winter', dismissedSuggestions: 1 }),
    )
    expect(config).toEqual(defaultConfig())
    expect(warnings).toHaveLength(7)
  })

  it('is protected against "__proto__" keys', () => {
    const input = JSON.parse(
      `{"format":"${CONFIG_FORMAT}","formatVersion":1,"__proto__":{"polluted":true},` +
        `"siteAliases":{"__proto__":"Example Trail"},"sites":{"__proto__":{"halve":true}}}`,
    )
    const { config } = ok(validateConfig(input))
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.getPrototypeOf(config)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(config.sites)).toBe(Object.prototype)
    expect(Object.prototype.hasOwnProperty.call(config.siteAliases, '__proto__')).toBe(true)
    expect(Object.prototype.hasOwnProperty.call(config.sites, '__proto__')).toBe(true)
    expect(config.sites['__proto__']).toEqual({ halve: true, includeInAll: true, deviceOverlap: 'one' })
  })
})

describe('validateConfig: aliases', () => {
  it('normalises keys and values, drops identity aliases', () => {
    const { config, warnings } = ok(
      validateConfig({ ...base, siteAliases: { '  Exmple   Trail ': ' Example  Trail', 'Ridge ': 'Ridge', '\tRidge\tLoop': 'Ridge  Loop' } }),
    )
    expect(config.siteAliases).toEqual({ 'Exmple Trail': 'Example Trail' })
    expect(warnings).toEqual([])
  })

  it('drops unreadable aliases with a warning', () => {
    const { config, warnings } = ok(validateConfig({ ...base, siteAliases: { A: 5, B: '  ', '   ': 'C', D: 'E' } }))
    expect(config.siteAliases).toEqual({ D: 'E' })
    expect(warnings).toHaveLength(3)
  })

  it('keeps the first of two keys that normalise to the same raw name', () => {
    const { config, warnings } = ok(validateConfig({ ...base, siteAliases: { 'Old  Gate': 'North', 'Old Gate': 'South', 'Old Gate ': 'North' } }))
    expect(config.siteAliases).toEqual({ 'Old Gate': 'North' })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/two sites/)
  })

  it('collapses chains to final targets', () => {
    const { config, warnings } = ok(validateConfig({ ...base, siteAliases: { A: 'B', B: 'C', C: 'D', X: 'C' } }))
    expect(config.siteAliases).toEqual({ A: 'D', B: 'D', C: 'D', X: 'D' })
    expect(warnings).toHaveLength(3) // A, B and X were redirected
  })

  it('breaks a two-name loop: both go to the alphabetically first name', () => {
    const { config, warnings } = ok(validateConfig({ ...base, siteAliases: { 'Ridge Loop': 'Ridge', Ridge: 'Ridge Loop' } }))
    expect(config.siteAliases).toEqual({ 'Ridge Loop': 'Ridge' })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/loop/)
  })

  it('breaks a longer loop with a tail leading into it', () => {
    const { config, warnings } = ok(validateConfig({ ...base, siteAliases: { C: 'A', A: 'B', B: 'C', Tail: 'B', Other: 'Z' } }))
    expect(config.siteAliases).toEqual({ B: 'A', C: 'A', Tail: 'A', Other: 'Z' })
    expect(warnings.filter((w) => /loop/.test(w))).toHaveLength(1)
  })

  it('resolves long chains and loops in linear time, with a bounded number of warnings', () => {
    // A crafted project file: a 40,000-name chain c0 → c1 → … → c40000 and a 20,000-name loop. Resolving each name
    // by walking its whole chain would be quadratic (tens of seconds); every name must still reach its final site.
    const N = 40_000
    const aliases: Record<string, string> = {}
    for (let i = 0; i < N; i++) aliases[`c${i}`] = `c${i + 1}`
    const L = 20_000
    for (let i = 0; i < L; i++) aliases[`l${i}`] = `l${(i + 1) % L}`
    aliases.Tail = 'l7'
    const t0 = performance.now()
    const { config, warnings } = ok(validateConfig({ ...base, siteAliases: aliases }))
    expect(performance.now() - t0).toBeLessThan(3000)
    expect(config.siteAliases.c0).toBe(`c${N}`)
    expect(config.siteAliases[`c${N - 1}`]).toBe(`c${N}`)
    expect(config.siteAliases.Tail).toBe('l0')
    expect(config.siteAliases.l19999).toBe('l0')
    expect(Object.prototype.hasOwnProperty.call(config.siteAliases, 'l0')).toBe(false)
    expect(Object.keys(config.siteAliases)).toHaveLength(N + L)
    // 20 individual chain warnings, one summary line, one loop warning (with a shortened member list).
    expect(warnings.length).toBe(22)
    expect(warnings.filter((w) => /more counters were assigned/.test(w))).toHaveLength(1)
    const loop = warnings.filter((w) => /loop/.test(w))
    expect(loop).toHaveLength(1)
    expect(loop[0]).toContain(`and ${L - 10} more`)
  })

  it('dedupes long string lists in linear time', () => {
    const list = Array.from({ length: 200_000 }, (_, i) => `anomaly:Ridge:spike-hour:2025-01-01T${String(i % 24).padStart(2, '0')}:00#${i % 50_000}`)
    const t0 = performance.now()
    const { config } = ok(validateConfig({ ...base, dismissedSuggestions: list }))
    expect(performance.now() - t0).toBeLessThan(3000)
    expect(config.dismissedSuggestions).toHaveLength(new Set(list).size)
    expect(config.dismissedSuggestions[0]).toBe(list[0])
  })

  it('every alias value is a final name after validation', () => {
    const { config } = ok(validateConfig({ ...base, siteAliases: { a1: 'a2', a2: 'a3', a3: 'a1', b1: 'b2', b2: 'b2', c: 'a2' } }))
    for (const [k, v] of Object.entries(config.siteAliases)) {
      expect(v).not.toBe(k)
      expect(Object.prototype.hasOwnProperty.call(config.siteAliases, v)).toBe(false)
    }
  })
})

describe('validateConfig: sites', () => {
  it('fills missing fields and resets wrong types with warnings', () => {
    const { config, warnings } = ok(
      validateConfig({
        ...base,
        sites: {
          ' Example  Trail ': { halve: true },
          Ridge: { halve: 'yes', includeInAll: 0, deviceOverlap: 'both', notes: 5, extra: 1 },
          Broken: 'nope',
        },
      }),
    )
    expect(config.sites).toEqual({
      'Example Trail': { halve: true, includeInAll: true, deviceOverlap: 'one' },
      Ridge: { halve: false, includeInAll: true, deviceOverlap: 'one' },
    })
    expect(warnings).toHaveLength(4)
  })
})

describe('validateConfig: season', () => {
  const season = (s: Record<string, unknown>) => ok(validateConfig({ ...base, season: s }))

  it('accepts Feb 29 as a boundary', () => {
    const r = season({ preset: 'custom', startMonth: 2, startDay: 29, endMonth: 6, endDay: 30, weekStart: 'season' })
    expect(r.warnings).toEqual([])
    expect(r.config.season).toEqual({ preset: 'custom', startMonth: 2, startDay: 29, endMonth: 6, endDay: 30, weekStart: 'season' })
  })

  it('rejects Apr 31 and falls back to the calendar year with a warning', () => {
    const r = season({ preset: 'custom', startMonth: 4, startDay: 31, endMonth: 9, endDay: 30, weekStart: 'iso' })
    expect(r.config.season).toEqual({ preset: 'calendar', startMonth: 1, startDay: 1, endMonth: 12, endDay: 31, weekStart: 'iso' })
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings[0]).toMatch(/April has only 30 days/)
  })

  it('fills missing dates from the preset', () => {
    expect(season({ preset: 'winter' }).config.season).toEqual({ preset: 'winter', ...SEASON_PRESETS.winter, weekStart: 'season' })
    expect(season({ preset: 'summer', weekStart: 'iso' }).config.season).toEqual({ preset: 'summer', ...SEASON_PRESETS.summer, weekStart: 'iso' })
  })

  it('turns a preset whose dates were edited into a custom season', () => {
    const r = season({ preset: 'winter', startMonth: 10, startDay: 15, endMonth: 5, endDay: 31 })
    expect(r.config.season).toEqual({ preset: 'custom', startMonth: 10, startDay: 15, endMonth: 5, endDay: 31, weekStart: 'season' })
    expect(r.warnings).toHaveLength(1)
  })

  it('treats an unknown preset with dates as custom', () => {
    const r = season({ preset: 'ski', startMonth: 12, startDay: 1, endMonth: 3, endDay: 31 })
    expect(r.config.season.preset).toBe('custom')
    expect(r.config.season.startMonth).toBe(12)
    expect(r.warnings).toHaveLength(1)
  })

  it('resets an invalid week numbering', () => {
    const r = season({ preset: 'calendar', weekStart: 'sunday' })
    expect(r.config.season.weekStart).toBe('season')
    expect(r.warnings).toHaveLength(1)
  })

  it.each([
    { startMonth: 13, startDay: 1, endMonth: 5, endDay: 31 },
    { startMonth: 2, startDay: 30, endMonth: 5, endDay: 31 },
    { startMonth: 11, startDay: 0, endMonth: 5, endDay: 31 },
    { startMonth: 11, startDay: 1, endMonth: 5, endDay: 1.5 },
    { startMonth: '11', startDay: 1, endMonth: 5, endDay: 31 },
  ])('falls back to the default season for invalid dates %j', (dates) => {
    const r = season({ preset: 'custom', ...dates })
    expect(r.config.season).toEqual(defaultConfig().season)
    expect(r.warnings).toHaveLength(1)
  })
})

describe('seasonErrors', () => {
  const s = (o: Partial<SeasonConfig>): SeasonConfig => ({ preset: 'custom', startMonth: 1, startDay: 1, endMonth: 12, endDay: 31, weekStart: 'season', ...o })
  it('accepts valid windows including Feb 29 at either end and New-Year spans', () => {
    expect(seasonErrors(s({}))).toEqual([])
    expect(seasonErrors(s({ startMonth: 2, startDay: 29 }))).toEqual([])
    expect(seasonErrors(s({ endMonth: 2, endDay: 29 }))).toEqual([])
    expect(seasonErrors(s({ startMonth: 11, startDay: 1, endMonth: 5, endDay: 31 }))).toEqual([])
    expect(seasonErrors(s({ startMonth: 4, startDay: 30 }))).toEqual([])
    expect(seasonErrors(s({ startMonth: 6, startDay: 15, endMonth: 6, endDay: 15 }))).toEqual([])
  })
  it('rejects impossible days with a plain message', () => {
    expect(seasonErrors(s({ startMonth: 4, startDay: 31 }))).toEqual(["April has only 30 days, so the season can't start on April 31."])
    expect(seasonErrors(s({ endMonth: 2, endDay: 30 }))).toEqual(["February has only 29 days, so the season can't end on February 30."])
    expect(seasonErrors(s({ endMonth: 11, endDay: 31 }))).toHaveLength(1)
  })
  it('rejects bad months, days, presets and week numbering', () => {
    expect(seasonErrors(s({ startMonth: 0 }))).toHaveLength(1)
    expect(seasonErrors(s({ endMonth: 13 }))).toHaveLength(1)
    expect(seasonErrors(s({ startDay: 0 }))).toHaveLength(1)
    expect(seasonErrors(s({ startDay: 2.5 }))).toHaveLength(1)
    expect(seasonErrors(s({ preset: 'ski' as never }))).toHaveLength(1)
    expect(seasonErrors(s({ weekStart: 'sunday' as never }))).toHaveLength(1)
    expect(seasonErrors(null as never)).toHaveLength(1)
  })
})

describe('validateConfig: exclusions', () => {
  const ex = (o: Record<string, unknown>) => ({ id: 'ex_a', appliesTo: { kind: 'all' }, start: '2025-02-01T00:00', end: '2025-02-02T00:00', ...o })

  it('keeps valid exclusions of each kind, normalising names', () => {
    const { config, warnings } = ok(
      validateConfig({
        ...base,
        exclusions: [
          ex({ id: 'a' }),
          ex({ id: 'b', appliesTo: { kind: 'site', name: ' Example   Trail ' } }),
          ex({ id: 'c', appliesTo: { kind: 'counter', name: 'Ridge' }, reason: 'Vandalised', source: 'suggestion' }),
        ],
      }),
    )
    expect(warnings).toEqual([])
    expect(config.exclusions.map((e) => e.appliesTo)).toEqual([{ kind: 'all' }, { kind: 'site', name: 'Example Trail' }, { kind: 'counter', name: 'Ridge' }])
    expect(config.exclusions[2]).toMatchObject({ reason: 'Vandalised', source: 'suggestion' })
  })

  it.each([
    ['non-whole-hour start', { start: '2025-02-01T00:30' }],
    ['date-only start', { start: '2025-02-01' }],
    ['impossible date', { end: '2025-02-30T00:00' }],
    ['hour 24', { end: '2025-02-01T24:00' }],
    ['seconds', { start: '2025-02-01T00:00:00' }],
    ['space separator', { start: '2025-02-01 00:00' }],
    ['number', { start: 1738368000000 }],
    ['ancient year', { start: '0099-01-01T00:00' }],
    ['end equals start', { end: '2025-02-01T00:00' }],
    ['end before start', { start: '2025-02-03T00:00' }],
    ['no target', { appliesTo: undefined }],
    ['unknown target kind', { appliesTo: { kind: 'region', name: 'North' } }],
    ['site target without name', { appliesTo: { kind: 'site' } }],
    ['counter target with blank name', { appliesTo: { kind: 'counter', name: '   ' } }],
  ])('drops an exclusion with %s but keeps the rest of the config', (_label, change) => {
    const { config, warnings } = ok(
      validateConfig({ ...base, projectName: 'Valley counts', exclusions: [ex({ id: 'good1' }), ex({ id: 'bad', ...change }), ex({ id: 'good2' })] }),
    )
    expect(config.projectName).toBe('Valley counts')
    expect(config.exclusions.map((e) => e.id)).toEqual(['good1', 'good2'])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/^Excluded range 2 /)
  })

  it('names the reason in the warning to help the user find it', () => {
    const { warnings } = ok(validateConfig({ ...base, exclusions: [ex({ reason: 'Counter knocked over', end: '2025-01-01T00:00' })] }))
    expect(warnings[0]).toMatch(/"Counter knocked over"/)
  })

  it('drops non-object entries', () => {
    const { config, warnings } = ok(validateConfig({ ...base, exclusions: ['x', 5, null, ex({})] }))
    expect(config.exclusions).toHaveLength(1)
    expect(warnings).toHaveLength(3)
  })

  it('generates missing ids and makes duplicate ids unique', () => {
    const { config } = ok(validateConfig({ ...base, exclusions: [ex({ id: undefined }), ex({ id: 'dup' }), ex({ id: 'dup' }), ex({ id: '  ' })] }))
    const ids = config.exclusions.map((e) => e.id)
    expect(ids[1]).toBe('dup')
    expect(new Set(ids).size).toBe(4)
    expect(ids[0]).toMatch(/^ex_[a-z0-9]{6}$/)
    expect(ids[2]).toMatch(/^ex_[a-z0-9]{6}$/)
  })

  it('drops an unknown source but keeps the exclusion', () => {
    const { config } = ok(validateConfig({ ...base, exclusions: [ex({ source: 'robot', reason: 5 })] }))
    expect(config.exclusions[0]).toEqual({ id: 'ex_a', appliesTo: { kind: 'all' }, start: '2025-02-01T00:00', end: '2025-02-02T00:00' })
  })
})

describe('validateConfig: robustness', () => {
  const garbage: unknown[] = [null, undefined, 0, -1, 1e308, NaN, '', 'x', true, [], [1, 'a'], {}, { a: 1 }, [[[]]], { kind: 'all' }]

  it('never throws and always yields a self-consistent config for arbitrary field values', () => {
    const r = rng(12345)
    const pick = () => garbage[Math.floor(r() * garbage.length)]
    const keys = ['projectName', 'savedAt', 'appVersion', 'files', 'knownCounterNames', 'siteAliases', 'sites', 'exclusions', 'season', 'dismissedSuggestions']
    for (let i = 0; i < 500; i++) {
      const input: Record<string, unknown> = { ...base }
      for (const k of keys) if (r() < 0.7) input[k] = pick()
      if (r() < 0.3) input.season = { preset: pick(), startMonth: pick(), startDay: pick(), endMonth: pick(), endDay: pick(), weekStart: pick() }
      if (r() < 0.3) input.exclusions = [{ id: pick(), appliesTo: pick(), start: pick(), end: pick(), reason: pick(), source: pick() }]
      if (r() < 0.3) input.siteAliases = { [String(pick())]: pick(), b: 'c', c: 'b' }
      const res = validateConfig(input)
      expect(res.ok).toBe(true)
      if (!res.ok) continue
      // Idempotent: a validated config validates again unchanged, without warnings.
      const again = ok(validateConfig(JSON.parse(JSON.stringify(res.config))))
      expect(again.warnings).toEqual([])
      expect(again.config).toEqual(JSON.parse(JSON.stringify(res.config)))
    }
  })
})

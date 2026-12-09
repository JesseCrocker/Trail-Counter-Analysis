import { describe, expect, it } from 'vitest'
import {
  addExclusion,
  assignCounter,
  combineSites,
  defaultConfig,
  dismissSuggestion,
  exclusionFromDays,
  exclusionFromMs,
  exclusionRangeMs,
  newId,
  parseWholeHour,
  removeExclusion,
  renameSite,
  resolveAlias,
  separateCounter,
  setSeason,
  setSiteSettings,
  siteOf,
  siteSettings,
  undismissSuggestions,
  updateExclusion,
  validateConfig,
} from '../../src/lib/config'
import { suggestExclusions } from '../../src/lib/suggest'
import { HOUR_MS, type Bin, type Exclusion, type ProcessedData, type ProjectConfig } from '../../src/lib/types'
import { cfg, rng, t } from './process-fixtures'

const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/** Freeze deeply so any mutation of an input throws in strict mode. */
function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    Object.freeze(o)
    for (const v of Object.values(o)) deepFreeze(v)
  }
  return o
}

function expectAliasInvariant(c: ProjectConfig) {
  for (const [k, v] of Object.entries(c.siteAliases)) {
    expect(v, `alias ${k}`).not.toBe(k)
    expect(hasOwn(c.siteAliases, v), `alias value ${v} must be final`).toBe(false)
  }
}

const ex = (id: string, appliesTo: Exclusion['appliesTo'], extra: Partial<Exclusion> = {}): Exclusion => ({
  id,
  appliesTo,
  start: '2025-02-01T00:00',
  end: '2025-02-04T00:00',
  ...extra,
})

describe('siteOf / resolveAlias', () => {
  it('normalises the lookup and defaults to identity', () => {
    const c = cfg({ siteAliases: { 'Exmple Trail': 'Example Trail' } })
    expect(siteOf(c, '  Exmple    Trail ')).toBe('Example Trail')
    expect(siteOf(c, 'Example Trail')).toBe('Example Trail')
    expect(siteOf(c, ' Ridge  Loop ')).toBe('Ridge Loop')
  })

  it('does not confuse names with Object.prototype members', () => {
    const c = cfg()
    expect(siteOf(c, 'constructor')).toBe('constructor')
    expect(siteOf(c, 'toString')).toBe('toString')
    expect(siteOf(c, '__proto__')).toBe('__proto__')
  })

  it('follows chains and breaks loops exactly as validateConfig repairs them', () => {
    const aliases = { A: 'B', B: 'C', 'Ridge Loop': 'Ridge', Ridge: 'Ridge Loop', Tail: 'Ridge' }
    expect(resolveAlias(aliases, 'A')).toBe('C')
    expect(resolveAlias(aliases, 'B')).toBe('C')
    expect(resolveAlias(aliases, 'C')).toBe('C')
    expect(resolveAlias(aliases, 'Ridge')).toBe('Ridge')
    expect(resolveAlias(aliases, 'Ridge Loop')).toBe('Ridge')
    expect(resolveAlias(aliases, 'Tail')).toBe('Ridge')
    const v = validateConfig({ ...cfg(), siteAliases: aliases })
    if (!v.ok) throw new Error('unexpected')
    for (const name of ['A', 'B', 'C', 'Ridge', 'Ridge Loop', 'Tail']) expect(siteOf(v.config, name)).toBe(resolveAlias(aliases, name))
  })
})

describe('siteSettings / setSiteSettings', () => {
  it('returns defaults for missing sites and a fresh object each time', () => {
    const c = cfg()
    const s = siteSettings(c, 'Nowhere')
    expect(s).toEqual({ halve: false, includeInAll: true, deviceOverlap: 'one' })
    s.halve = true
    expect(siteSettings(c, 'Nowhere').halve).toBe(false)
  })

  it('fills partial entries and normalises the site name', () => {
    const c = cfg({ sites: { 'Example Trail': { halve: true } as never } })
    expect(siteSettings(c, ' Example  Trail')).toEqual({ halve: true, includeInAll: true, deviceOverlap: 'one' })
  })

  it('patches immutably', () => {
    const c = deepFreeze(cfg({ sites: { A: { halve: true, includeInAll: true, deviceOverlap: 'one', notes: 'n' } } }))
    const next = setSiteSettings(c, 'A', { deviceOverlap: 'sum', halve: undefined })
    expect(next.sites.A).toEqual({ halve: true, includeInAll: true, deviceOverlap: 'sum', notes: 'n' })
    expect(c.sites.A.deviceOverlap).toBe('one')
    const cleared = setSiteSettings(next, 'A', { notes: '' })
    expect(cleared.sites.A).toEqual({ halve: true, includeInAll: true, deviceOverlap: 'sum' })
    const created = setSiteSettings(c, 'New Site', { includeInAll: false })
    expect(created.sites['New Site']).toEqual({ halve: false, includeInAll: false, deviceOverlap: 'one' })
  })
})

describe('assignCounter', () => {
  it('assigns a raw name to an existing site and back to itself', () => {
    const c = deepFreeze(cfg())
    const a = assignCounter(c, 'Exmple Trail', 'Example Trail')
    expect(a.siteAliases).toEqual({ 'Exmple Trail': 'Example Trail' })
    expect(c.siteAliases).toEqual({})
    const b = assignCounter(a, 'Exmple Trail', 'Exmple Trail')
    expect(b.siteAliases).toEqual({})
  })

  it('assigns to a brand-new site name', () => {
    const c = cfg({ siteAliases: { 'Exmple Trail': 'Example Trail' } })
    const a = assignCounter(c, 'Exmple Trail', 'Lower Meadow')
    expect(a.siteAliases).toEqual({ 'Exmple Trail': 'Lower Meadow' })
    expectAliasInvariant(a)
  })

  it('returns an equal copy when nothing changes', () => {
    const c = cfg({ siteAliases: { X: 'Y' } })
    const a = assignCounter(c, 'X', 'Y')
    expect(a).toEqual(c)
    expect(a).not.toBe(c)
  })

  it('moving a raw name out of the site named after it keeps the other names together under a new name', () => {
    // Site "Ridge" holds raw names Ridge and Ridge Trail (+ an alias for a name not loaded right now).
    const c = deepFreeze(
      cfg({
        siteAliases: { 'Ridge Trail': 'Ridge', 'Ridge Trial': 'Ridge' },
        sites: { Ridge: { halve: true, includeInAll: false, deviceOverlap: 'sum' } },
        exclusions: [ex('e1', { kind: 'site', name: 'Ridge' }), ex('e2', { kind: 'counter', name: 'Ridge' })],
      }),
    )
    const a = assignCounter(c, 'Ridge', 'Valley Path')
    expect(siteOf(a, 'Ridge')).toBe('Valley Path')
    expect(siteOf(a, 'Ridge Trail')).toBe('Ridge Trail')
    expect(siteOf(a, 'Ridge Trial')).toBe('Ridge Trail')
    expect(a.sites).toEqual({ 'Ridge Trail': { halve: true, includeInAll: false, deviceOverlap: 'sum' } })
    expect(a.exclusions).toEqual([ex('e1', { kind: 'site', name: 'Ridge Trail' }), ex('e2', { kind: 'counter', name: 'Ridge' })])
    expectAliasInvariant(a)
  })

  it('refuses a new site name that is a counter name assigned to another site', () => {
    const c = cfg({ siteAliases: { 'Ridge Trail': 'Ridge' } })
    expect(() => assignCounter(c, 'Valley Path', 'Ridge Trail')).toThrow(/counter in site "Ridge"/)
  })

  it('rejects empty names', () => {
    expect(() => assignCounter(cfg(), 'A', '   ')).toThrow()
    expect(() => assignCounter(cfg(), '  ', 'A')).toThrow()
  })
})

describe('combineSites', () => {
  const base = () =>
    deepFreeze(
      cfg({
        siteAliases: { 'Ridge Trial': 'Ridge Trail', 'Old Ridge': 'Ridge Trail' },
        sites: {
          'Ridge Trail': { halve: true, includeInAll: true, deviceOverlap: 'one', notes: 'B notes' },
          Ridge: { halve: false, includeInAll: true, deviceOverlap: 'one' },
        },
        exclusions: [
          ex('b1', { kind: 'site', name: 'Ridge Trail' }, { reason: 'Snow drift', source: 'manual' }),
          ex('a1', { kind: 'site', name: 'Ridge' }),
          ex('all', { kind: 'all' }),
          ex('b2', { kind: 'site', name: 'Ridge Trail' }, { start: '2025-03-01T05:00', end: '2025-03-01T07:00', source: 'suggestion' }),
          ex('c1', { kind: 'counter', name: 'Ridge Trial' }),
        ],
      }),
    )

  it('aliases every raw name of B to A, including names not currently loaded', () => {
    const c = base()
    const { config } = combineSites(c, 'Ridge Trail', 'Ridge', ['Ridge Trail', 'Ridge Trial'])
    expect(config.siteAliases).toEqual({ 'Ridge Trial': 'Ridge', 'Old Ridge': 'Ridge', 'Ridge Trail': 'Ridge' })
    expectAliasInvariant(config)
    expect(c.siteAliases).toEqual({ 'Ridge Trial': 'Ridge Trail', 'Old Ridge': 'Ridge Trail' })
  })

  it("keeps A's settings, removes B's entry and reports the difference", () => {
    const r = combineSites(base(), 'Ridge Trail', 'Ridge', ['Ridge Trail', 'Ridge Trial'])
    expect(r.settingsDiffered).toBe(true)
    expect(r.config.sites).toEqual({ Ridge: { halve: false, includeInAll: true, deviceOverlap: 'one' } })
  })

  it('reports no difference when the settings match', () => {
    const c = cfg({ sites: { A: { halve: true, includeInAll: false, deviceOverlap: 'sum' }, B: { halve: true, includeInAll: false, deviceOverlap: 'sum', notes: 'x' } } })
    expect(combineSites(c, 'B', 'A', ['B']).settingsDiffered).toBe(false)
    expect(combineSites(cfg(), 'B', 'A', ['B']).settingsDiffered).toBe(false)
    const overlapOnly = cfg({ sites: { B: { halve: false, includeInAll: true, deviceOverlap: 'sum' } } })
    expect(combineSites(overlapOnly, 'B', 'A', ['B']).settingsDiffered).toBe(true)
  })

  it("turns B's site exclusions into counter exclusions for each raw name of B, in place", () => {
    const r = combineSites(base(), 'Ridge Trail', 'Ridge', ['Ridge Trail', 'Ridge Trial'])
    expect(r.convertedExclusions).toBe(2)
    const exs = r.config.exclusions
    // 2 site exclusions × 3 raw names (two listed + "Old Ridge" from the aliases) + 3 untouched.
    expect(exs).toHaveLength(9)
    expect(exs.slice(0, 3).map((e) => e.appliesTo)).toEqual([
      { kind: 'counter', name: 'Ridge Trail' },
      { kind: 'counter', name: 'Ridge Trial' },
      { kind: 'counter', name: 'Old Ridge' },
    ])
    for (const e of exs.slice(0, 3)) expect(e).toMatchObject({ start: '2025-02-01T00:00', end: '2025-02-04T00:00', reason: 'Snow drift', source: 'manual' })
    expect(exs[0].id).toBe('b1')
    expect(exs[3]).toEqual(ex('a1', { kind: 'site', name: 'Ridge' }))
    expect(exs[4]).toEqual(ex('all', { kind: 'all' }))
    for (const e of exs.slice(5, 8)) expect(e).toMatchObject({ start: '2025-03-01T05:00', end: '2025-03-01T07:00', source: 'suggestion' })
    expect(exs[5].id).toBe('b2')
    expect(exs[8]).toEqual(ex('c1', { kind: 'counter', name: 'Ridge Trial' }))
    expect(new Set(exs.map((e) => e.id)).size).toBe(exs.length)
  })

  it('uses B itself when no raw names are known', () => {
    const c = cfg({ exclusions: [ex('x', { kind: 'site', name: 'B' })] })
    const r = combineSites(c, 'B', 'A', [])
    expect(r.config.exclusions).toEqual([ex('x', { kind: 'counter', name: 'B' })])
  })

  it('is a no-op when combining a site into itself', () => {
    const c = base()
    const r = combineSites(c, 'Ridge', ' Ridge ', ['Ridge'])
    expect(r).toEqual({ config: c, settingsDiffered: false, convertedExclusions: 0 })
  })
})

describe('separateCounter', () => {
  it('gives the raw name its own site with default settings and leaves exclusions alone', () => {
    const c = deepFreeze(
      cfg({
        siteAliases: { 'Ridge Trial': 'Ridge', 'Ridge Trail': 'Ridge' },
        sites: { Ridge: { halve: true, includeInAll: true, deviceOverlap: 'one' }, 'Ridge Trial': { halve: true, includeInAll: false, deviceOverlap: 'sum' } },
        exclusions: [ex('e1', { kind: 'site', name: 'Ridge' }), ex('e2', { kind: 'counter', name: 'Ridge Trial' })],
      }),
    )
    const s = separateCounter(c, 'Ridge Trial')
    expect(s.siteAliases).toEqual({ 'Ridge Trail': 'Ridge' })
    expect(siteOf(s, 'Ridge Trial')).toBe('Ridge Trial')
    expect(siteSettings(s, 'Ridge Trial')).toEqual({ halve: false, includeInAll: true, deviceOverlap: 'one' })
    expect(s.sites.Ridge).toEqual({ halve: true, includeInAll: true, deviceOverlap: 'one' })
    expect(s.exclusions).toEqual(c.exclusions)
  })

  it('separating the name a combined site is named after keeps the rest together', () => {
    const c = cfg({
      siteAliases: { 'Ridge Trail': 'Ridge', 'Ridge Trial': 'Ridge' },
      sites: { Ridge: { halve: true, includeInAll: true, deviceOverlap: 'one' } },
      exclusions: [ex('e1', { kind: 'site', name: 'Ridge' })],
    })
    const s = separateCounter(c, 'Ridge')
    expect(siteOf(s, 'Ridge')).toBe('Ridge')
    expect(siteOf(s, 'Ridge Trail')).toBe('Ridge Trail')
    expect(siteOf(s, 'Ridge Trial')).toBe('Ridge Trail')
    expect(siteSettings(s, 'Ridge')).toEqual({ halve: false, includeInAll: true, deviceOverlap: 'one' })
    expect(siteSettings(s, 'Ridge Trail').halve).toBe(true)
    expect(s.exclusions).toEqual([ex('e1', { kind: 'site', name: 'Ridge Trail' })])
    expectAliasInvariant(s)
  })

  it('is a no-op for a counter that is already alone', () => {
    const c = cfg({ sites: { Solo: { halve: true, includeInAll: true, deviceOverlap: 'one' } } })
    expect(separateCounter(c, 'Solo')).toEqual(c)
  })
})

describe('renameSite', () => {
  const base = () =>
    deepFreeze(
      cfg({
        siteAliases: { 'Exmple Trail': 'Example Trail', 'Example Trial': 'Example Trail', 'Ridge Trail': 'Ridge' },
        sites: { 'Example Trail': { halve: true, includeInAll: false, deviceOverlap: 'one' } },
        exclusions: [
          ex('s', { kind: 'site', name: 'Example Trail' }),
          ex('c', { kind: 'counter', name: 'Example Trail' }),
          ex('o', { kind: 'site', name: 'Ridge' }),
        ],
      }),
    )

  it('rewrites aliases, adds one for the raw name equal to the old site name, moves settings and site exclusions', () => {
    const c = base()
    const r = renameSite(c, 'Example Trail', 'Lower Meadow', ['Example Trail', 'Ridge'], ['Example Trail', 'Exmple Trail'])
    expect(r.siteAliases).toEqual({
      'Exmple Trail': 'Lower Meadow',
      'Example Trial': 'Lower Meadow',
      'Example Trail': 'Lower Meadow',
      'Ridge Trail': 'Ridge',
    })
    expect(r.sites).toEqual({ 'Lower Meadow': { halve: true, includeInAll: false, deviceOverlap: 'one' } })
    expect(r.exclusions.map((e) => e.appliesTo)).toEqual([
      { kind: 'site', name: 'Lower Meadow' },
      { kind: 'counter', name: 'Example Trail' },
      { kind: 'site', name: 'Ridge' },
    ])
    expectAliasInvariant(r)
    expect(c.sites['Example Trail'].halve).toBe(true)
  })

  it('does not add an alias when no raw name equals the old site name', () => {
    const c = cfg({ siteAliases: { A: 'Main', B: 'Main' } })
    const r = renameSite(c, 'Main', 'Upper Meadow', ['Main'], ['A', 'B'])
    expect(r.siteAliases).toEqual({ A: 'Upper Meadow', B: 'Upper Meadow' })
  })

  it('throws when the new name is an existing site', () => {
    expect(() => renameSite(base(), 'Example Trail', 'Ridge', ['Example Trail', 'Ridge'], ['Example Trail'])).toThrow('A site named "Ridge" already exists')
    expect(() => renameSite(base(), 'Example Trail', ' Ridge ', ['Example Trail', 'Ridge'], ['Example Trail'])).toThrow('A site named "Ridge" already exists')
  })

  it('throws when the new name is a counter name assigned to another site', () => {
    expect(() => renameSite(base(), 'Example Trail', 'Ridge Trail', ['Example Trail', 'Ridge'], ['Example Trail'])).toThrow(/counter in site "Ridge"/)
  })

  it('allows renaming a site to one of its own raw names', () => {
    const r = renameSite(base(), 'Example Trail', 'Exmple Trail', ['Example Trail', 'Ridge'], ['Example Trail', 'Exmple Trail'])
    expect(r.siteAliases).toEqual({ 'Example Trial': 'Exmple Trail', 'Example Trail': 'Exmple Trail', 'Ridge Trail': 'Ridge' })
    expectAliasInvariant(r)
    expect(r.sites['Exmple Trail'].halve).toBe(true)
  })

  it('a stale settings entry under the new name does not leak onto the renamed site', () => {
    const c = cfg({ sites: { Stale: { halve: true, includeInAll: false, deviceOverlap: 'sum' } } })
    const r = renameSite(c, 'Fresh', 'Stale', ['Fresh'], ['Fresh'])
    expect(siteSettings(r, 'Stale')).toEqual({ halve: false, includeInAll: true, deviceOverlap: 'one' })
    expect(siteOf(r, 'Fresh')).toBe('Stale')
  })

  it('is a no-op for an unchanged name and rejects an empty one', () => {
    const c = base()
    expect(renameSite(c, 'Ridge', ' Ridge', ['Ridge'], ['Ridge'])).toEqual(c)
    expect(() => renameSite(c, 'Ridge', '  ', ['Ridge'], ['Ridge'])).toThrow()
  })
})

describe('site operations: property test', () => {
  const POOL = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf']

  /** Partition of the pool by site (as a canonical string per raw name: the set of names sharing its site). */
  function groups(c: ProjectConfig, names: string[]): Map<string, string> {
    const bySite = new Map<string, string[]>()
    for (const n of names) {
      const s = siteOf(c, n)
      bySite.set(s, [...(bySite.get(s) ?? []), n])
    }
    const out = new Map<string, string>()
    for (const n of names) out.set(n, bySite.get(siteOf(c, n))!.slice().sort().join(','))
    return out
  }

  it('random operation sequences keep aliases single-level, survive save/load unchanged and move only what they should', () => {
    const r = rng(2024)
    const pickName = () => POOL[Math.floor(r() * POOL.length)]
    let applied = 0
    for (let run = 0; run < 40; run++) {
      let c = cfg()
      for (let step = 0; step < 30; step++) {
        const sites = [...new Set(POOL.map((n) => siteOf(c, n)))]
        const rawOf = (s: string) => POOL.filter((n) => siteOf(c, n) === s)
        const op = Math.floor(r() * 4)
        const before = c
        try {
          if (op === 0) {
            const raw = pickName()
            const target = r() < 0.7 ? sites[Math.floor(r() * sites.length)] : `Site ${Math.floor(r() * 5)}`
            c = assignCounter(c, raw, target)
            expect(siteOf(c, raw)).toBe(target)
            // Every other raw name keeps the same companions (excluding the moved one).
            const others = POOL.filter((n) => n !== raw)
            const g0 = groups(before, others)
            const g1 = groups(c, others)
            for (const n of others) expect(g1.get(n)).toBe(g0.get(n))
          } else if (op === 1) {
            const from = sites[Math.floor(r() * sites.length)]
            const into = sites[Math.floor(r() * sites.length)]
            c = combineSites(c, from, into, rawOf(from)).config
            for (const n of POOL) {
              const was = siteOf(before, n)
              expect(siteOf(c, n)).toBe(was === from ? into : was)
            }
          } else if (op === 2) {
            const raw = pickName()
            c = separateCounter(c, raw)
            expect(siteOf(c, raw)).toBe(raw)
            expect(POOL.filter((n) => siteOf(c, n) === raw)).toEqual([raw])
            const others = POOL.filter((n) => n !== raw)
            const g0 = groups(before, others)
            const g1 = groups(c, others)
            for (const n of others) expect(g1.get(n)).toBe(g0.get(n))
          } else {
            const from = sites[Math.floor(r() * sites.length)]
            const to = r() < 0.5 ? pickName() : `Site ${Math.floor(r() * 5)}`
            c = renameSite(c, from, to, sites, rawOf(from))
            for (const n of POOL) {
              const was = siteOf(before, n)
              expect(siteOf(c, n)).toBe(was === from ? to : was)
            }
          }
          applied++
        } catch (e) {
          if (!(e instanceof Error) || !/already exists|counter in site/.test(e.message)) throw e
          c = before
        }
        expectAliasInvariant(c)
        const v = validateConfig(JSON.parse(JSON.stringify(c)))
        if (!v.ok) throw new Error('round trip failed')
        expect(v.warnings).toEqual([])
        expect(v.config.siteAliases).toEqual(c.siteAliases)
      }
    }
    expect(applied).toBeGreaterThan(800)
  })
})

describe('exclusion helpers', () => {
  it('newId has the documented shape and is random', () => {
    const ids = new Set<string>()
    for (let i = 0; i < 2000; i++) {
      const id = newId('ex')
      expect(id).toMatch(/^ex_[a-z0-9]{6}$/)
      ids.add(id)
    }
    expect(ids.size).toBe(2000)
    expect(newId('s')).toMatch(/^s_[a-z0-9]{6}$/)
  })

  it('addExclusion appends with a fresh unique id, immutably', () => {
    const c = deepFreeze(cfg({ exclusions: [ex('ex_aaaaaa', { kind: 'all' })] }))
    const next = addExclusion(c, { appliesTo: { kind: 'site', name: ' Example  Trail ' }, start: '2025-01-01T00:00', end: '2025-01-02T00:00', reason: 'Test' })
    expect(c.exclusions).toHaveLength(1)
    expect(next.exclusions).toHaveLength(2)
    expect(next.exclusions[1]).toMatchObject({ appliesTo: { kind: 'site', name: 'Example Trail' }, reason: 'Test' })
    expect(next.exclusions[1].id).toMatch(/^ex_[a-z0-9]{6}$/)
    expect(next.exclusions[1].id).not.toBe('ex_aaaaaa')
  })

  it('updateExclusion patches by id and keeps the id', () => {
    const c = deepFreeze(cfg({ exclusions: [ex('a', { kind: 'all' }, { reason: 'old' }), ex('b', { kind: 'all' })] }))
    const next = updateExclusion(c, 'a', { reason: 'new', end: '2025-02-05T00:00', id: 'zzz' } as never)
    expect(next.exclusions[0]).toEqual(ex('a', { kind: 'all' }, { reason: 'new', end: '2025-02-05T00:00' }))
    expect(next.exclusions[1]).toBe(c.exclusions[1])
    expect(c.exclusions[0].reason).toBe('old')
    const cleared = updateExclusion(next, 'a', { reason: undefined })
    expect('reason' in cleared.exclusions[0]).toBe(false)
    // Required fields cannot be cleared by an undefined patch value.
    const kept = updateExclusion(next, 'a', { appliesTo: undefined, start: undefined } as never)
    expect(kept.exclusions[0]).toEqual(next.exclusions[0])
    expect(updateExclusion(c, 'missing', { reason: 'x' }).exclusions).toEqual(c.exclusions)
  })

  it('removeExclusion removes by id', () => {
    const c = deepFreeze(cfg({ exclusions: [ex('a', { kind: 'all' }), ex('b', { kind: 'all' })] }))
    expect(removeExclusion(c, 'a').exclusions.map((e) => e.id)).toEqual(['b'])
    expect(removeExclusion(c, 'x').exclusions.map((e) => e.id)).toEqual(['a', 'b'])
  })

  it('exclusionFromDays stores [start T00:00, (end + 1 day) T00:00)', () => {
    expect(exclusionFromDays({ kind: 'site', name: 'Example Trail' }, '2025-02-01', '2025-02-03', 'Counter knocked over')).toEqual({
      appliesTo: { kind: 'site', name: 'Example Trail' },
      start: '2025-02-01T00:00',
      end: '2025-02-04T00:00',
      reason: 'Counter knocked over',
      source: 'manual',
    })
    expect(exclusionFromDays({ kind: 'all' }, '2025-02-01', '2025-02-01')).toEqual({ appliesTo: { kind: 'all' }, start: '2025-02-01T00:00', end: '2025-02-02T00:00', source: 'manual' })
  })

  it('exclusionFromDays handles month, year and leap-day boundaries and either order', () => {
    expect(exclusionFromDays({ kind: 'all' }, '2024-12-30', '2024-12-31')).toMatchObject({ start: '2024-12-30T00:00', end: '2025-01-01T00:00' })
    expect(exclusionFromDays({ kind: 'all' }, '2024-02-28', '2024-02-28')).toMatchObject({ end: '2024-02-29T00:00' })
    expect(exclusionFromDays({ kind: 'all' }, '2024-02-29', '2024-02-29')).toMatchObject({ end: '2024-03-01T00:00' })
    expect(exclusionFromDays({ kind: 'all' }, '2025-02-28', '2025-02-28')).toMatchObject({ end: '2025-03-01T00:00' })
    expect(exclusionFromDays({ kind: 'all' }, '2025-04-30', '2025-04-28')).toMatchObject({ start: '2025-04-28T00:00', end: '2025-05-01T00:00' })
  })

  it.each(['2025-02-30', '2025-2-01', '2025-02-01T00:00', '', '1800-01-01', 'yesterday'])('exclusionFromDays rejects %j', (bad) => {
    expect(() => exclusionFromDays({ kind: 'all' }, bad, '2025-03-01')).toThrow(/not a valid date/)
  })

  it('exclusionFromMs floors the start and ceils the end to whole hours', () => {
    const start = t(2025, 2, 1, 5) + 20 * 60_000 // 05:20
    const end = t(2025, 2, 1, 9) + 1 // 09:00:00.001
    expect(exclusionFromMs({ kind: 'counter', name: 'Ridge' }, start, end, 'Spike')).toEqual({
      appliesTo: { kind: 'counter', name: 'Ridge' },
      start: '2025-02-01T05:00',
      end: '2025-02-01T10:00',
      reason: 'Spike',
      source: 'manual',
    })
    expect(exclusionFromMs({ kind: 'all' }, t(2025, 2, 1, 5), t(2025, 2, 1, 9))).toMatchObject({ start: '2025-02-01T05:00', end: '2025-02-01T09:00' })
    expect(exclusionFromMs({ kind: 'all' }, t(2025, 12, 31, 23) + 1, t(2025, 12, 31, 23) + 2)).toMatchObject({ start: '2025-12-31T23:00', end: '2026-01-01T00:00' })
    expect(exclusionFromMs({ kind: 'all' }, t(2025, 2, 1, 5), t(2025, 2, 1, 5))).toMatchObject({ start: '2025-02-01T05:00', end: '2025-02-01T06:00' })
    expect(exclusionFromMs({ kind: 'all' }, t(2025, 2, 1, 9), t(2025, 2, 1, 5))).toMatchObject({ start: '2025-02-01T05:00', end: '2025-02-01T09:00' })
    expect(() => exclusionFromMs({ kind: 'all' }, NaN, 0)).toThrow()
  })

  it('exclusionRangeMs parses whole-hour ranges and rejects anything else', () => {
    expect(exclusionRangeMs({ start: '2025-02-01T00:00', end: '2025-02-04T00:00' })).toEqual({ start: t(2025, 2, 1), end: t(2025, 2, 4) })
    expect(exclusionRangeMs({ start: '2024-02-29T23:00', end: '2024-03-01T01:00' })).toEqual({ start: t(2024, 2, 29, 23), end: t(2024, 3, 1, 1) })
    expect(exclusionRangeMs({ start: '2025-02-01T00:30', end: '2025-02-04T00:00' })).toBeNull()
    expect(exclusionRangeMs({ start: '2025-02-29T00:00', end: '2025-03-04T00:00' })).toBeNull()
    expect(exclusionRangeMs({ start: '2025-02-04T00:00', end: '2025-02-04T00:00' })).toBeNull()
    expect(exclusionRangeMs({ start: '2025-02-05T00:00', end: '2025-02-04T00:00' })).toBeNull()
    expect(exclusionRangeMs({ start: 'nope', end: '2025-02-04T00:00' })).toBeNull()
    expect(parseWholeHour('2025-02-01T23:00')).toBe(t(2025, 2, 1, 23))
    expect(parseWholeHour('2025-02-01T24:00')).toBeNull()
    expect(parseWholeHour(undefined)).toBeNull()
  })

  it('exclusion helpers round-trip through exclusionRangeMs', () => {
    const e = exclusionFromDays({ kind: 'all' }, '2025-03-30', '2025-04-02')
    expect(exclusionRangeMs(e)).toEqual({ start: t(2025, 3, 30), end: t(2025, 4, 3) })
  })
})

describe('setSeason / dismissSuggestion', () => {
  it('setSeason replaces the season with a copy', () => {
    const c = deepFreeze(defaultConfig())
    const s = { preset: 'winter' as const, startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'iso' as const }
    const next = setSeason(c, s)
    expect(next.season).toEqual(s)
    expect(next.season).not.toBe(s)
    expect(c.season.preset).toBe('calendar')
  })

  it('dismissSuggestion adds an id once', () => {
    const c = deepFreeze(defaultConfig())
    const a = dismissSuggestion(c, 'merge:A|B')
    const b = dismissSuggestion(a, 'merge:A|B')
    const d = dismissSuggestion(b, 'anomaly:A:high-day:2025-01-01T00:00')
    expect(c.dismissedSuggestions).toEqual([])
    expect(b.dismissedSuggestions).toEqual(['merge:A|B'])
    expect(d.dismissedSuggestions).toEqual(['merge:A|B', 'anomaly:A:high-day:2025-01-01T00:00'])
  })

  it('undismissSuggestions takes ids out (restoring ignored suggestions) and keeps the rest in order', () => {
    const spike = (h: string) => `anomaly:A:spike-hour:2025-01-01T${h}:00`
    const c = deepFreeze({ ...defaultConfig(), dismissedSuggestions: ['merge:A|B', spike('02'), 'season:winter', spike('03')] })
    const next = undismissSuggestions(c, [spike('02'), spike('03'), 'anomaly:A:high-day:2025-02-01'])
    expect(next.dismissedSuggestions).toEqual(['merge:A|B', 'season:winter'])
    expect(c.dismissedSuggestions).toHaveLength(4)
    // Nothing to restore: the same config comes back (no change, so nothing is marked unsaved).
    expect(undismissSuggestions(next, [spike('02')])).toBe(next)
    expect(undismissSuggestions(next, [])).toBe(next)
    expect(undismissSuggestions(c, new Set(['season:winter'])).dismissedSuggestions).toEqual(['merge:A|B', spike('02'), spike('03')])
  })
})

describe('dismissed exclusion suggestions follow the site through rename and combine (SPEC §6.4)', () => {
  // 40 days at 1 user per hour with one 500 spike: one spike-hour suggestion.
  const bins = (): Bin[] => {
    const t0 = Date.UTC(2025, 0, 1)
    return Array.from({ length: 40 * 24 }, (_, i) => ({ start: t0 + i * HOUR_MS, hours: 1, value: i === 12 * 24 + 12 ? 500 : 1 }))
  }
  const dataFor = (site: string, rawNames: string[]): ProcessedData => ({
    sites: [
      {
        site,
        rawNames,
        devices: ['AB12CD'],
        settings: { halve: false, includeInAll: true, deviceOverlap: 'one' },
        bins: bins(),
        excluded: [],
        deviceOverlapHours: 0,
        hasHourly: true,
        hasCoarse: false,
      },
    ],
    rawNames: [],
    fileStats: [],
    issues: [],
  })

  it('an ignored suggestion stays ignored after a rename', () => {
    const c0 = cfg()
    const ids = suggestExclusions(dataFor('Alpha', ['Alpha']), c0).map((x) => x.id)
    expect(ids).toEqual(['anomaly:Alpha:spike-hour:2025-01-13T12:00'])
    const c1 = dismissSuggestion(c0, ids[0])
    expect(suggestExclusions(dataFor('Alpha', ['Alpha']), c1)).toEqual([])
    const c2 = renameSite(c1, 'Alpha', 'Alpha Trail', ['Alpha'], ['Alpha'])
    expect(siteOf(c2, 'Alpha')).toBe('Alpha Trail')
    expect(c2.dismissedSuggestions).toEqual(['anomaly:Alpha Trail:spike-hour:2025-01-13T12:00'])
    expect(suggestExclusions(dataFor('Alpha Trail', ['Alpha']), c2)).toEqual([])
  })

  it('only the renamed site\'s anomaly ids change; merge ids, other sites and look-alike names are kept', () => {
    const c = cfg({
      dismissedSuggestions: [
        'merge:Alpha|Alpha Trial',
        'anomaly:Alpha:zero-run:2025-02-01',
        'anomaly:Alpha:high-day:2025-03-04',
        'anomaly:Alpha:B:spike-hour:2025-01-01T05:00',
        'anomaly:Beta:spike-hour:2025-01-01T05:00',
        'anomaly:Alpha Trail:zero-run:2025-02-01',
        'season:winter',
      ],
    })
    const next = renameSite(c, 'Alpha', 'Alpha Trail', ['Alpha', 'Beta'], ['Alpha'])
    expect(next.dismissedSuggestions).toEqual([
      'merge:Alpha|Alpha Trial',
      'anomaly:Alpha Trail:zero-run:2025-02-01', // also already present: kept once
      'anomaly:Alpha Trail:high-day:2025-03-04',
      'anomaly:Alpha:B:spike-hour:2025-01-01T05:00', // site "Alpha:B", not "Alpha"
      'anomaly:Beta:spike-hour:2025-01-01T05:00',
      'season:winter',
    ])
  })

  it('combining moves the dismissals of the combined-away site onto the surviving site', () => {
    const c = cfg({ dismissedSuggestions: ['anomaly:Alpha:spike-hour:2025-01-13T12:00', 'anomaly:Gamma:zero-run:2025-02-01'] })
    const { config } = combineSites(c, 'Alpha', 'Gamma', ['Alpha'])
    expect(config.dismissedSuggestions).toEqual(['anomaly:Gamma:spike-hour:2025-01-13T12:00', 'anomaly:Gamma:zero-run:2025-02-01'])
    expect(suggestExclusions(dataFor('Gamma', ['Alpha', 'Gamma']), config)).toEqual([])
  })
})

/** Pure store/UI helpers (src/state/logic.ts): loading-rule decisions, dirty rules, summary text, grouping. */
import { describe, expect, it } from 'vitest'
import type { Notice } from '../../src/state/api'
import {
  binUnit,
  classifyPlan,
  countIssues,
  dataFrom,
  dataThrough,
  duplicateLines,
  fileStatsLine,
  filesAddedNotice,
  FILES_GROUP_LABEL,
  findNewCounterNames,
  formatBytes,
  groupIssues,
  isSampleFileName,
  issueCountsText,
  issueSpanText,
  mergeRejected,
  nextDirty,
  parseTheme,
  plural,
  projectFileInputs,
  removeNoticeKind,
  restoreDecision,
  restoredNoticeText,
  savedAtLabel,
  seasonCardSummary,
  seasonListText,
  seasonSummary,
  shouldShowSaveReminder,
  siteRangeChanges,
  topLevel,
  undismissedNames,
  upsertNotice,
  jsonDepth,
  MAX_CONFIG_DEPTH,
  missingFileLines,
  plainErrorMessage,
  removeLines,
  unusableConfigReason,
  withoutListedFiles,
} from '../../src/state/logic'
import { makeMs } from '../../src/lib/time'
import type { QualityIssue, ScopeAnalysis, SeasonConfig, SeasonInfo, SeasonTotalRow } from '../../src/lib/types'

const d = (y: number, m: number, day: number, h = 0) => makeMs(y, m, day, h)

describe('classifyPlan', () => {
  const base = { project: null, projectError: null, counterCandidates: [] as { name: string; bytes: Uint8Array }[] }
  const fakeProject = { config: {} as never, files: [], warnings: [], source: 'p.zip' }

  it('rejects a selection with more than one project, even with counter files', () => {
    expect(
      classifyPlan({ ...base, projectError: 'More than one', projectErrorKind: 'multiple', counterCandidates: [{ name: 'a', bytes: new Uint8Array(1) }] }),
    ).toBe('multiple-projects')
  })

  it('treats an unusable config as invalid (offer to load data files only)', () => {
    expect(classifyPlan({ ...base, projectError: 'bad', projectErrorKind: 'invalid' })).toBe('invalid-project')
    // An error without a kind is still not a usable project.
    expect(classifyPlan({ ...base, projectError: 'bad' })).toBe('invalid-project')
  })

  it('prefers the project over counter files, then files, then nothing', () => {
    expect(classifyPlan({ ...base, project: fakeProject, counterCandidates: [{ name: 'a', bytes: new Uint8Array(1) }] })).toBe('project')
    expect(classifyPlan({ ...base, counterCandidates: [{ name: 'a', bytes: new Uint8Array(1) }] })).toBe('files')
    expect(classifyPlan(base)).toBe('nothing')
  })
})

describe('restoreDecision (SPEC §7.2)', () => {
  it('adopts when nothing is loaded, whatever the config', () => {
    expect(restoreDecision({ hasFiles: false, configIsDefault: false })).toBe('adopt')
    expect(restoreDecision({ hasFiles: false, configIsDefault: true })).toBe('adopt')
  })
  it('adopts (merging loaded files) when the config is still all defaults', () => {
    expect(restoreDecision({ hasFiles: true, configIsDefault: true })).toBe('adopt')
  })
  it('asks when files are loaded and the config was changed', () => {
    expect(restoreDecision({ hasFiles: true, configIsDefault: false })).toBe('ask')
  })
})

describe('projectFileInputs', () => {
  it('keeps config order, skips missing files, names by originalName (or path) and keeps addedAt', () => {
    const b = new Uint8Array([1])
    const out = projectFileInputs([
      { entry: { path: 'data/x.TXT', originalName: 'x.TXT', addedAt: '2025-01-01T10:00:00' }, bytes: b },
      { entry: { path: 'data/missing.TXT', originalName: 'missing.TXT', addedAt: '' }, bytes: null },
      { entry: { path: 'data/sub/y.TXT', originalName: '', addedAt: '' }, bytes: b },
    ])
    expect(out).toEqual([
      { name: 'x.TXT', bytes: b, addedAt: '2025-01-01T10:00:00' },
      { name: 'y.TXT', bytes: b },
    ])
  })
})

describe('mergeRejected', () => {
  it('appends new rejections and shows a repeated one once (moved to the end)', () => {
    const a = { name: 'a.pdf', reason: 'not text' }
    const b = { name: 'b.xlsx', reason: 'office' }
    expect(mergeRejected([a, b], [a])).toEqual([b, a])
    expect(mergeRejected([], [a, a])).toEqual([a])
    const prev = [a]
    expect(mergeRejected(prev, [])).toBe(prev)
  })
})

describe('nextDirty (SPEC §7.2)', () => {
  it('file changes and config changes make the project dirty', () => {
    expect(nextDirty(false, { type: 'files-added' })).toBe(true)
    expect(nextDirty(false, { type: 'file-removed' })).toBe(true)
    expect(nextDirty(false, { type: 'config-changed' })).toBe(true)
  })
  it('a restore is clean unless extra files were loaded with it', () => {
    expect(nextDirty(true, { type: 'restored', unsavedFiles: false })).toBe(false)
    expect(nextDirty(false, { type: 'restored', unsavedFiles: true })).toBe(true)
  })
  it('an edit made while the restored project was still loading stays unsaved', () => {
    expect(nextDirty(true, { type: 'restored', unsavedFiles: false, configChangedSince: true })).toBe(true)
    expect(nextDirty(true, { type: 'restored', unsavedFiles: false, configChangedSince: false })).toBe(false)
  })
  it('a save is clean unless the config changed while saving', () => {
    expect(nextDirty(true, { type: 'saved', changedDuringSave: false })).toBe(false)
    expect(nextDirty(true, { type: 'saved', changedDuringSave: true })).toBe(true)
  })
  it('theme changes never affect dirty; start over clears it', () => {
    expect(nextDirty(false, { type: 'theme-changed' })).toBe(false)
    expect(nextDirty(true, { type: 'theme-changed' })).toBe(true)
    expect(nextDirty(true, { type: 'start-over' })).toBe(false)
  })
})

describe('shouldShowSaveReminder', () => {
  it('shows after the first load, and after adding to a restored or saved project', () => {
    expect(shouldShowSaveReminder({ hadFilesBefore: false, restored: false, hasSaved: false })).toBe(true)
    expect(shouldShowSaveReminder({ hadFilesBefore: true, restored: true, hasSaved: false })).toBe(true)
    expect(shouldShowSaveReminder({ hadFilesBefore: true, restored: false, hasSaved: true })).toBe(true)
  })
  it('is not re-shown for later additions in a never-saved session', () => {
    expect(shouldShowSaveReminder({ hadFilesBefore: true, restored: false, hasSaved: false })).toBe(false)
  })
})

describe('findNewCounterNames', () => {
  it('is empty when nothing is known yet (a new project)', () => {
    expect(findNewCounterNames(['A', 'B'], [])).toEqual([])
  })
  it('lists names not in knownCounterNames (whitespace-normalised), sorted and unique', () => {
    expect(findNewCounterNames(['Ridge  Trail', 'Zeta', 'alpha', 'Zeta'], ['Ridge Trail'])).toEqual(['alpha', 'Zeta'])
  })
  it('undismissedNames drops names the user dismissed', () => {
    expect(undismissedNames(['A', 'B'], new Set(['A']))).toEqual(['B'])
  })
})

describe('per-file summary', () => {
  it('fileStatsLine uses the SPEC wording and pluralises', () => {
    expect(fileStatsLine({ newBins: 1234, duplicateBins: 5, conflictBins: 2, quarantinedBins: 0 })).toBe(
      '1,234 new hours, 5 already loaded (identical), 2 conflicting (newer download kept)',
    )
    expect(fileStatsLine({ newBins: 1, duplicateBins: 0, conflictBins: 0, quarantinedBins: 3 }, 'day')).toBe(
      '1 new day, 0 already loaded (identical), 0 conflicting (newer download kept), 3 set aside (dates look wrong)',
    )
  })

  it('binUnit follows the logs that have data', () => {
    expect(binUnit([{ binHours: 1, bins: 10 }, { binHours: 24, bins: 0 }])).toBe('hour')
    expect(binUnit([{ binHours: 24, bins: 10 }])).toBe('day')
    expect(binUnit([{ binHours: 1, bins: 10 }, { binHours: 24, bins: 3 }])).toBe('reading')
    expect(binUnit([])).toBe('hour')
  })

  it('siteRangeChanges reports new sites and growth at either end', () => {
    const prev = [
      { site: 'A', first: d(2024, 1, 1), last: d(2024, 6, 1, 9) },
      { site: 'B', first: d(2024, 1, 1), last: d(2024, 6, 1) },
      { site: 'C', first: d(2024, 3, 1), last: d(2024, 6, 1) },
    ]
    const next = [
      { site: 'A', first: d(2024, 1, 1), last: d(2025, 6, 2, 9) },
      { site: 'B', first: d(2024, 1, 1), last: d(2024, 6, 1, 23) }, // same day: no growth
      { site: 'C', first: d(2023, 11, 1), last: d(2024, 6, 1) },
      { site: 'D', first: d(2024, 4, 1), last: d(2024, 4, 1) },
      { site: 'E', first: null, last: null },
    ]
    expect(siteRangeChanges(prev, next)).toEqual([
      'A: data now runs to Jun 2, 2025 (was Jun 1, 2024)',
      'C: data now starts Nov 1, 2023 (was Mar 1, 2024)',
      'New site D: Apr 1, 2024',
    ])
  })

  it('filesAddedNotice: one line per file, plus growth when something was loaded before', () => {
    const stats = { newBins: 10, duplicateBins: 0, conflictBins: 0, quarantinedBins: 0 }
    const f = { name: 'x.TXT', stats: stats as never, logs: [{ binHours: 1, bins: 10 }] as never }
    const first = filesAddedNotice([f], null, [])
    expect(first.title).toBe('Added x.TXT')
    expect(first.details).toEqual(['x.TXT: 10 new hours, 0 already loaded (identical), 0 conflicting (newer download kept)'])
    const later = filesAddedNotice([f, { ...f, name: 'y.TXT', stats: null }], [], [])
    expect(later.title).toBe('Added 2 files')
    expect(later.details).toEqual([
      'x.TXT: 10 new hours, 0 already loaded (identical), 0 conflicting (newer download kept)',
      'y.TXT: no usable data',
      "No site's date range changed.",
    ])
  })

  it('filesAddedNotice: a recognised file with no counter logs says so calmly (SPEC §2.7)', () => {
    const stats = { bins: 0, newBins: 0, duplicateBins: 0, conflictBins: 0, quarantinedBins: 0 }
    const out = filesAddedNotice([{ name: 'factory-only.TXT', stats: stats as never, logs: [] }], null, [])
    expect(out.details).toEqual(['factory-only.TXT: no counter data in this file'])
  })

  it('duplicateLines names the already-loaded file', () => {
    expect(duplicateLines([{ name: 'a.TXT', existingName: 'a.TXT' }, { name: 'copy.TXT', existingName: 'a.TXT' }])).toEqual([
      'a.TXT is already loaded, so it was skipped.',
      'copy.TXT has the same contents as a.TXT, which is already loaded, so it was skipped.',
    ])
  })
})

describe('restore banner', () => {
  it('restoredNoticeText follows SPEC §7.2', () => {
    const t = restoredNoticeText({ savedAt: '2025-04-03T10:15:00', fileCount: 4, siteCount: 3, dataThrough: d(2025, 4, 1) })
    expect(t.title).toBe('Project restored (saved Apr 3, 2025)')
    expect(t.body).toBe('4 files, 3 sites, data through Apr 1, 2025. Next: add the new files from your counters.')
  })
  it('copes with a missing or malformed savedAt and no data', () => {
    const t = restoredNoticeText({ savedAt: 'yesterday', fileCount: 1, siteCount: 1, dataThrough: null })
    expect(t.title).toBe('Project restored')
    expect(t.body).toBe('1 file, 1 site. Next: add the new files from your counters.')
    expect(savedAtLabel(undefined)).toBeNull()
    expect(savedAtLabel('2026-12-06T10:15:00')).toBe('Dec 6, 2026')
  })
  it('dataThrough / dataFrom give day starts across sites', () => {
    const sites = [
      { first: d(2024, 1, 1, 5), last: d(2024, 6, 1, 9) },
      { first: null, last: null },
      { first: d(2023, 12, 1, 0), last: d(2025, 6, 2, 8) },
    ]
    expect(dataThrough(sites)).toBe(d(2025, 6, 2))
    expect(dataFrom(sites)).toBe(d(2023, 12, 1))
    expect(dataThrough([])).toBeNull()
  })
})

describe('notices', () => {
  const n = (id: string, kind: Notice['kind']): Notice => ({ id, kind, level: 'info', title: id, dismissible: true })
  it('singleton kinds replace in place; generic notices accumulate', () => {
    const list = [n('1', 'save-reminder'), n('2', 'generic')]
    expect(upsertNotice(list, n('3', 'save-reminder')).map((x) => x.id)).toEqual(['3', '2'])
    expect(upsertNotice(list, n('4', 'generic')).map((x) => x.id)).toEqual(['1', '2', '4'])
    expect(upsertNotice(list, n('5', 'files-added')).map((x) => x.id)).toEqual(['1', '2', '5'])
  })
  it('an identical generic notice replaces the earlier one in place instead of stacking', () => {
    const dup = (id: string, details: string[]): Notice => ({
      id,
      kind: 'generic',
      level: 'info',
      title: 'A file was already loaded',
      details,
      dismissible: true,
    })
    const list = [dup('1', ['a.TXT is already loaded, so it was skipped.']), n('2', 'save-reminder')]
    expect(upsertNotice(list, dup('3', ['a.TXT is already loaded, so it was skipped.'])).map((x) => x.id)).toEqual(['3', '2'])
    // Different details (another file) or level → a separate notice.
    expect(upsertNotice(list, dup('4', ['b.TXT is already loaded, so it was skipped.'])).map((x) => x.id)).toEqual(['1', '2', '4'])
    expect(upsertNotice(list, { ...dup('5', ['a.TXT is already loaded, so it was skipped.']), level: 'warning' }).map((x) => x.id)).toEqual([
      '1',
      '2',
      '5',
    ])
  })
  it('removeNoticeKind returns the same array when nothing matches', () => {
    const list = [n('1', 'generic')]
    expect(removeNoticeKind(list, 'saved')).toBe(list)
    expect(removeNoticeKind([...list, n('2', 'saved')], 'saved')).toEqual(list)
  })
})

describe('small helpers', () => {
  it('parseTheme falls back to system', () => {
    expect(parseTheme('dark')).toBe('dark')
    expect(parseTheme('light')).toBe('light')
    expect(parseTheme(null)).toBe('system')
    expect(parseTheme('purple')).toBe('system')
  })
  it('isSampleFileName matches the generated demo files only', () => {
    expect(isSampleFileName('demo-download-2024-06.TXT')).toBe(true)
    expect(isSampleFileName('my-demo-download-2024-06.TXT')).toBe(false)
    expect(isSampleFileName('ShuttleFile 250403.TXT')).toBe(false)
  })
  it('formatBytes and plural', () => {
    expect(formatBytes(812)).toBe('812 B')
    expect(formatBytes(46285)).toBe('45.2 KB')
    expect(formatBytes(1363149)).toBe('1.3 MB')
    expect(plural(1, 'file')).toBe('1 file')
    expect(plural(1234, 'file')).toBe('1,234 files')
  })
})

describe('quality grouping', () => {
  const issue = (p: Partial<QualityIssue>): QualityIssue => ({ kind: 'parse', level: 'info', message: 'm', ...p })

  it('groups by site (alphabetical), then file-only issues, then general; kinds by severity', () => {
    const groups = groupIssues([
      issue({ kind: 'gap', level: 'info', site: 'Ridge' }),
      issue({ kind: 'duplicate-file', level: 'info', fileName: 'a.TXT' }),
      issue({ kind: 'parse', level: 'warning', site: 'Ridge' }),
      issue({ kind: 'other', level: 'error' }),
      issue({ kind: 'gap', level: 'info', site: 'alpine' }),
      issue({ kind: 'gap', level: 'warning', site: 'Ridge' }),
    ])
    expect(groups.map((g) => g.label)).toEqual(['alpine', 'Ridge', FILES_GROUP_LABEL, 'General'])
    const ridge = groups[1]
    expect(ridge.counts).toEqual({ error: 0, warning: 2, info: 1 })
    expect(ridge.level).toBe('warning')
    expect(ridge.kinds.map((k) => [k.kind, k.level, k.issues.length])).toEqual([
      ['gap', 'warning', 2],
      ['parse', 'warning', 1],
    ])
    expect(groups[3].level).toBe('error')
  })

  it('counts and summary text', () => {
    const c = countIssues([{ level: 'error' }, { level: 'warning' }, { level: 'warning' }, { level: 'info' }])
    expect(c).toEqual({ error: 1, warning: 2, info: 1 })
    expect(issueCountsText(c)).toBe('1 problem · 2 warnings · 1 note')
    expect(issueCountsText({ error: 0, warning: 0, info: 0 })).toBe('No problems found')
    expect(topLevel({ error: 0, warning: 0, info: 2 })).toBe('info')
    expect(topLevel({ error: 0, warning: 0, info: 0 })).toBeNull()
  })
})

describe('season summary (SPEC §7.5)', () => {
  const winter: SeasonConfig = { preset: 'winter', startMonth: 11, startDay: 1, endMonth: 5, endDay: 31, weekStart: 'season' }
  const s2024: SeasonInfo = { key: 2024, label: '2024–25', start: d(2024, 11, 1), endExclusive: d(2025, 6, 1), days: 212, colorSlot: 0 }

  it('describes the latest season window and the users left out', () => {
    const s = seasonSummary({
      periodNoun: 'Season',
      seasons: [{ ...s2024, key: 2023, label: '2023–24' }, s2024],
      outsideSeason: [
        { site: 'Valley', value: 1000, bins: 10 },
        { site: 'Ridge', value: 234, bins: 3 },
        { site: 'Nordic', value: 0, bins: 0 },
      ],
    })
    expect(s.window).toBe('Season 2024–25 runs Nov 1, 2024 – May 31, 2025.')
    expect(s.outside).toBe('1,234 users outside the season are not analysed.')
    expect(s.outsideBySite).toEqual([
      { site: 'Valley', value: 1000 },
      { site: 'Ridge', value: 234 },
    ])
  })

  it('uses Year wording for the calendar preset and handles no data outside', () => {
    const s = seasonSummary({
      periodNoun: 'Year',
      seasons: [{ key: 2025, label: '2025', start: d(2025, 1, 1), endExclusive: d(2026, 1, 1), days: 365, colorSlot: 1 }],
      outsideSeason: [],
    })
    expect(s.window).toBe('Year 2025 runs Jan 1, 2025 – Dec 31, 2025.')
    expect(s.outside).toBe('All your data falls inside the year.')
    expect(seasonSummary({ periodNoun: 'Season', seasons: [], outsideSeason: [] }).window).toBeNull()
  })

  it('seasonCardSummary', () => {
    expect(seasonCardSummary(winter)).toBe('Winter (Nov 1 – May 31) · weeks from season start')
    expect(seasonCardSummary({ ...winter, preset: 'calendar', startMonth: 1, endMonth: 12, endDay: 31, weekStart: 'iso' })).toBe(
      'Calendar year (Jan 1 – Dec 31) · ISO weeks',
    )
  })
})

describe('issueSpanText (quality panel dates)', () => {
  it('shows a gap (exclusive end) as the first and last missing day, matching its message', () => {
    // "No data … from Aug 5, 2023 to Aug 18, 2023 (14 days)": data resumes Aug 19, 00:00.
    expect(issueSpanText({ kind: 'gap', from: d(2023, 8, 5), to: d(2023, 8, 19) })).toBe('Aug 5, 2023 – Aug 18, 2023')
    expect(issueSpanText({ kind: 'gap', from: d(2023, 8, 5), to: d(2023, 8, 6) })).toBe('Aug 5, 2023')
    expect(issueSpanText({ kind: 'device-overlap-gap', from: d(2023, 8, 5), to: d(2023, 8, 7) })).toBe('Aug 5, 2023 – Aug 6, 2023')
  })

  it('shows an hour-precision gap as the first and last missing hour', () => {
    expect(issueSpanText({ kind: 'gap', from: d(2023, 8, 5, 14), to: d(2023, 8, 6, 9) })).toBe('2023-08-05 14:00 – 2023-08-06 08:00')
    expect(issueSpanText({ kind: 'gap', from: d(2023, 8, 5, 14), to: d(2023, 8, 5, 15) })).toBe('2023-08-05 14:00')
  })

  it('keeps other kinds as given (their end is the last affected reading) and uses one format for both ends', () => {
    expect(issueSpanText({ kind: 'quarantined', from: d(2000, 1, 1), to: d(2000, 1, 3) })).toBe('Jan 1, 2000 – Jan 3, 2000')
    expect(issueSpanText({ kind: 'parse', from: d(2024, 3, 1), to: d(2024, 3, 2, 15) })).toBe('2024-03-01 00:00 – 2024-03-02 15:00')
    expect(issueSpanText({ kind: 'dedupe-conflict', from: d(2024, 3, 1, 5), to: d(2024, 3, 1, 5) })).toBe('2024-03-01 05:00')
    expect(issueSpanText({ kind: 'parse', from: d(2024, 3, 1) })).toBe('Mar 1, 2024')
    expect(issueSpanText({ kind: 'parse' })).toBeNull()
  })
})

describe('seasonListText (SPEC §6.1 status next to the label)', () => {
  const info = (key: number): SeasonInfo => ({
    key,
    label: `${key}–${String(key + 1).slice(2)}`,
    start: d(key, 11, 1),
    endExclusive: d(key + 1, 6, 1),
    days: 212,
    colorSlot: key % 8,
  })
  const row = (seasonKey: number, status: SeasonTotalRow['status'], coverage: number) => ({ seasonKey, status, coverage }) as SeasonTotalRow
  const scope = (isAll: boolean, rows: SeasonTotalRow[]) => ({ isAll, seasonTotals: rows }) as ScopeAnalysis

  it('adds the status of seasons that are not complete, from the All-sites totals', () => {
    const text = seasonListText({
      periodNoun: 'Season',
      seasons: [info(2022), info(2023), info(2024)],
      scopes: [
        scope(true, [row(2022, 'complete', 0.97), row(2023, 'partial', 0.8), row(2024, 'in-progress', 0.452)]),
        scope(false, [row(2024, 'complete', 1)]),
      ],
    })
    expect(text).toBe('Your data covers 3 seasons: 2022–23, 2023–24 (partial, 80%), 2024–25 (in progress, 45%).')
  })

  it('uses Year wording, falls back to plain labels, and is null for a single season', () => {
    const years = [2023, 2024].map((k) => ({ ...info(k), label: String(k) }))
    expect(seasonListText({ periodNoun: 'Year', seasons: years, scopes: [] })).toBe('Your data covers 2 years: 2023, 2024.')
    // No All-sites scope but a single site: its own totals.
    expect(seasonListText({ periodNoun: 'Year', seasons: years, scopes: [scope(false, [row(2024, 'partial', 0.5)])] })).toBe(
      'Your data covers 2 years: 2023, 2024 (partial, 50%).',
    )
    expect(seasonListText({ periodNoun: 'Season', seasons: [info(2024)], scopes: [] })).toBeNull()
  })
})

describe('restore helpers (SPEC §7.2, §4)', () => {
  const entry = (sha256: string) => ({ sha256, path: `data/${sha256}.TXT` })

  it('withoutListedFiles leaves out added files, or returns null when none is listed', () => {
    const files = [entry('a'), entry('b'), entry('c')]
    expect(withoutListedFiles(files, new Set(['x']))).toBeNull()
    expect(withoutListedFiles(undefined, new Set(['a']))).toBeNull()
    expect(withoutListedFiles(files, new Set(['b', 'x']))).toEqual([entry('a'), entry('c')])
  })

  it('missingFileLines maps each missing file to its warning line (after the validation warnings)', () => {
    const missing = (n: string) => `"${n}" is listed in the project but wasn't found, so its data isn't loaded and those dates are treated as missing. If you still have the file, add it again.`
    const changed = '"b.TXT" has changed since the project was saved.'
    const files = [
      { entry: { sha256: 'AA' }, problem: 'missing' as const },
      { entry: { sha256: 'bb' }, problem: 'checksum-mismatch' as const },
      { entry: { sha256: 'cc' } },
      { entry: { sha256: 'dd' }, problem: 'missing' as const },
    ]
    const map = missingFileLines(files, ['A validation warning.', missing('a.TXT'), changed, missing('d.TXT')])
    expect([...map]).toEqual([
      ['aa', missing('a.TXT')],
      ['dd', missing('d.TXT')],
    ])
    // An unexpected layout maps nothing (the warning just stays).
    expect(missingFileLines(files, ['only one line']).size).toBe(0)
    expect(missingFileLines(files, ['x', 'y', 'z']).size).toBe(0)
  })

  it('removeLines removes one occurrence per line', () => {
    expect(removeLines(['a', 'b', 'a', 'c'], ['a', 'c'])).toEqual(['b', 'a'])
    expect(removeLines(['a'], ['z'])).toEqual(['a'])
  })

  it('jsonDepth counts nesting without recursion and stops past the limit', () => {
    expect(jsonDepth(1)).toBe(0)
    expect(jsonDepth({})).toBe(1)
    expect(jsonDepth({ a: [1, { b: null }] })).toBe(3)
    let deep: Record<string, unknown> = {}
    const root = deep
    for (let i = 0; i < 50_000; i++) deep = (deep.a = {}) as Record<string, unknown>
    expect(jsonDepth(root, 10)).toBe(11)
    expect(jsonDepth(root)).toBe(50_001)
  })

  it('unusableConfigReason refuses configs nested far deeper than any real one', () => {
    const nested = (n: number) => {
      const root: Record<string, unknown> = { projectName: 'x' }
      let cur = root
      for (let i = 1; i < n; i++) cur = (cur.k = {}) as Record<string, unknown>
      return root
    }
    expect(unusableConfigReason(nested(MAX_CONFIG_DEPTH))).toBeNull()
    expect(unusableConfigReason(nested(MAX_CONFIG_DEPTH + 1))).toMatch(/nested far too deeply/)
  })

  it('plainErrorMessage explains browser stack / transfer errors and keeps other messages', () => {
    for (const m of [
      "Failed to execute 'postMessage' on 'Worker': Maximum call stack size exceeded",
      'InternalError: too much recursion',
      'DataCloneError: The object could not be cloned.',
    ]) {
      expect(plainErrorMessage(m)).toMatch(/too complex/)
    }
    expect(plainErrorMessage('Array buffer allocation failed')).toMatch(/ran out of memory/)
    expect(plainErrorMessage('boom')).toBe('boom')
  })
})

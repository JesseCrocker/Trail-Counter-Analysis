/**
 * Parser: factory-default logs (SPEC §2.7). A counter that was never configured keeps the default counter name
 * "FRESH FROM FACTORY". Such a log with no rows is dropped without a trace; one with rows is kept and listed as
 * "FRESH FROM FACTORY (<serial>)". Serials and names are invented; expected values are worked out by hand.
 */
import { describe, expect, it } from 'vitest'
import { FACTORY_NAME, factoryRawName, isFactoryCounterName, isFactoryDerivedName } from '../../src/lib/names'
import { parseFile } from '../../src/lib/parse'
import { parseCounterText } from '../../src/lib/parse/counterFile'
import type { CounterLog, ParseIssue } from '../../src/lib/types'
import {
  buildCounterFile,
  emptyLog,
  hourlyLog,
  hourlyRows,
  lineNumberOf,
  ms,
  utf8Bytes,
  type FileSpec,
  type LogSpec,
} from '../fixtures/counterText'

const FILE = 'download.TXT'
const kinds = (log: CounterLog) => log.issues.map((i) => i.kind).sort()
const allIssues = (r: { logs: CounterLog[]; issues: ParseIssue[] }) => [...r.issues, ...r.logs.flatMap((l) => l.issues)]

/** A real (configured) counter with 5 hourly rows, counts 1..5. */
const realLog = (serial: string, name: string, from = ms(2025, 1, 27, 14)): LogSpec =>
  hourlyLog({ serial, name, from, hours: 5, count: (_t, i) => i + 1 })

/** Factory log that never reached its start: "Did not reach START" / "-no data collected", counter clock reset. */
const factoryNoData = (o: Partial<LogSpec> = {}): LogSpec =>
  emptyLog({ serial: 'ZX99QW', name: FACTORY_NAME, counterClock: '00-00-00,00:00:03', start: '00-00-00,00:00', ...o })

/** Factory log with no rows at all (header, then END OF DATA). */
const factoryNoRows = (o: Partial<LogSpec> = {}): LogSpec => ({ serial: 'ZX99QW', name: FACTORY_NAME, rows: [], ...o })

/** Remove line numbers (they shift when a log is removed from the file) so two parse results can be compared. */
function withoutLines<T>(x: T): T {
  return JSON.parse(JSON.stringify(x, (k, v: unknown) => (k === 'line' || k === 'firstLine' || k === 'lastLine' ? undefined : v)))
}

describe('factory-name helpers', () => {
  it('isFactoryCounterName: exact factory name, ignoring case and whitespace', () => {
    for (const s of ['FRESH FROM FACTORY', 'Fresh From Factory   ', '  fresh  from\tfactory ', 'fresh from factory']) {
      expect(isFactoryCounterName(s), s).toBe(true)
    }
    for (const s of ['FRESH FROM FACTORY 2', 'FRESH FROM FACTORY (AB12CD)', 'Fresh Factory', 'FRESHFROMFACTORY', '']) {
      expect(isFactoryCounterName(s), s).toBe(false)
    }
  })

  it('isFactoryDerivedName: also matches the "(<serial>)" form', () => {
    for (const s of ['FRESH FROM FACTORY', 'FRESH FROM FACTORY (AB12CD)', 'fresh from factory (zx99qw)', ' FRESH  FROM FACTORY  (AB 12) ']) {
      expect(isFactoryDerivedName(s), s).toBe(true)
    }
    for (const s of ['FRESH FROM FACTORY ()', 'FRESH FROM FACTORY AB12CD', 'FRESH FROM FACTORY 2', 'North Trail', 'Factory Road (AB12CD)']) {
      expect(isFactoryDerivedName(s), s).toBe(false)
    }
  })

  it('factoryRawName: serial suffix when there is one', () => {
    expect(factoryRawName('AB12CD')).toBe('FRESH FROM FACTORY (AB12CD)')
    expect(factoryRawName(null)).toBe('FRESH FROM FACTORY')
    // The raw-name contract (whitespace collapsed) holds even for an odd serial.
    expect(factoryRawName('AB  12CD')).toBe('FRESH FROM FACTORY (AB 12CD)')
  })
})

describe('factory-default log with no rows is dropped without a trace', () => {
  const variants: [string, LogSpec][] = [
    ['"no data collected", clock reset', factoryNoData()],
    ['"no data collected", sane clock', emptyLog({ serial: 'ZX99QW', name: FACTORY_NAME })],
    ['no rows, END OF DATA', factoryNoRows()],
    ['no rows, no END OF DATA, stored records disagree', factoryNoRows({ endOfData: false, storedRecords: 1538 })],
    ['no rows, no serial', factoryNoRows({ serial: null })],
    ['no data, mixed case and padding', factoryNoData({ name: 'Fresh From Factory   ' })],
    ['no rows, odd whitespace', factoryNoRows({ name: '  fresh  from\tfactory' })],
  ]

  for (const [label, log] of variants) {
    it(`${label}: the only log → recognised, no logs, no issues`, () => {
      const r = parseCounterText(buildCounterFile({ logs: [log], dockTrailer: true }), FILE)
      expect(r).toEqual({ logs: [], issues: [], recognised: true })
    })
  }

  it('several empty factory logs (and a dock trailer) → recognised, no logs, no issues', () => {
    const text = buildCounterFile({ logs: [factoryNoData(), factoryNoRows({ serial: 'QR56ST' }), factoryNoData({ serial: null })], dockTrailer: true })
    expect(parseCounterText(text, FILE)).toEqual({ logs: [], issues: [], recognised: true })
  })

  it('between two real logs: takes no log index and changes nothing else', () => {
    const a = realLog('AB12CD', 'Example Trail')
    const b = realLog('EF34GH', 'Ridge Loop', ms(2025, 1, 26))
    const withFactory = parseCounterText(buildCounterFile({ logs: [a, factoryNoData(), b], dockTrailer: true }), FILE)
    const without = parseCounterText(buildCounterFile({ logs: [a, b], dockTrailer: true }), FILE)

    expect(withFactory.recognised).toBe(true)
    expect(withFactory.logs.map((l) => [l.index, l.rawName, l.serial, l.bins.length])).toEqual([
      [0, 'Example Trail', 'AB12CD', 5],
      [1, 'Ridge Loop', 'EF34GH', 5],
    ])
    for (const i of allIssues(withFactory)) expect(i.logIndex === 0 || i.logIndex === 1).toBe(true)
    expect(JSON.stringify(withFactory)).not.toContain('ZX99QW')
    expect(JSON.stringify(withFactory).toUpperCase()).not.toContain('FACTORY')
    // Identical to the same file without the factory log, apart from line numbers.
    expect(withoutLines(withFactory)).toEqual(withoutLines(without))
    // Line numbers of the later log still point at its own lines.
    const text = buildCounterFile({ logs: [a, factoryNoData(), b], dockTrailer: true })
    expect(withFactory.logs[1].bins[0].line).toBe(lineNumberOf(text, (l) => l.startsWith('25-01-26,00:00')))
  })

  it('fallback names count kept logs only ("<file> #n")', () => {
    const unnamed: LogSpec = { ...realLog('AB12CD', 'x'), serial: null, name: null }
    const r = parseCounterText(buildCounterFile({ logs: [realLog('EF34GH', 'Ridge Loop'), factoryNoRows(), unnamed] }), FILE)
    expect(r.logs.map((l) => [l.index, l.rawName, l.nameFromFile])).toEqual([
      [0, 'Ridge Loop', true],
      [1, 'download #2', false],
    ])
    const missingName = r.logs[1].issues.find((i) => i.kind === 'missing-name')!
    expect(missingName.logIndex).toBe(1)
    expect(missingName.message).toContain('"download #2"')
  })

  it('parseFile: a file of empty factory logs is a recognised counter file with no logs and no issues', async () => {
    const text = buildCounterFile({ logs: [factoryNoData(), factoryNoRows({ serial: 'QR56ST' })], dockTrailer: true })
    const f = await parseFile({ name: 'factory-only.TXT', bytes: utf8Bytes(text), addedAt: '2026-12-06T10:00:00' })
    expect(f).toMatchObject({ name: 'factory-only.TXT', recognised: true, logs: [], issues: [] })
  })

  it('a file with no counter structure is still not recognised', () => {
    for (const text of ['', 'hello\nworld\n', 'FRESH FROM FACTORY\n', 'Counter name FRESH FROM FACTORY\n']) {
      const r = parseCounterText(text, FILE)
      expect(r.recognised, JSON.stringify(text)).toBe(false)
      expect(r.issues.map((i) => i.kind)).toEqual(['not-recognised'])
    }
  })

  it('other empty logs are still kept and reported (only the exact factory name is dropped)', () => {
    for (const name of ['FRESH FROM FACTORY 2', 'Fresh Factory', 'Example Trail']) {
      const r = parseCounterText(buildCounterFile({ logs: [emptyLog({ serial: 'AB12CD', name })] }), FILE)
      expect(r.logs.map((l) => l.rawName), name).toEqual([name])
      expect(kinds(r.logs[0])).toEqual(['empty-log'])
    }
  })
})

describe('factory-default log with rows is kept under "FRESH FROM FACTORY (<serial>)"', () => {
  it('keeps every bin and adds one factory-name note', () => {
    const log = hourlyLog({ serial: 'AB12CD', name: FACTORY_NAME, from: ms(2025, 1, 27, 14), hours: 5, count: (_t, i) => i + 1 })
    const text = buildCounterFile({ logs: [log] })
    const r = parseCounterText(text, FILE)
    expect(r.recognised).toBe(true)
    expect(r.issues).toEqual([])
    expect(r.logs).toHaveLength(1)
    const l = r.logs[0]
    expect(l).toMatchObject({ index: 0, rawName: 'FRESH FROM FACTORY (AB12CD)', nameFromFile: true, serial: 'AB12CD', rejected: false })
    expect(l.bins.map((b) => [b.start, b.count])).toEqual(hourlyRows(ms(2025, 1, 27, 14), 5).map((x, i) => [x.at, i + 1]))
    expect(l.issues).toEqual([
      {
        kind: 'factory-name',
        level: 'info',
        message:
          'This counter still has its factory name ("FRESH FROM FACTORY"), so its data is listed as ' +
          '"FRESH FROM FACTORY (AB12CD)" using its serial number. In Sites, rename it or combine it with the trail it ' +
          'was installed on.',
        logIndex: 0,
        count: 1,
        firstLine: lineNumberOf(text, '*Counter name'),
        lastLine: lineNumberOf(text, '*Counter name'),
      },
    ])
  })

  it('case and whitespace variants get the canonical factory name', () => {
    for (const name of ['Fresh From Factory   ', '  fresh  from\tfactory']) {
      const r = parseCounterText(buildCounterFile({ logs: [realLog('AB12CD', name)] }), FILE)
      expect(r.logs.map((l) => l.rawName), name).toEqual(['FRESH FROM FACTORY (AB12CD)'])
      expect(kinds(r.logs[0])).toEqual(['factory-name'])
    }
  })

  it('without a serial: listed as "FRESH FROM FACTORY", with the missing-serial warning too', () => {
    const r = parseCounterText(buildCounterFile({ logs: [{ ...realLog('x', FACTORY_NAME), serial: null }] }), FILE)
    const l = r.logs[0]
    expect(l.rawName).toBe('FRESH FROM FACTORY')
    expect(l.serial).toBeNull()
    expect(l.bins).toHaveLength(5)
    expect(kinds(l)).toEqual(['factory-name', 'missing-serial'])
    expect(l.issues.find((i) => i.kind === 'factory-name')!.message).toBe(
      'This counter still has its factory name ("FRESH FROM FACTORY") and no serial number, so its data is listed as ' +
        '"FRESH FROM FACTORY". In Sites, rename it or combine it with the trail it was installed on.',
    )
  })

  it('two factory counters with rows and different serials stay apart', () => {
    const r = parseCounterText(buildCounterFile({ logs: [realLog('AB12CD', FACTORY_NAME), realLog('ZX99QW', FACTORY_NAME)] }), FILE)
    expect(r.logs.map((l) => [l.index, l.rawName])).toEqual([
      [0, 'FRESH FROM FACTORY (AB12CD)'],
      [1, 'FRESH FROM FACTORY (ZX99QW)'],
    ])
    expect(r.logs.map((l) => l.issues.filter((i) => i.kind === 'factory-name').length)).toEqual([1, 1])
  })

  it('only quarantined rows: kept (rows are present), with the quarantine warning', () => {
    const log = hourlyLog({ serial: 'AB12CD', name: FACTORY_NAME, from: ms(2000, 1, 1), hours: 3, download: ms(2025, 1, 27, 13, 35) })
    const r = parseCounterText(buildCounterFile({ logs: [log] }), FILE)
    expect(r.logs).toHaveLength(1)
    const l = r.logs[0]
    expect(l.rawName).toBe('FRESH FROM FACTORY (AB12CD)')
    expect(l.bins).toEqual([])
    expect(l.quarantined).toHaveLength(3)
    expect(kinds(l)).toContain('factory-name')
    expect(kinds(l)).toContain('quarantined')
    expect(kinds(l)).not.toContain('empty-log')
  })

  it('only unreadable or invalid rows: kept (rows are present), with the invalid-row warning', () => {
    const cases: [string, LogSpec][] = [
      ['malformed', { serial: 'AB12CD', name: FACTORY_NAME, rows: ['25-01-27,14:0x,00001,00000'] }],
      ['impossible date', { serial: 'AB12CD', name: FACTORY_NAME, rows: ['25-02-30,14:00,00001,00000'] }],
      ['no count', { serial: 'AB12CD', name: FACTORY_NAME, rows: [{ at: ms(2025, 1, 27, 14), count: null }] }],
      ['truncated mid-row', { serial: 'AB12CD', name: FACTORY_NAME, rows: [], truncateAfterRows: 0, truncatedTail: '25-04-01,13:0' }],
    ]
    for (const [label, log] of cases) {
      const r = parseCounterText(buildCounterFile({ logs: [log] }), FILE)
      expect(r.logs.map((l) => l.rawName), label).toEqual(['FRESH FROM FACTORY (AB12CD)'])
      expect(r.logs[0].bins, label).toEqual([])
      expect(kinds(r.logs[0]), label).toContain('factory-name')
      expect(kinds(r.logs[0]), label).toContain('invalid-row')
    }
  })

  it('an unsupported PERIOD still keeps the (rejected) log, since it has rows', () => {
    const r = parseCounterText(buildCounterFile({ logs: [{ ...realLog('AB12CD', FACTORY_NAME), period: 5 }] }), FILE)
    expect(r.logs.map((l) => [l.rawName, l.rejected])).toEqual([['FRESH FROM FACTORY (AB12CD)', true]])
    expect(kinds(r.logs[0])).toEqual(['factory-name', 'unsupported-period'])
  })

  it('a file mixing an empty factory log, a factory log with rows and a real counter', () => {
    const spec: FileSpec = {
      logs: [factoryNoData(), realLog('AB12CD', FACTORY_NAME), factoryNoRows({ serial: 'QR56ST' }), realLog('EF34GH', 'Ridge Loop')],
      dockTrailer: true,
    }
    const r = parseCounterText(buildCounterFile(spec), FILE)
    expect(r.logs.map((l) => [l.index, l.rawName])).toEqual([
      [0, 'FRESH FROM FACTORY (AB12CD)'],
      [1, 'Ridge Loop'],
    ])
    expect(allIssues(r).map((i) => [i.logIndex, i.kind])).toEqual([[0, 'factory-name']])
    expect(JSON.stringify(r)).not.toMatch(/ZX99QW|QR56ST/)
  })
})

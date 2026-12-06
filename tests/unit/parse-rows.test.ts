/**
 * Parser: data rows (SPEC §2.4) and sanity / quarantine / clock / truncation checks (SPEC §2.6).
 * Expected values are worked out by hand from the synthetic fixtures.
 */
import { describe, expect, it } from 'vitest'
import { parseCounterText } from '../../src/lib/parse/counterFile'
import type { CounterLog } from '../../src/lib/types'
import { buildCounterFile, hourlyLog, emptyLog, lineNumberOf, ms, type LogSpec } from '../fixtures/counterText'

function one(log: LogSpec): { log: CounterLog; text: string } {
  const text = buildCounterFile({ logs: [log] })
  return { log: parseCounterText(text, 'f.TXT').logs[0], text }
}
const kinds = (log: CounterLog) => log.issues.map((i) => i.kind).sort()
const issueOf = (log: CounterLog, kind: string) => log.issues.find((i) => i.kind === kind)
const rowLine = (text: string, prefix: string) => lineNumberOf(text, (l) => l.trim().startsWith(prefix))
const starts = (log: CounterLog) => log.bins.map((b) => b.start)
const counts = (log: CounterLog) => log.bins.map((b) => b.count)

describe('data row format (SPEC §2.4)', () => {
  it('accepts seconds, spaces after commas, single-digit hours, a missing 4th field and surrounding whitespace', () => {
    const { log } = one({
      download: ms(2025, 3, 1, 5, 34),
      start: ms(2025, 3, 1),
      rows: [
        '25-03-01,00:00:00,00005,00000',
        '25-03-01, 01:00, 6, 0',
        '25-03-01,2:00,00007',
        '   25-03-01,03:00,00008,00000   ',
        '25-03-01,04:00 , 00009 , 99999',
      ],
    })
    expect(starts(log)).toEqual([0, 1, 2, 3, 4].map((h) => ms(2025, 3, 1, h)))
    expect(counts(log)).toEqual([5, 6, 7, 8, 9]) // the 4th field is ignored
    expect(log.issues).toEqual([])
  })

  it('reports row-like lines that do not match the row format as unreadable', () => {
    const { log, text } = one({
      download: ms(2025, 3, 1, 5, 34),
      rows: [
        { at: ms(2025, 3, 1, 0), count: 1 },
        '25-03-01,01:0',
        '25-03-01,02:00,abc',
        '25-03-01,03:00,00001,00002,00003',
        { at: ms(2025, 3, 1, 4), count: 2 },
      ],
    })
    expect(counts(log)).toEqual([1, 2])
    const w = issueOf(log, 'invalid-row')!
    expect(w.level).toBe('warning')
    expect(w.count).toBe(3)
    expect(w.firstLine).toBe(rowLine(text, '25-03-01,01:0'))
    expect(w.lastLine).toBe(rowLine(text, '25-03-01,03:00'))
    expect(w.message).toContain('3 rows could not be read')
    expect(w.message).toContain('treated as missing, not zero')
    // 5 row lines are physically present: stored records (auto = 7) match, END OF DATA is there.
    expect(kinds(log)).toEqual(['invalid-row'])
  })

  it('skips and reports impossible calendar dates and times', () => {
    const { log } = one({
      download: ms(2025, 3, 2),
      rows: [
        '25-02-29,00:00,00001,00000', // 2025 is not a leap year
        '24-02-29,00:00,00002,00000', // 2024 is
        '25-13-01,00:00,00003,00000',
        '25-00-01,00:00,00004,00000',
        '25-03-00,00:00,00005,00000',
        '25-03-01,24:00,00006,00000',
        '25-03-01,10:60,00007,00000',
        '25-03-01,10:00:60,00008,00000',
        '25-04-31,10:00,00009,00000',
      ],
    })
    expect(log.bins).toEqual([{ start: ms(2024, 2, 29), count: 2, line: expect.any(Number) }])
    const w = issueOf(log, 'invalid-row')!
    expect(w.count).toBe(8)
    expect(w.message).toContain('8 with an impossible date or time')
  })

  it('requires the count field for PERIOD 1', () => {
    const { log, text } = one({
      rows: [
        { at: ms(2025, 3, 1, 0), count: 1 },
        { at: ms(2025, 3, 1, 1), count: null },
        { at: ms(2025, 3, 1, 2), count: 3 },
      ],
    })
    expect(starts(log)).toEqual([ms(2025, 3, 1, 0), ms(2025, 3, 1, 2)])
    const w = issueOf(log, 'invalid-row')!
    expect(w.count).toBe(1)
    expect(w.firstLine).toBe(rowLine(text, '25-03-01,01:00'))
    expect(w.message).toContain('1 without a count')
    expect(kinds(log)).toEqual(['invalid-row'])
  })

  it('requires the count field for PERIOD 24', () => {
    const { log } = one({
      period: 24,
      rows: [
        { at: ms(2025, 3, 1), count: 10 },
        { at: ms(2025, 3, 2), count: null },
        { at: ms(2025, 3, 3), count: 30 },
      ],
    })
    expect(counts(log)).toEqual([10, 30])
    expect(issueOf(log, 'invalid-row')!.count).toBe(1)
  })

  it('groups all unreadable rows of a log into one issue', () => {
    const { log, text } = one({
      download: ms(2025, 3, 1, 9),
      rows: [
        '25-03-01,00:00', // no count
        { at: ms(2025, 3, 1, 1), count: 1 },
        '25-02-30,02:00,00001,00000', // impossible date
        '25-03-01,03:00,x', // malformed
      ],
    })
    const rows = log.issues.filter((i) => i.kind === 'invalid-row')
    expect(rows).toHaveLength(1)
    expect(rows[0].count).toBe(3)
    expect(rows[0].firstLine).toBe(rowLine(text, '25-03-01,00:00'))
    expect(rows[0].lastLine).toBe(rowLine(text, '25-03-01,03:00'))
    expect(rows[0].message).toMatch(/1 not in the expected format, 1 with an impossible date or time, 1 without a count/)
  })
})

describe('minute flooring (SPEC §2.4)', () => {
  it('floors non-zero minutes (and seconds) to the hour with one grouped warning', () => {
    const { log, text } = one({
      rows: [
        { at: ms(2025, 3, 1, 0), count: 1 },
        { at: ms(2025, 3, 1, 1, 30), count: 2 },
        { at: ms(2025, 3, 1, 2, 0, 30), count: 3, seconds: true },
        { at: ms(2025, 3, 1, 3, 59), count: 4 },
      ],
    })
    expect(starts(log)).toEqual([0, 1, 2, 3].map((h) => ms(2025, 3, 1, h)))
    expect(counts(log)).toEqual([1, 2, 3, 4])
    const w = log.issues.filter((i) => i.kind === 'minutes-floored')
    expect(w).toHaveLength(1)
    expect(w[0].count).toBe(3)
    expect(w[0].firstLine).toBe(rowLine(text, '25-03-01,01:30'))
    expect(w[0].lastLine).toBe(rowLine(text, '25-03-01,03:59'))
    expect(w[0].message).toContain('Mar 1, 2025 01:30')
  })

  it('does not warn for rows on the hour', () => {
    const { log } = one(hourlyLog({ from: ms(2025, 3, 1), hours: 24 }))
    expect(issueOf(log, 'minutes-floored')).toBeUndefined()
  })
})

describe('duplicates and order (SPEC §2.4)', () => {
  it('keeps the first of duplicate bin starts (including duplicates made by flooring)', () => {
    const { log, text } = one({
      rows: [
        { at: ms(2025, 3, 1, 0), count: 1 },
        { at: ms(2025, 3, 1, 1), count: 2 },
        { at: ms(2025, 3, 1, 1), count: 9 },
        { at: ms(2025, 3, 1, 2), count: 3 },
        { at: ms(2025, 3, 1, 1, 20), count: 7 },
      ],
    })
    expect(log.bins.map((b) => [b.start, b.count])).toEqual([
      [ms(2025, 3, 1, 0), 1],
      [ms(2025, 3, 1, 1), 2],
      [ms(2025, 3, 1, 2), 3],
    ])
    const d = issueOf(log, 'duplicate-in-log')!
    expect(d.count).toBe(2)
    expect(d.firstLine).toBe(rowLine(text, '25-03-01,01:00,00009'))
    expect(d.lastLine).toBe(rowLine(text, '25-03-01,01:20'))
    expect(d.from).toBe(ms(2025, 3, 1, 1))
    expect(d.to).toBe(ms(2025, 3, 1, 1))
    expect(issueOf(log, 'unsorted')!.count).toBe(1) // 01:20 comes after 02:00
  })

  it('sorts unsorted rows, warns once, and keeps the value that came first in the file', () => {
    const { log } = one({
      rows: [
        { at: ms(2025, 3, 1, 10), count: 5 },
        { at: ms(2025, 3, 1, 12), count: 7 },
        { at: ms(2025, 3, 1, 11), count: 1 },
        { at: ms(2025, 3, 1, 10), count: 9 },
      ],
    })
    expect(log.bins.map((b) => [b.start, b.count])).toEqual([
      [ms(2025, 3, 1, 10), 5],
      [ms(2025, 3, 1, 11), 1],
      [ms(2025, 3, 1, 12), 7],
    ])
    const u = log.issues.filter((i) => i.kind === 'unsorted')
    expect(u).toHaveLength(1)
    expect(u[0].count).toBe(2)
    expect(u[0].message).toMatch(/sorted/)
    expect(issueOf(log, 'duplicate-in-log')!.count).toBe(1)
  })

  it('bins are always ascending with unique starts', () => {
    const { log } = one({
      rows: [5, 3, 3, 9, 1, 5, 0].map((h, i) => ({ at: ms(2025, 3, 1, h), count: i })),
    })
    const s = starts(log)
    expect(s).toEqual([0, 1, 3, 5, 9].map((h) => ms(2025, 3, 1, h)))
  })
})

describe('quarantine (SPEC §2.6)', () => {
  const rows = [
    { at: ms(2000, 1, 1, 0), count: 1 },
    { at: ms(2004, 12, 31, 23), count: 2 },
    { at: ms(2005, 1, 1, 0), count: 3 },
    { at: ms(2025, 3, 2, 9), count: 4 },
    { at: ms(2025, 3, 2, 10), count: 5 },
    { at: ms(2025, 3, 2, 11), count: 6 },
    { at: ms(2025, 3, 2, 12), count: 7 },
  ]

  it('sets aside rows before 2005 and after downloadedAt + 1 h', () => {
    // downloadedAt = 10:00:40, so the limit is 11:00:40: 11:00 is kept, 12:00 is not.
    const { log, text } = one({ download: ms(2025, 3, 2, 10), rows })
    expect(log.downloadedAt).toBe(ms(2025, 3, 2, 10, 0, 40))
    expect(log.bins.map((b) => [b.start, b.count])).toEqual([
      [ms(2005, 1, 1), 3],
      [ms(2025, 3, 2, 9), 4],
      [ms(2025, 3, 2, 10), 5],
      [ms(2025, 3, 2, 11), 6],
    ])
    expect(log.quarantined.map((b) => [b.start, b.count])).toEqual([
      [ms(2000, 1, 1), 1],
      [ms(2004, 12, 31, 23), 2],
      [ms(2025, 3, 2, 12), 7],
    ])
    expect(log.quarantined[0].line).toBe(rowLine(text, '00-01-01,00:00'))
    const q = issueOf(log, 'quarantined')!
    expect(q.level).toBe('warning')
    expect(q.count).toBe(3)
    expect(q.from).toBe(ms(2000, 1, 1))
    expect(q.to).toBe(ms(2025, 3, 2, 12))
    expect(q.message).toContain('2 dated before 2005')
    expect(q.message).toContain('1 dated after the counter was downloaded')
    expect(q.message).toContain('treated as missing, not zero')
    expect(kinds(log)).toEqual(['quarantined'])
  })

  it('does not apply the after-download rule when downloadedAt is missing or not sane', () => {
    for (const dockEnd of [null, '00-00-00 00:00:00']) {
      const { log } = one({ download: ms(2025, 3, 2, 10), dockEnd, rows })
      expect(log.downloadedAt).toBeNull()
      expect(log.quarantined.map((b) => b.count)).toEqual([1, 2])
      expect(counts(log)).toEqual([3, 4, 5, 6, 7])
    }
  })

  it('keeps quarantined rows out of the duplicate check', () => {
    const { log } = one({
      download: ms(2025, 3, 1, 3),
      rows: [
        { at: ms(2001, 1, 1), count: 1 },
        { at: ms(2001, 1, 1), count: 2 },
        { at: ms(2025, 3, 1, 1), count: 3 },
      ],
    })
    expect(log.quarantined.map((b) => b.count)).toEqual([1, 2])
    expect(issueOf(log, 'duplicate-in-log')).toBeUndefined()
    expect(counts(log)).toEqual([3])
  })
})

describe('counter clock checks (SPEC §2.6)', () => {
  const D = ms(2025, 3, 2, 10)
  const base = { from: ms(2025, 3, 2, 0), hours: 10, download: D }

  for (const raw of ['00-00-00,00:00:03', '01-01-01,01:01:10', '25-13-01,00:00:00']) {
    it(`adds a clock-reset note when =TIME is not sane (${raw}); rows are kept`, () => {
      const { log, text } = one(hourlyLog({ ...base, counterClock: raw }))
      expect(log.counterClockAtDownload).toBeNull()
      expect(log.bins).toHaveLength(10)
      const n = issueOf(log, 'clock-reset')!
      expect(n.level).toBe('info')
      expect(n.firstLine).toBe(lineNumberOf(text, '=TIME'))
      expect(n.message).toMatch(/clock/)
      expect(kinds(log)).toEqual(['clock-reset'])
    })
  }

  it('says nothing when there is no =TIME line', () => {
    const { log } = one(hourlyLog({ ...base, counterClock: null }))
    expect(log.counterClockAtDownload).toBeNull()
    expect(log.issues).toEqual([])
  })

  it('warns when the counter clock is more than 15 minutes ahead of the dock', () => {
    const { log } = one(hourlyLog({ ...base, counterClock: D + 16 * 60_000 }))
    const w = issueOf(log, 'clock-offset')!
    expect(w.level).toBe('warning')
    expect(w.message).toContain('16 minutes ahead of')
    expect(kinds(log)).toEqual(['clock-offset'])
  })

  it('warns when the counter clock is more than 15 minutes behind the dock', () => {
    const { log } = one(hourlyLog({ ...base, counterClock: D - 20 * 60_000 }))
    expect(issueOf(log, 'clock-offset')!.message).toContain('20 minutes behind')
  })

  it('does not warn at exactly 15 minutes either way, and does at 15 min 1 s', () => {
    expect(one(hourlyLog({ ...base, counterClock: D + 15 * 60_000 })).log.issues).toEqual([])
    expect(one(hourlyLog({ ...base, counterClock: D - 15 * 60_000 })).log.issues).toEqual([])
    expect(kinds(one(hourlyLog({ ...base, counterClock: D + 15 * 60_000 + 1000 })).log)).toEqual(['clock-offset'])
  })

  it('compares with downloadStartedAt, not downloadedAt', () => {
    const { log } = one(hourlyLog({ ...base, dockStart: D, dockEnd: D + 30 * 60_000, counterClock: D + 60_000 }))
    expect(log.issues).toEqual([])
  })

  it('falls back to downloadedAt when downloadStartedAt is missing', () => {
    const { log } = one(hourlyLog({ ...base, dockStart: null, dockEnd: D, counterClock: D + 20 * 60_000 }))
    expect(issueOf(log, 'clock-offset')!.message).toContain('20 minutes ahead of')
  })

  it('skips the offset check without any sane dock time', () => {
    const { log } = one(hourlyLog({ ...base, dockStart: null, dockEnd: null, counterClock: D + 99 * 60_000 }))
    expect(log.issues).toEqual([])
  })
})

describe('truncation check (SPEC §2.6)', () => {
  const base = { from: ms(2025, 3, 1), hours: 3 }

  it('warns when a log has rows but no END OF DATA', () => {
    const { log } = one(hourlyLog({ ...base, endOfData: false }))
    const w = issueOf(log, 'possibly-truncated')!
    expect(w.level).toBe('warning')
    expect(w.count).toBe(1)
    expect(w.message).toContain('incomplete download')
    expect(w.message).toContain('end-of-data line is missing')
    expect(w.message).toContain('treated as missing, not zero')
    expect(kinds(log)).toEqual(['possibly-truncated'])
  })

  it('warns when stored records ≠ rows + 2', () => {
    const { log } = one(hourlyLog({ ...base, storedRecords: 10 }))
    const w = issueOf(log, 'possibly-truncated')!
    expect(w.message).toContain('10 stored records')
    expect(w.message).toContain('8 data rows')
    expect(w.message).toContain('the file has 3')
    expect(w.message).not.toContain('end-of-data')
  })

  it('is quiet when stored records = rows + 2, or when stored records are absent', () => {
    expect(one(hourlyLog({ ...base, storedRecords: 5 })).log.issues).toEqual([])
    expect(one(hourlyLog({ ...base, storedRecords: null })).log.issues).toEqual([])
  })

  it('flags a download cut off mid-log (both reasons) and still parses what is there', () => {
    const text = buildCounterFile({
      logs: [
        hourlyLog({ ...base, hours: 5, truncateAfterRows: 2 }),
        hourlyLog({ serial: 'EF34GH', name: 'Ridge Loop', from: ms(2025, 3, 1), hours: 2 }),
      ],
    })
    const r = parseCounterText(text, 'f.TXT')
    expect(r.logs).toHaveLength(2)
    const [a, b] = r.logs
    expect(a.bins).toHaveLength(2)
    expect(a.downloadedAt).toBeNull()
    const w = issueOf(a, 'possibly-truncated')!
    expect(w.message).toContain('end-of-data line is missing')
    expect(w.message).toContain('7 stored records')
    expect(w.message).toContain('the file has 2')
    expect(b.issues).toEqual([])
  })

  it('a half-written last row is unreadable and the log is flagged', () => {
    const { log } = one(hourlyLog({ ...base, hours: 5, truncateAfterRows: 2, truncatedTail: '25-03-01,02:0' }))
    expect(log.bins).toHaveLength(2)
    expect(issueOf(log, 'invalid-row')!.count).toBe(1)
    expect(issueOf(log, 'possibly-truncated')!.message).toContain('the file has 3')
  })

  it('flags a header-only log whose counter reported stored records', () => {
    const log = parseCounterText(['  *Serial Number  :AB12CD', '  *Counter name   :Ridge Loop', '  *Stored records :00100'].join('\n'), 'f.TXT').logs[0]
    expect(kinds(log)).toEqual(['empty-log', 'possibly-truncated'])
  })

  it('does not flag empty logs whose stored records say there is nothing', () => {
    expect(kinds(one(emptyLog()).log)).toEqual(['empty-log'])
    expect(kinds(one(emptyLog({ storedRecords: 5 })).log)).toEqual(['empty-log'])
    const header = (n: string) =>
      parseCounterText(['  *Serial Number  :AB12CD', '  *Counter name   :Ridge Loop', `  *Stored records :${n}`].join('\n'), 'f.TXT').logs[0]
    expect(kinds(header('00000'))).toEqual(['empty-log'])
    expect(kinds(header('00002'))).toEqual(['empty-log'])
  })
})

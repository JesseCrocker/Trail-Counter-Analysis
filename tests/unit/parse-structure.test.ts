/**
 * Parser: file structure, log splitting and header fields (SPEC §2.1–2.3, §2.6 grouping / rejection).
 * Expected values are worked out by hand from the synthetic fixtures.
 */
import { describe, expect, it } from 'vitest'
import { parseCounterText } from '../../src/lib/parse/counterFile'
import type { CounterLog } from '../../src/lib/types'
import {
  BANNER_LINE,
  BANNER_SERIAL,
  DOCK_STRING,
  MAKER_LINE,
  WRAP_CLOSE,
  WRAP_OPEN,
  buildCounterFile,
  buildCounterLines,
  buildLogLines,
  dockTimeLine,
  emptyLog,
  hourlyLog,
  joinLines,
  lineNumberOf,
  ms,
  type FileSpec,
  type LogSpec,
} from '../fixtures/counterText'

/** Line number of the data row starting with `prefix` (not the =START line that may share the time). */
const rowLine = (text: string, prefix: string) => lineNumberOf(text, (l) => l.startsWith(prefix))
const kinds = (log: CounterLog) => log.issues.map((i) => i.kind).sort()
const issueOf = (log: CounterLog, kind: string) => log.issues.find((i) => i.kind === kind)

function twoLogSpec(extra: Partial<FileSpec> = {}): FileSpec {
  return {
    leadingLines: ['D'],
    logs: [
      hourlyLog({
        serial: 'AB12CD',
        name: 'Example Trail',
        from: ms(2025, 1, 27, 14),
        hours: 5,
        count: (_t, i) => i + 1,
        download: ms(2025, 1, 27, 19, 34, 10),
      }),
      hourlyLog({
        serial: 'EF34GH',
        name: 'Ridge Loop',
        from: ms(2025, 1, 26, 0),
        hours: 3,
        count: () => 7,
        download: ms(2025, 1, 27, 19, 40),
      }),
    ],
    dockTrailer: { dockTime: ms(2025, 2, 1, 8, 0) },
    ...extra,
  }
}

describe('complete file with wrappers, banner and dock trailer', () => {
  const text = buildCounterFile(twoLogSpec())
  const r = parseCounterText(text, 'Example download.TXT')

  it('finds both logs, in order, with 0-based indices', () => {
    expect(r.recognised).toBe(true)
    expect(r.issues).toEqual([])
    expect(r.logs.map((l) => l.index)).toEqual([0, 1])
    expect(r.logs.map((l) => l.rawName)).toEqual(['Example Trail', 'Ridge Loop'])
    expect(r.logs.map((l) => l.serial)).toEqual(['AB12CD', 'EF34GH'])
  })

  it('reads header fields', () => {
    const a = r.logs[0]
    expect(a.nameFromFile).toBe(true)
    expect(a.mode).toBe('Test mode')
    expect(a.storedRecords).toBe(7) // 5 rows + 2
    expect(a.period).toBe(1)
    expect(a.periodInferred).toBe(false)
    expect(a.binHours).toBe(1)
    expect(a.timestampMode).toBe(false)
    expect(a.rejected).toBe(false)
    expect(a.noDataCollected).toBe(false)
    expect(a.startSetting).toBe(ms(2025, 1, 27, 14))
  })

  it('takes dock times from inside the log, keeping seconds, and ignores the trailer dock time', () => {
    const [a, b] = r.logs
    expect(a.downloadStartedAt).toBe(ms(2025, 1, 27, 19, 34, 10))
    expect(a.downloadedAt).toBe(ms(2025, 1, 27, 19, 34, 50))
    expect(a.counterClockAtDownload).toBe(ms(2025, 1, 27, 19, 32, 10))
    expect(b.downloadStartedAt).toBe(ms(2025, 1, 27, 19, 40))
    expect(b.downloadedAt).toBe(ms(2025, 1, 27, 19, 40, 40))
  })

  it('reads hourly bins with counts and source line numbers', () => {
    const a = r.logs[0]
    expect(a.bins).toEqual([
      { start: ms(2025, 1, 27, 14), count: 1, line: rowLine(text, '25-01-27,14:00') },
      { start: ms(2025, 1, 27, 15), count: 2, line: rowLine(text, '25-01-27,15:00') },
      { start: ms(2025, 1, 27, 16), count: 3, line: rowLine(text, '25-01-27,16:00') },
      { start: ms(2025, 1, 27, 17), count: 4, line: rowLine(text, '25-01-27,17:00') },
      { start: ms(2025, 1, 27, 18), count: 5, line: rowLine(text, '25-01-27,18:00') },
    ])
    expect(r.logs[1].bins.map((b) => b.count)).toEqual([7, 7, 7])
    expect(a.quarantined).toEqual([])
  })

  it('raises no issues for clean logs', () => {
    expect(r.logs[0].issues).toEqual([])
    expect(r.logs[1].issues).toEqual([])
  })

  it('never takes the serial from the firmware banner', () => {
    expect(text).toContain(BANNER_LINE)
    for (const l of r.logs) expect(l.serial).not.toBe(BANNER_SERIAL)
  })
})

describe('line endings (SPEC §2.1: split on CRLF, CR or LF, possibly mixed)', () => {
  const base = parseCounterText(buildCounterFile(twoLogSpec({ eol: 'crlf' })), 'f.TXT')
  for (const eol of ['lf', 'cr', 'mixed'] as const) {
    it(`gives identical results for ${eol}`, () => {
      const text = buildCounterFile(twoLogSpec({ eol }))
      expect(parseCounterText(text, 'f.TXT')).toEqual(base)
    })
  }

  it('counts physical lines correctly with mixed endings and empty lines', () => {
    const text = buildCounterFile(twoLogSpec({ eol: 'mixed' }))
    expect(text).toMatch(/\r(?!\n)/)
    expect(text).toMatch(/(?<!\r)\n/)
    const r = parseCounterText(text, 'f.TXT')
    expect(r.logs[0].bins[2].line).toBe(rowLine(text, '25-01-27,16:00'))
  })

  it('handles a trailing newline', () => {
    const text = buildCounterFile(twoLogSpec({ finalNewline: true }))
    expect(parseCounterText(text, 'f.TXT')).toEqual(base)
  })
})

describe('log splitting state machine (SPEC §2.2)', () => {
  it('splits logs without wrapper lines; dock times outside any log are ignored', () => {
    const r = parseCounterText(buildCounterFile(twoLogSpec({ wrappers: false })), 'f.TXT')
    expect(r.logs).toHaveLength(2)
    // The first =DOCK TIME comes before "Counter log start" with no log open → ignored.
    expect(r.logs.map((l) => l.downloadStartedAt)).toEqual([null, null])
    expect(r.logs.map((l) => l.downloadedAt)).toEqual([ms(2025, 1, 27, 19, 34, 50), ms(2025, 1, 27, 19, 40, 40)])
    expect(r.logs[0].bins.map((b) => b.count)).toEqual([1, 2, 3, 4, 5])
  })

  it('splits logs that only have header fields (no wrappers, no log start/end, no system check)', () => {
    const bare: Partial<LogSpec> = { logStart: false, logEnd: false, systemCheck: false, banner: false }
    const r = parseCounterText(
      buildCounterFile({
        wrappers: false,
        logs: [
          hourlyLog({ ...bare, serial: 'AB12CD', name: 'Example Trail', from: ms(2025, 3, 1), hours: 2, download: ms(2025, 3, 1, 3) }),
          hourlyLog({ ...bare, serial: 'EF34GH', name: 'Ridge Loop', from: ms(2025, 3, 2), hours: 3, dockStart: null }),
        ],
      }),
      'f.TXT',
    )
    expect(r.logs.map((l) => [l.serial, l.rawName, l.bins.length])).toEqual([
      ['AB12CD', 'Example Trail', 2],
      ['EF34GH', 'Ridge Loop', 3],
    ])
    // The first log stays open until the next header line, so its closing dock time is still found.
    expect(r.logs[0].downloadedAt).toBe(ms(2025, 3, 1, 3, 0, 40))
    expect(r.logs[0].issues).toEqual([])
  })

  it('a header line after the data phase closes the open log and opens a new one', () => {
    const lines = [
      '  *Serial Number  :AB12CD',
      '  *Counter name   :Example Trail',
      'PERIOD (1/24/0=Timestamps) :001',
      '25-03-01,00:00,00001,00000',
      '25-03-01,01:00,00002,00000',
      '  *Serial Number  :EF34GH',
      '  *Counter name   :Ridge Loop',
      'PERIOD (1/24/0=Timestamps) :001',
      '25-03-01,00:00,00009,00000',
      'END OF DATA',
    ]
    const r = parseCounterText(lines.join('\n'), 'f.TXT')
    expect(r.logs.map((l) => [l.serial, l.bins.map((b) => b.count)])).toEqual([
      ['AB12CD', [1, 2]],
      ['EF34GH', [9]],
    ])
    expect(kinds(r.logs[0])).toEqual(['possibly-truncated']) // rows but no END OF DATA
    expect(issueOf(r.logs[0], 'possibly-truncated')!.firstLine).toBe(5) // last line of the first log, not the next header
    expect(kinds(r.logs[1])).toEqual([])
  })

  it('every opening marker starts a new log once the open log is past its data phase', () => {
    const head = ['  *Serial Number  :AB12CD', '  *Counter name   :Example Trail', 'PERIOD (1/24/0=Timestamps) :001']
    for (const marker of [WRAP_OPEN, 'Counter log start', 'System check...', 'Sets:X', '=START(yy-mm-dd hh:mm):25-03-01,00:00', 'PERIOD (1/24/0=Timestamps) :001', '  *Counter name   :Ridge Loop']) {
      for (const past of [['25-03-01,00:00,00001,00000'], ['END OF DATA'], ['  -no data collected']]) {
        const lines = [...head, ...past, marker, '  *Serial Number  :EF34GH', '  *Counter name   :Ridge Loop']
        const r = parseCounterText(lines.join('\n'), 'f.TXT')
        expect(r.logs.map((l) => l.serial), `${marker} after ${past[0]}`).toEqual(['AB12CD', 'EF34GH'])
      }
    }
  })

  it('opening markers inside an open log before its data do not start a new log', () => {
    const r = parseCounterText(
      buildCounterFile({
        logs: [
          hourlyLog({
            from: ms(2025, 3, 1),
            hours: 3,
            extraHeaderLines: [WRAP_OPEN, 'Counter log start', 'System check...', 'Sets:AGAIN'],
          }),
        ],
      }),
      'f.TXT',
    )
    expect(r.logs).toHaveLength(1)
    expect(r.logs[0].bins).toHaveLength(3)
    expect(r.logs[0].rawName).toBe('Example Trail')
  })

  it('a wrapper close line closes the log even without "Counter log end"', () => {
    const r = parseCounterText(
      buildCounterFile({
        logs: [
          hourlyLog({ from: ms(2025, 3, 1), hours: 2, logEnd: false, download: ms(2025, 3, 1, 3) }),
          hourlyLog({ serial: 'EF34GH', name: 'Ridge Loop', from: ms(2025, 3, 1), hours: 4, logEnd: false }),
        ],
      }),
      'f.TXT',
    )
    expect(r.logs.map((l) => l.bins.length)).toEqual([2, 4])
    expect(r.logs[0].downloadedAt).toBe(ms(2025, 3, 1, 3, 0, 40))
    expect(r.logs[0].issues).toEqual([])
  })

  it('"Counter log end" closes the log: later dock times and rows do not belong to it', () => {
    const lines = buildCounterLines({ logs: [hourlyLog({ from: ms(2025, 3, 1), hours: 2, download: ms(2025, 3, 1, 3), wrappers: false })] })
    lines.push(dockTimeLine(ms(2025, 3, 9, 9, 9)), '25-03-05,00:00,00004,00000')
    const r = parseCounterText(joinLines(lines), 'Stray rows.TXT')
    expect(r.logs).toHaveLength(2)
    expect(r.logs[0].downloadedAt).toBe(ms(2025, 3, 1, 3, 0, 40))
    expect(r.logs[0].bins).toHaveLength(2)
    // A data row outside any log opens a new (unnamed) log.
    expect(r.logs[1].rawName).toBe('Stray rows #2')
    expect(r.logs[1].bins).toEqual([{ start: ms(2025, 3, 5), count: 4, line: lines.length }])
  })

  describe('dock trailer closes the open log and is ignored', () => {
    const lastLog = hourlyLog({ from: ms(2025, 3, 1), hours: 2, logEnd: false, dockEnd: null, wrappers: false })

    it('at a "Dock:" line', () => {
      const r = parseCounterText(buildCounterFile({ logs: [lastLog], dockTrailer: { dockTime: ms(2025, 3, 2, 8) } }), 'f.TXT')
      expect(r.logs).toHaveLength(1)
      expect(r.logs[0].downloadedAt).toBeNull() // trailer's =DOCK TIME is outside any log
      expect(r.logs[0].bins).toHaveLength(2)
    })

    it('at "Stored counter logs" when there is no "Dock:" line', () => {
      const r = parseCounterText(
        buildCounterFile({ logs: [lastLog], dockTrailer: { dockTime: ms(2025, 3, 2, 8), dockLine: false } }),
        'f.TXT',
      )
      expect(r.logs).toHaveLength(1)
      expect(r.logs[0].downloadedAt).toBeNull()
    })

    it('at "++ ENTER COMMAND"', () => {
      const lines = [...buildLogLines(lastLog, false), '++ ENTER COMMAND ++>>', dockTimeLine(ms(2025, 3, 2, 8))]
      const r = parseCounterText(joinLines(lines), 'f.TXT')
      expect(r.logs).toHaveLength(1)
      expect(r.logs[0].downloadedAt).toBeNull()
    })

    it('does not treat an opaque dock string ("… Dock:_…") inside a log as a trailer', () => {
      const r = parseCounterText(buildCounterFile({ logs: [hourlyLog({ from: ms(2025, 3, 1), hours: 2, download: ms(2025, 3, 1, 3) })] }), 'f.TXT')
      expect(DOCK_STRING).toContain('Dock:')
      expect(r.logs[0].downloadStartedAt).toBe(ms(2025, 3, 1, 3))
      expect(r.logs[0].downloadedAt).toBe(ms(2025, 3, 1, 3, 0, 40))
    })
  })

  describe('dock times', () => {
    it('downloadedAt is the last sane dock time after the data phase', () => {
      const lines = buildCounterLines({ logs: [hourlyLog({ from: ms(2025, 3, 1), hours: 2, download: ms(2025, 3, 1, 3) })] })
      const end = lines.indexOf('Counter log end')
      lines.splice(end, 0, dockTimeLine(ms(2025, 3, 1, 3, 5, 1)), dockTimeLine('00-00-00 00:00:00'))
      const r = parseCounterText(joinLines(lines), 'f.TXT')
      expect(r.logs[0].downloadedAt).toBe(ms(2025, 3, 1, 3, 5, 1))
    })

    it('a dock time after "Counter log start" but before the data is not a download time', () => {
      const r = parseCounterText(
        buildCounterFile({
          logs: [
            hourlyLog({
              from: ms(2025, 3, 1),
              hours: 2,
              dockStart: null,
              download: ms(2025, 3, 1, 3),
              extraHeaderLines: [dockTimeLine(ms(2025, 3, 1, 2, 59))],
            }),
          ],
        }),
        'f.TXT',
      )
      expect(r.logs[0].downloadStartedAt).toBeNull()
      expect(r.logs[0].downloadedAt).toBe(ms(2025, 3, 1, 3, 0, 40))
    })

    it('accepts dock times without seconds and with a single-digit hour', () => {
      const r = parseCounterText(
        buildCounterFile({ logs: [hourlyLog({ from: ms(2025, 3, 1), hours: 2, dockStart: '25-03-01 3:05', dockEnd: '25-03-01 03:06' })] }),
        'f.TXT',
      )
      expect(r.logs[0].downloadStartedAt).toBe(ms(2025, 3, 1, 3, 5))
      expect(r.logs[0].downloadedAt).toBe(ms(2025, 3, 1, 3, 6))
    })

    for (const [label, raw] of [
      ['month 00', '25-00-10 10:00:00'],
      ['day 00', '25-01-00 10:00:00'],
      ['impossible date', '25-02-29 10:00:00'],
      ['hour 24', '25-03-01 24:00:00'],
      ['minute 60', '25-03-01 10:60:00'],
      ['second 60', '25-03-01 10:00:60'],
      ['all zeros', '00-00-00 00:00:00'],
      ['year before 2005', '04-12-31 23:59:00'],
    ] as const) {
      it(`treats a dock time with ${label} as missing`, () => {
        const r = parseCounterText(
          buildCounterFile({ logs: [hourlyLog({ from: ms(2025, 3, 1), hours: 2, dockStart: raw, dockEnd: raw, counterClock: null })] }),
          'f.TXT',
        )
        expect(r.logs[0].downloadStartedAt).toBeNull()
        expect(r.logs[0].downloadedAt).toBeNull()
      })
    }

    it('accepts the first sane year (2005)', () => {
      const r = parseCounterText(
        buildCounterFile({ logs: [hourlyLog({ from: ms(2005, 1, 1), hours: 2, dockStart: '05-01-01 03:00:00', counterClock: null })] }),
        'f.TXT',
      )
      expect(r.logs[0].downloadStartedAt).toBe(ms(2005, 1, 1, 3))
    })
  })

  describe('wrapper noise and unknown lines', () => {
    it('drops logs with no name, serial, rows or "no data collected", and counts only kept logs', () => {
      const lines = [
        WRAP_OPEN,
        WRAP_CLOSE,
        ...buildLogLines(hourlyLog({ from: ms(2025, 3, 1), hours: 2 })),
        WRAP_OPEN,
        DOCK_STRING,
        dockTimeLine(ms(2025, 3, 2, 10)),
        'Counter log start',
        'System check...',
        BANNER_LINE,
        MAKER_LINE,
        'Sets:X',
        WRAP_CLOSE,
        ...buildLogLines(hourlyLog({ serial: null, name: null, from: ms(2025, 3, 1), hours: 3 })),
      ]
      const r = parseCounterText(joinLines(lines), 'My download.TXT')
      expect(r.logs.map((l) => l.index)).toEqual([0, 1])
      expect(r.logs[1].rawName).toBe('My download #2')
      expect(r.logs[1].bins).toHaveLength(3)
    })

    it('ignores banner, maker, opaque and unknown lines, and unanchored look-alikes', () => {
      const r = parseCounterText(
        buildCounterFile({
          logs: [
            hourlyLog({
              serial: null,
              from: ms(2025, 3, 1),
              hours: 2,
              extraHeaderLines: [
                'Note: *Serial Number  :ZZ99ZZ',
                'S/N 999999',
                'Some unexpected line',
                'x *Counter name   :Not A Name',
                'Fx:ABC',
                '  -close something',
              ],
            }),
          ],
        }),
        'f.TXT',
      )
      expect(r.logs).toHaveLength(1)
      expect(r.logs[0].serial).toBeNull()
      expect(r.logs[0].rawName).toBe('Example Trail')
      expect(kinds(r.logs[0])).toEqual(['missing-serial'])
    })

    it('keeps a log that has only a name (not wrapper noise)', () => {
      const r = parseCounterText(['>>>>>>', '  *Counter name   :Ridge Loop', '<<<<<<'].join('\n'), 'f.TXT')
      expect(r.logs).toHaveLength(1)
      expect(r.logs[0].rawName).toBe('Ridge Loop')
      expect(kinds(r.logs[0])).toEqual(['empty-log', 'missing-serial'])
    })
  })
})

describe('header fields (SPEC §2.3)', () => {
  const one = (log: LogSpec, fileName = 'f.TXT') => parseCounterText(buildCounterFile({ logs: [log] }), fileName).logs[0]
  const base = { from: ms(2025, 3, 1), hours: 2 }

  it('matches header labels case-insensitively and keeps the value case', () => {
    const text = [
      '  *SERIAL NUMBER  :ab12cd',
      '  *counter NAME   :ridge loop',
      '  *mode           :Quiet',
      '  *STORED RECORDS :00004',
      '=time (yy-mm-dd hh:mm):25-03-02,10:00:00',
      '=start(yy-mm-dd hh:mm):25-03-01,00:00',
      'period (1/24/0=timestamps) :024',
      '25-03-01,00:00,00010,00000',
      '25-03-02,00:00,00020,00000',
      'end of data',
      '=dock time (yy-mm-dd hh:mm):25-03-02 10:01:00',
      'counter log end',
    ].join('\r\n')
    const log = parseCounterText(text, 'f.TXT').logs[0]
    expect(log.serial).toBe('ab12cd')
    expect(log.rawName).toBe('ridge loop')
    expect(log.mode).toBe('Quiet')
    expect(log.storedRecords).toBe(4)
    expect(log.counterClockAtDownload).toBe(ms(2025, 3, 2, 10))
    expect(log.startSetting).toBe(ms(2025, 3, 1))
    expect(log.period).toBe(24)
    expect(log.binHours).toBe(24)
    expect(log.downloadedAt).toBe(ms(2025, 3, 2, 10, 1))
    expect(log.bins.map((b) => [b.start, b.count])).toEqual([
      [ms(2025, 3, 1), 10],
      [ms(2025, 3, 2), 20],
    ])
    expect(log.issues).toEqual([])
  })

  it('trims the serial', () => {
    expect(one(hourlyLog({ ...base, serial: 'AB12CD   ' })).serial).toBe('AB12CD')
  })

  it('trims padded names and collapses internal whitespace', () => {
    const log = one(hourlyLog({ ...base, name: '  Ridge   Loop\tNorth ', namePad: 30 }))
    expect(log.rawName).toBe('Ridge Loop North')
    expect(log.nameFromFile).toBe(true)
  })

  it('keeps colons inside a name', () => {
    expect(one(hourlyLog({ ...base, name: 'Ridge: North' })).rawName).toBe('Ridge: North')
  })

  it('falls back to "Unnamed <serial>" for an empty name, with a warning', () => {
    const text = buildCounterFile({ logs: [hourlyLog({ ...base, name: '' })] })
    const log = parseCounterText(text, 'f.TXT').logs[0]
    expect(log.rawName).toBe('Unnamed AB12CD')
    expect(log.nameFromFile).toBe(false)
    const w = issueOf(log, 'missing-name')!
    expect(w.level).toBe('warning')
    expect(w.count).toBe(1)
    expect(w.firstLine).toBe(lineNumberOf(text, '*Counter name'))
    expect(w.message).toContain('Unnamed AB12CD')
    expect(kinds(log)).toEqual(['missing-name'])
  })

  it('falls back to "Unnamed <serial>" when the name line is missing', () => {
    const log = one(hourlyLog({ ...base, name: null }))
    expect(log.rawName).toBe('Unnamed AB12CD')
    expect(log.nameFromFile).toBe(false)
    expect(kinds(log)).toEqual(['missing-name'])
  })

  it('falls back to "<file name without extension> #<index+1>" with no name and no serial', () => {
    const log = one(hourlyLog({ ...base, name: null, serial: null }), 'Download 2025-04.TXT')
    expect(log.rawName).toBe('Download 2025-04 #1')
    expect(log.serial).toBeNull()
    expect(kinds(log)).toEqual(['missing-name', 'missing-serial'])
    expect(issueOf(log, 'missing-serial')!.level).toBe('warning')
  })

  it('uses the base name only and normalises spaces in fallback names', () => {
    const spec: FileSpec = {
      logs: [hourlyLog({ ...base }), hourlyLog({ ...base, name: null, serial: null })],
    }
    const text = buildCounterFile(spec)
    expect(parseCounterText(text, 'folder/sub/My.Counter.File.txt').logs[1].rawName).toBe('My.Counter.File #2')
    expect(parseCounterText(text, 'C:\\data\\Trail  File.TXT').logs[1].rawName).toBe('Trail File #2')
    expect(parseCounterText(text, 'NOEXT').logs[1].rawName).toBe('NOEXT #2')
    expect(parseCounterText(text, '').logs[1].rawName).toBe('Counter file #2')
  })

  it('treats an empty serial value as missing', () => {
    const log = one(hourlyLog({ ...base, serial: '' }))
    expect(log.serial).toBeNull()
    expect(kinds(log)).toEqual(['missing-serial'])
  })

  it('mode is null when missing; stored records are read with leading zeros', () => {
    const log = one(hourlyLog({ ...base, mode: null, storedRecords: 4 }))
    expect(log.mode).toBeNull()
    expect(log.storedRecords).toBe(4)
    expect(one(hourlyLog({ ...base, storedRecords: null })).storedRecords).toBeNull()
  })

  it('=START: valid → ms, single-digit hour accepted, invalid date → null', () => {
    expect(one(hourlyLog({ ...base, start: '25-01-27, 9:00' })).startSetting).toBe(ms(2025, 1, 27, 9))
    expect(one(hourlyLog({ ...base, start: '25-13-01,00:00' })).startSetting).toBeNull()
    expect(one(hourlyLog({ ...base, start: '25-02-29,00:00' })).startSetting).toBeNull()
    expect(one(hourlyLog({ ...base, start: '24-02-29,00:00' })).startSetting).toBe(ms(2024, 2, 29))
    expect(one(hourlyLog({ ...base, start: null })).startSetting).toBeNull()
  })

  it('=TIME keeps seconds', () => {
    const log = one(hourlyLog({ ...base, download: ms(2025, 3, 1, 3), counterClock: '25-03-01,02:58:07' }))
    expect(log.counterClockAtDownload).toBe(ms(2025, 3, 1, 2, 58, 7))
  })

  it('two-digit years map to 2000 + yy', () => {
    const log = one(hourlyLog({ from: ms(2007, 6, 15, 12), hours: 1 }))
    expect(log.bins[0].start).toBe(ms(2007, 6, 15, 12))
  })
})

describe('empty logs', () => {
  it('keeps a "no data collected" log with an info note and no truncation warning', () => {
    const r = parseCounterText(buildCounterFile({ logs: [emptyLog({ serial: 'AB12CD', name: 'Ridge Loop' })] }), 'f.TXT')
    expect(r.recognised).toBe(true)
    const log = r.logs[0]
    expect(log.noDataCollected).toBe(true)
    expect(log.bins).toEqual([])
    expect(log.quarantined).toEqual([])
    expect(log.storedRecords).toBe(0)
    expect(kinds(log)).toEqual(['empty-log'])
    expect(issueOf(log, 'empty-log')!.level).toBe('info')
    expect(issueOf(log, 'empty-log')!.message).toMatch(/no data/i)
    expect(log.downloadedAt).toBe(ms(2025, 1, 27, 13, 35, 40))
  })

  it('"Did not reach START" alone also marks the log as having no data', () => {
    const log = parseCounterText(['  *Serial Number  :AB12CD', 'Did not reach START'].join('\n'), 'f.TXT').logs[0]
    expect(log.noDataCollected).toBe(true)
  })

  it('a log with a header only and no data rows gets the plain empty-log note', () => {
    const log = parseCounterText(['  *Serial Number  :AB12CD', '  *Counter name   :Ridge Loop'].join('\n'), 'f.TXT').logs[0]
    expect(log.noDataCollected).toBe(false)
    expect(kinds(log)).toEqual(['empty-log'])
  })

  it('an empty log between two logs keeps indices continuous', () => {
    const r = parseCounterText(
      buildCounterFile({
        logs: [
          hourlyLog({ from: ms(2025, 3, 1), hours: 2 }),
          emptyLog({ serial: 'EF34GH', name: 'Ridge Loop' }),
          hourlyLog({ serial: 'IJ56KL', name: 'Valley Path', from: ms(2025, 3, 1), hours: 2 }),
        ],
      }),
      'f.TXT',
    )
    expect(r.logs.map((l) => [l.index, l.serial, l.noDataCollected])).toEqual([
      [0, 'AB12CD', false],
      [1, 'EF34GH', true],
      [2, 'IJ56KL', false],
    ])
  })
})

describe('not a recognised counter file', () => {
  for (const [label, text] of [
    ['empty text', ''],
    ['random text', 'hello\nworld\n'],
    ['banner and maker lines only', `${BANNER_LINE}\r\n${MAKER_LINE}\r\n`],
    ['wrapper noise only', [WRAP_OPEN, DOCK_STRING, dockTimeLine(ms(2025, 1, 1)), WRAP_CLOSE].join('\r\n')],
    ['a dock trailer only', ['Dock: EXAMPLE MODE', 'Stored counter logs   :0', dockTimeLine(ms(2025, 1, 1)), '++ ENTER COMMAND ++>>'].join('\n')],
    ['a CSV with dates', 'date,count\n2025-01-27,5\n'],
  ] as const) {
    it(`rejects ${label}`, () => {
      const r = parseCounterText(text, 'f.TXT')
      expect(r.recognised).toBe(false)
      expect(r.logs).toEqual([])
      expect(r.issues).toHaveLength(1)
      expect(r.issues[0].kind).toBe('not-recognised')
      expect(r.issues[0].level).toBe('error')
      expect(r.issues[0].logIndex).toBeUndefined()
      expect(r.issues[0].message).toContain('Not a recognised counter file')
    })
  }

  it('accepts a file of bare data rows (recognised, with fallback name and warnings)', () => {
    const r = parseCounterText('25-01-27,14:00,00005,00000\n25-01-27,15:00,00006,00000\n', 'rows.txt')
    expect(r.recognised).toBe(true)
    expect(r.issues).toEqual([])
    const log = r.logs[0]
    expect(log.rawName).toBe('rows #1')
    expect(log.bins.map((b) => b.count)).toEqual([5, 6])
    expect(log.period).toBe(1)
    expect(log.periodInferred).toBe(true)
    expect(kinds(log)).toEqual(['missing-name', 'missing-period', 'missing-serial', 'possibly-truncated'])
  })
})

describe('issue grouping', () => {
  it('every log issue carries its log index and each kind appears at most once per log', () => {
    const r = parseCounterText(
      buildCounterFile({
        logs: [
          hourlyLog({ from: ms(2025, 3, 1), hours: 2 }),
          {
            serial: null,
            name: null,
            storedRecords: 99,
            endOfData: false,
            rows: [
              { at: ms(2025, 3, 1, 1, 30), count: 1 },
              { at: ms(2025, 3, 1, 0), count: 2 },
              { at: ms(2025, 3, 1, 0, 15), count: 3 },
              { at: ms(2003, 1, 1), count: 4 },
              { at: ms(2003, 1, 2), count: 4 },
              '25-02-30,00:00,00001,00000',
              '25-03-01,05:00',
              '25-03-01,06:00,x',
              { at: ms(2025, 3, 1, 2, 45), count: 5 },
            ],
          },
        ],
      }),
      'f.TXT',
    )
    for (const log of r.logs) {
      for (const i of log.issues) expect(i.logIndex).toBe(log.index)
      const k = log.issues.map((i) => i.kind)
      expect(new Set(k).size).toBe(k.length)
    }
    expect(kinds(r.logs[1])).toEqual([
      'duplicate-in-log',
      'invalid-row',
      'minutes-floored',
      'missing-name',
      'missing-serial',
      'period-mismatch', // kept rows at 00:00, 01:30, 02:45: gaps are not whole hours
      'possibly-truncated',
      'quarantined',
      'unsorted',
    ])
    expect(issueOf(r.logs[1], 'invalid-row')!.count).toBe(3)
    expect(issueOf(r.logs[1], 'minutes-floored')!.count).toBe(3)
    expect(issueOf(r.logs[1], 'quarantined')!.count).toBe(2)
  })
})

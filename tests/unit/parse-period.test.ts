/**
 * Parser: PERIOD semantics, inference, mismatch check and timestamp mode (SPEC §2.5).
 * Expected values are worked out by hand from the synthetic fixtures.
 */
import { describe, expect, it } from 'vitest'
import { parseCounterText } from '../../src/lib/parse/counterFile'
import { DAY_MS, HOUR_MS, type CounterLog } from '../../src/lib/types'
import {
  buildCounterFile,
  dailyLog,
  dailyRows,
  detectionRows,
  emptyLog,
  hourlyRows,
  lineNumberOf,
  ms,
  regularRows,
  type LogSpec,
  type RowSpec,
} from '../fixtures/counterText'

function one(log: LogSpec): { log: CounterLog; text: string } {
  const text = buildCounterFile({ logs: [log] })
  return { log: parseCounterText(text, 'f.TXT').logs[0], text }
}
const kinds = (log: CounterLog) => log.issues.map((i) => i.kind).sort()
const issueOf = (log: CounterLog, kind: string) => log.issues.find((i) => i.kind === kind)
const binPairs = (log: CounterLog) => log.bins.map((b) => [b.start, b.count])
const rowLine = (text: string, prefix: string) => lineNumberOf(text, (l) => l.startsWith(prefix))

describe('declared PERIOD (SPEC §2.5)', () => {
  it('PERIOD 1 → hourly bins', () => {
    const { log } = one({ period: 1, rows: hourlyRows(ms(2025, 3, 1), 3) })
    expect(log.period).toBe(1)
    expect(log.binHours).toBe(1)
    expect(log.timestampMode).toBe(false)
    expect(log.issues).toEqual([])
  })

  it('PERIOD 24 → daily bins at the date they start', () => {
    const { log } = one(dailyLog({ from: ms(2025, 1, 1), days: 5, count: (_t, i) => (i + 1) * 10 }))
    expect(log.period).toBe(24)
    expect(log.binHours).toBe(24)
    expect(binPairs(log)).toEqual([
      [ms(2025, 1, 1), 10],
      [ms(2025, 1, 2), 20],
      [ms(2025, 1, 3), 30],
      [ms(2025, 1, 4), 40],
      [ms(2025, 1, 5), 50],
    ])
    expect(log.issues).toEqual([])
  })

  it('PERIOD 24 starting at 06:00 keeps the start and warns once', () => {
    const { log, text } = one(dailyLog({ from: ms(2025, 1, 1, 6), days: 3, count: () => 4 }))
    expect(log.bins.map((b) => b.start)).toEqual([ms(2025, 1, 1, 6), ms(2025, 1, 2, 6), ms(2025, 1, 3, 6)])
    const w = issueOf(log, 'daily-start-not-midnight')!
    expect(w.level).toBe('warning')
    expect(w.count).toBe(3)
    expect(w.firstLine).toBe(rowLine(text, '25-01-01,06:00'))
    expect(w.lastLine).toBe(rowLine(text, '25-01-03,06:00'))
    expect(w.message).toContain('Jan 1, 2025 06:00')
    expect(w.message).toContain('date it starts')
    expect(kinds(log)).toEqual(['daily-start-not-midnight'])
  })

  for (const n of [2, 3, 4, 6, 8, 12]) {
    it(`PERIOD ${n} (24 % ${n} === 0) → ${n}-hour bins`, () => {
      const { log } = one({ period: n, rows: regularRows(ms(2025, 3, 1), 4, n, (_t, i) => i) })
      expect(log.rejected).toBe(false)
      expect(log.period).toBe(n)
      expect(log.binHours).toBe(n)
      expect(log.bins.map((b) => b.start)).toEqual([0, 1, 2, 3].map((i) => ms(2025, 3, 1) + i * n * HOUR_MS))
      expect(log.issues).toEqual([])
    })
  }

  for (const n of [5, 7, 9, 10, 25, 48]) {
    it(`PERIOD ${n} is unsupported: the log is rejected with an error`, () => {
      const { log } = one({ period: n, rows: regularRows(ms(2025, 3, 1), 4, n, () => 3) })
      expect(log.rejected).toBe(true)
      expect(log.period).toBe(n)
      expect(log.bins).toEqual([])
      expect(log.quarantined).toEqual([])
      const e = issueOf(log, 'unsupported-period')!
      expect(e.level).toBe('error')
      expect(e.message).toContain(`PERIOD ${n}`)
      expect(e.message).toContain('4 rows are not used')
      expect(e.message).toContain('treated as missing, not zero')
      expect(kinds(log)).toEqual(['unsupported-period'])
    })
  }

  it('PERIOD 0 → timestamp mode with hourly bins', () => {
    const { log } = one({ period: 0, rows: detectionRows([ms(2025, 3, 1, 10, 5)]), start: ms(2025, 3, 1, 10) })
    expect(log.timestampMode).toBe(true)
    expect(log.period).toBe(0)
    expect(log.binHours).toBe(1)
  })
})

describe('missing PERIOD is inferred from the most common gap (SPEC §2.5)', () => {
  const infer = (rows: RowSpec[]) => one({ period: null, rows }).log

  it('1 h gaps → 1', () => {
    const log = infer(hourlyRows(ms(2025, 3, 1), 6))
    expect(log.period).toBe(1)
    expect(log.periodInferred).toBe(true)
    expect(log.binHours).toBe(1)
    const w = issueOf(log, 'missing-period')!
    expect(w.level).toBe('warning')
    expect(w.message).toContain('PERIOD')
    expect(w.message).toContain('hourly')
    expect(kinds(log)).toEqual(['missing-period'])
  })

  it('24 h gaps → 24', () => {
    const log = infer(dailyRows(ms(2025, 3, 1), 6))
    expect(log.period).toBe(24)
    expect(log.binHours).toBe(24)
    expect(issueOf(log, 'missing-period')!.message).toContain('daily')
  })

  it('a regular gap of n whole hours with 24 % n === 0 → n', () => {
    const log = infer(regularRows(ms(2025, 3, 1), 6, 6))
    expect(log.period).toBe(6)
    expect(log.binHours).toBe(6)
    expect(issueOf(log, 'missing-period')!.message).toContain('every 6 hours')
  })

  it('irregular detections → 0 (timestamp mode)', () => {
    const log = infer(
      detectionRows([ms(2025, 3, 1, 10, 5, 1), ms(2025, 3, 1, 10, 7, 30), ms(2025, 3, 1, 11, 2), ms(2025, 3, 1, 13, 40, 9)]),
    )
    expect(log.period).toBe(0)
    expect(log.timestampMode).toBe(true)
    expect(issueOf(log, 'missing-period')!.message).toContain('timestamps')
  })

  it('sub-hour regular gaps → 0', () => {
    const rows = [0, 30, 60, 90, 120].map((m) => ({ at: ms(2025, 3, 1, 0, m), count: 1 }))
    expect(infer(rows).period).toBe(0)
  })

  it('logging gaps do not change the most common gap', () => {
    const rows = [...hourlyRows(ms(2025, 3, 1), 5), ...hourlyRows(ms(2025, 3, 4), 5)]
    expect(infer(rows).period).toBe(1)
  })

  it('a tie between gap lengths goes to the shorter gap', () => {
    // gaps: 1 h, 1 h, 24 h, 24 h
    const rows = [ms(2025, 3, 1, 0), ms(2025, 3, 1, 1), ms(2025, 3, 1, 2), ms(2025, 3, 2, 2), ms(2025, 3, 3, 2)].map((at) => ({
      at,
      count: 1,
    }))
    expect(infer(rows).period).toBe(1)
  })

  it('ignores quarantined rows when inferring', () => {
    const rows = [...dailyRows(ms(2001, 1, 1), 4), ...hourlyRows(ms(2025, 3, 1), 3)]
    const log = infer(rows)
    expect(log.period).toBe(1)
    expect(log.quarantined).toHaveLength(4)
    expect(log.bins).toHaveLength(3)
  })

  it('a single row is hourly if it has a count, a detection if not', () => {
    expect(infer([{ at: ms(2025, 3, 1, 5), count: 3 }]).period).toBe(1)
    expect(infer(detectionRows([ms(2025, 3, 1, 5, 10, 1)])).period).toBe(0)
  })

  it('a PERIOD line without a number counts as missing', () => {
    const log = one({ period: 'n/a', rows: hourlyRows(ms(2025, 3, 1), 4) }).log
    expect(log.period).toBe(1)
    expect(log.periodInferred).toBe(true)
    expect(kinds(log)).toEqual(['missing-period'])
  })

  it('no warning for a log with no rows', () => {
    const log = one(emptyLog({ period: null })).log
    expect(log.periodInferred).toBe(true)
    expect(kinds(log)).toEqual(['empty-log'])
  })

  it('an inferred PERIOD is not checked for mismatching gaps', () => {
    const rows = [0, 1, 2, 3, 4].map((h) => ({ at: ms(2025, 3, 1, h), count: 1 }))
    rows.push({ at: ms(2025, 3, 1, 5, 20), count: 1 }, { at: ms(2025, 3, 1, 6, 20), count: 1 })
    const log = infer(rows)
    expect(log.period).toBe(1)
    expect(issueOf(log, 'period-mismatch')).toBeUndefined()
  })
})

describe('declared PERIOD mismatch check (SPEC §2.5)', () => {
  /** 101 daily rows (100 gaps) at midnight; the last k rows are shifted by +1 h, +2 h, … so exactly k gaps are 25 h. */
  const shifted = (k: number): RowSpec[] =>
    Array.from({ length: 101 }, (_, i) => ({ at: ms(2025, 1, 1) + i * DAY_MS + Math.max(0, i - (100 - k)) * HOUR_MS, count: 1 }))

  it('warns when more than 5% of gaps are not multiples of the period', () => {
    const { log } = one({ period: 24, rows: shifted(6) })
    const w = issueOf(log, 'period-mismatch')!
    expect(w.level).toBe('warning')
    expect(w.count).toBe(6)
    expect(w.message).toContain('daily')
    expect(w.message).toContain('6 gaps of 100')
    expect(w.message).toContain('(6%)')
  })

  it('does not warn at exactly 5%', () => {
    const { log } = one({ period: 24, rows: shifted(5) })
    expect(issueOf(log, 'period-mismatch')).toBeUndefined()
    expect(issueOf(log, 'daily-start-not-midnight')!.count).toBe(5)
  })

  it('warns for hourly rows declared as daily', () => {
    const { log } = one({ period: 24, rows: hourlyRows(ms(2025, 3, 1), 24) })
    expect(issueOf(log, 'period-mismatch')!.message).toContain('23 gaps of 23')
  })

  it('warns for hourly rows declared as 6-hourly', () => {
    const { log } = one({ period: 6, rows: hourlyRows(ms(2025, 3, 1), 12) })
    expect(issueOf(log, 'period-mismatch')!.count).toBe(11)
  })

  it('ignores gaps that are multiples of the period (logging gaps)', () => {
    const hourly = one({ period: 1, rows: [...hourlyRows(ms(2025, 3, 1), 10), ...hourlyRows(ms(2025, 3, 4), 10)] }).log
    expect(hourly.issues).toEqual([])
    const six = one({ period: 6, rows: [...regularRows(ms(2025, 3, 1), 4, 6), ...regularRows(ms(2025, 3, 3), 4, 12)] }).log
    expect(six.issues).toEqual([])
  })

  it('uses the times as written, so off-hour rows in an hourly log are noticed', () => {
    const rows = hourlyRows(ms(2025, 3, 1), 10, () => 1)
    rows[3] = { at: ms(2025, 3, 1, 3, 25), count: 1 } // gaps 2:00→3:25 and 3:25→4:00 do not fit
    const { log } = one({ period: 1, rows })
    expect(issueOf(log, 'period-mismatch')!.count).toBe(2)
    expect(issueOf(log, 'minutes-floored')!.count).toBe(1)
  })
})

describe('timestamp mode (PERIOD 0, SPEC §2.5)', () => {
  const D = ms(2025, 3, 1, 15, 22) // download; counter clock defaults to 15:20 → window end 15:00
  const dets = [ms(2025, 3, 1, 10, 5), ms(2025, 3, 1, 10, 20), ms(2025, 3, 1, 11, 59, 59), ms(2025, 3, 1, 13, 1)]
  const ts = (o: Partial<LogSpec> = {}, times = dets) =>
    one({ period: 0, start: ms(2025, 3, 1, 10), download: D, rows: detectionRows(times), ...o })

  it('bins detections per hour inside [START hour, clock hour) and fills empty hours with 0', () => {
    const { log, text } = ts()
    expect(log.timestampMode).toBe(true)
    expect(log.binHours).toBe(1)
    expect(log.counterClockAtDownload).toBe(ms(2025, 3, 1, 15, 20))
    expect(log.bins).toEqual([
      { start: ms(2025, 3, 1, 10), count: 2, line: rowLine(text, '25-03-01,10:05:00') },
      { start: ms(2025, 3, 1, 11), count: 1, line: rowLine(text, '25-03-01,11:59:59') },
      { start: ms(2025, 3, 1, 12), count: 0, line: 0 },
      { start: ms(2025, 3, 1, 13), count: 1, line: rowLine(text, '25-03-01,13:01:00') },
      { start: ms(2025, 3, 1, 14), count: 0, line: 0 },
    ])
    expect(kinds(log)).toEqual(['timestamp-mode'])
    const n = issueOf(log, 'timestamp-mode')!
    expect(n.level).toBe('info')
    expect(n.message).toContain('Timestamp files: support is new, check results')
  })

  it('rows without a count are fine in timestamp mode', () => {
    expect(issueOf(ts().log, 'invalid-row')).toBeUndefined()
  })

  it('window start is the first detection hour when START is earlier', () => {
    const { log } = ts({ start: ms(2025, 3, 1, 8, 30) })
    expect(log.bins[0].start).toBe(ms(2025, 3, 1, 10))
    expect(log.bins.map((b) => b.count)).toEqual([2, 1, 0, 1, 0])
  })

  it('window start is the START hour when it is later; earlier detections are dropped with a warning', () => {
    const { log, text } = ts({ start: ms(2025, 3, 1, 12) })
    expect(binPairs(log)).toEqual([
      [ms(2025, 3, 1, 12), 0],
      [ms(2025, 3, 1, 13), 1],
      [ms(2025, 3, 1, 14), 0],
    ])
    const w = issueOf(log, 'timestamp-outside-window')!
    expect(w.level).toBe('warning')
    expect(w.count).toBe(3)
    expect(w.firstLine).toBe(rowLine(text, '25-03-01,10:05:00'))
    expect(w.lastLine).toBe(rowLine(text, '25-03-01,11:59:59'))
    expect(w.message).toBe('3 detections were recorded before the logging start time set on the counter (Mar 1, 2025 12:00) and were not counted.')
  })

  it('START missing or not sane → window starts at the first detection hour', () => {
    for (const start of [null, '01-01-01,00:00', '00-00-00,00:00']) {
      const { log } = ts({ start })
      expect(log.bins.map((b) => b.count)).toEqual([2, 1, 0, 1, 0])
    }
  })

  it('window end is the last detection hour + 1 h when the counter clock is not sane', () => {
    const { log } = ts({ counterClock: '00-00-00,00:00:03' })
    expect(binPairs(log)).toEqual([
      [ms(2025, 3, 1, 10), 2],
      [ms(2025, 3, 1, 11), 1],
      [ms(2025, 3, 1, 12), 0],
      [ms(2025, 3, 1, 13), 1],
    ])
    expect(kinds(log)).toEqual(['clock-reset', 'timestamp-mode'])
  })

  it('window end is the last detection hour + 1 h when the counter clock is more than 24 h from the dock times', () => {
    const { log } = ts({ counterClock: D + DAY_MS + 60_000 })
    expect(log.bins).toHaveLength(4)
  })

  it('the counter clock may be checked against either dock time', () => {
    expect(ts({ dockEnd: null }).log.bins).toHaveLength(5)
    expect(ts({ dockStart: null }).log.bins).toHaveLength(5)
    expect(ts({ dockStart: null, dockEnd: null }).log.bins).toHaveLength(4)
  })

  it('a clock exactly 24 h from the dock time still counts as within 24 h', () => {
    const { log } = ts({ dockEnd: null, counterClock: D + DAY_MS })
    // Window end = floor(Mar 2 15:22) = Mar 2 15:00, so hours 10:00 Mar 1 … 14:00 Mar 2 are filled.
    expect(log.bins).toHaveLength(29)
    expect(log.bins.reduce((s, b) => s + b.count, 0)).toBe(4)
  })

  it('detections at or after the window end are dropped with a warning', () => {
    const { log } = ts({}, [...dets, ms(2025, 3, 1, 15, 0), ms(2025, 3, 1, 15, 10)])
    expect(log.bins.map((b) => b.count)).toEqual([2, 1, 0, 1, 0])
    const w = issueOf(log, 'timestamp-outside-window')!
    expect(w.count).toBe(2)
    // The real reason: the last hour before the download was incomplete, not a detection outside the deployment.
    expect(w.message).toBe(
      '2 detections were recorded in the last hour before the download (from Mar 1, 2025 15:00). ' +
        'That hour was still incomplete, so it is left out rather than counted short, and these detections were not counted.',
    )
  })

  it('one detection in the incomplete last hour: singular wording (START 10:30, clock 14:20)', () => {
    const times = [ms(2025, 1, 1, 10, 45), ms(2025, 1, 1, 11, 10), ms(2025, 1, 1, 11, 20), ms(2025, 1, 1, 13, 5), ms(2025, 1, 1, 14, 10)]
    const { log } = one({ period: 0, start: ms(2025, 1, 1, 10, 30), download: ms(2025, 1, 1, 14, 22), counterClock: ms(2025, 1, 1, 14, 20), rows: detectionRows(times) })
    expect(binPairs(log)).toEqual([
      [ms(2025, 1, 1, 10), 1],
      [ms(2025, 1, 1, 11), 2],
      [ms(2025, 1, 1, 12), 0],
      [ms(2025, 1, 1, 13), 1],
    ])
    const w = issueOf(log, 'timestamp-outside-window')!
    expect(w.count).toBe(1)
    expect(w.message).toBe(
      '1 detection was recorded in the last hour before the download (from Jan 1, 2025 14:00). ' +
        'That hour was still incomplete, so it is left out rather than counted short, and this detection was not counted.',
    )
  })

  it('names both reasons when detections fall before the start time and in the last hour', () => {
    const { log } = ts({ start: ms(2025, 3, 1, 11) }, [...dets, ms(2025, 3, 1, 15, 10)])
    const w = issueOf(log, 'timestamp-outside-window')!
    expect(w.count).toBe(3)
    expect(w.message).toMatch(/^2 detections were recorded before the logging start time set on the counter \(Mar 1, 2025 11:00\) and were not counted\. 1 detection was recorded in the last hour before the download/)
  })

  it('START after the clock hour leaves no window: every detection is dropped', () => {
    const { log } = ts({ start: ms(2025, 3, 1, 16) })
    expect(log.bins).toEqual([])
    const w = issueOf(log, 'timestamp-outside-window')!
    expect(w.count).toBe(4)
    expect(w.message).toBe("4 detections were not counted: this log's recording period has no complete hours.")
  })

  it('warns once when a trailing count field is present and not 1; each row still counts as 1', () => {
    const { log } = one({ period: 0, start: ms(2025, 3, 1, 10), download: D, rows: detectionRows(dets, 3) })
    expect(log.bins.map((b) => b.count)).toEqual([2, 1, 0, 1, 0])
    const w = log.issues.filter((i) => i.kind === 'timestamp-count-field')
    expect(w).toHaveLength(1)
    expect(w[0].count).toBe(4)
    expect(w[0].level).toBe('warning')
  })

  it('a trailing count field of 1 is fine', () => {
    const { log } = one({ period: 0, start: ms(2025, 3, 1, 10), download: D, rows: detectionRows(dets, 1) })
    expect(kinds(log)).toEqual(['timestamp-mode'])
  })

  it('quarantines detections before 2005 or after downloadedAt + 1 h, counting rows', () => {
    // downloadedAt = 15:22:40 → limit 16:22:40.
    const extra = [ms(2001, 5, 5, 12, 0, 1), ms(2001, 5, 5, 12, 30), ms(2025, 3, 1, 16, 30)]
    const { log } = ts({}, [...dets, ...extra])
    expect(log.quarantined.map((b) => [b.start, b.count])).toEqual([
      [ms(2001, 5, 5, 12), 2],
      [ms(2025, 3, 1, 16), 1],
    ])
    expect(log.bins.map((b) => b.count)).toEqual([2, 1, 0, 1, 0])
    const q = issueOf(log, 'quarantined')!
    expect(q.count).toBe(3)
    expect(q.message).toContain('2 dated before 2005')
    expect(q.message).toContain('1 dated after the counter was downloaded')
  })

  it('sorts unsorted detections with a warning; equal times are separate detections', () => {
    const times = [dets[3], dets[0], dets[0], dets[2], dets[1]]
    const { log } = ts({}, times)
    expect(log.bins.map((b) => b.count)).toEqual([3, 1, 0, 1, 0])
    expect(issueOf(log, 'unsorted')!.count).toBe(2)
    expect(issueOf(log, 'duplicate-in-log')).toBeUndefined()
  })

  it('fills zeros for a window of exactly 400 days', () => {
    // 2024-01-01 00:00 + 400 days = 2025-02-04 00:00 (2024 is a leap year).
    const { log } = one({
      period: 0,
      counterClock: null,
      rows: detectionRows([ms(2024, 1, 1, 0, 10), ms(2025, 2, 3, 23, 30)]),
    })
    expect(log.bins).toHaveLength(400 * 24)
    expect(log.bins[0].start).toBe(ms(2024, 1, 1))
    expect(log.bins[log.bins.length - 1].start).toBe(ms(2025, 2, 3, 23))
    expect(log.bins.reduce((s, b) => s + b.count, 0)).toBe(2)
    expect(issueOf(log, 'timestamp-window-too-long')).toBeUndefined()
  })

  it('does not fill zeros for a window longer than 400 days, with a warning', () => {
    const { log } = one({
      period: 0,
      counterClock: null,
      rows: detectionRows([ms(2024, 1, 1, 0, 10), ms(2025, 2, 4, 0, 5)]),
    })
    expect(binPairs(log)).toEqual([
      [ms(2024, 1, 1), 1],
      [ms(2025, 2, 4), 1],
    ])
    const w = issueOf(log, 'timestamp-window-too-long')!
    expect(w.level).toBe('warning')
    expect(w.message).toContain('400 days')
    expect(w.message).toContain('treated as missing, not zero')
  })
})

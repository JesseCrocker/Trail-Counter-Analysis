/** The synthetic counter-file builder used by parser, pipeline and integration tests. */
import { describe, expect, it } from 'vitest'
import {
  BANNER_LINE,
  MAKER_LINE,
  buildCounterFile,
  buildCounterLines,
  clockTime,
  dockTime,
  emptyLog,
  formatRow,
  hourlyLog,
  joinLines,
  lineNumberOf,
  ms,
  rowTime,
  startTime,
  sumCounts,
  hourlyRows,
} from '../fixtures/counterText'

describe('counter text fixture builder', () => {
  it('formats times with two-digit years from UTC fields', () => {
    expect(rowTime(ms(2025, 1, 27, 14))).toBe('25-01-27,14:00')
    expect(rowTime(ms(2025, 1, 27, 14, 3, 9), true)).toBe('25-01-27,14:03:09')
    expect(dockTime(ms(2025, 4, 1, 14, 34, 14))).toBe('25-04-01 14:34:14')
    expect(clockTime(ms(2025, 4, 1, 9, 5, 7))).toBe('25-04-01,09:05:07')
    expect(startTime(ms(2024, 12, 27, 16))).toBe('24-12-27,16:00')
  })

  it('formats rows with zero-padded fields, or without count/4th field', () => {
    expect(formatRow({ at: ms(2025, 1, 27, 14), count: 27 })).toBe('25-01-27,14:00,00027,00000')
    expect(formatRow({ at: ms(2025, 1, 27, 14), count: 27, field4: null })).toBe('25-01-27,14:00,00027')
    expect(formatRow({ at: ms(2025, 1, 27, 14), count: null })).toBe('25-01-27,14:00')
    expect(formatRow('raw line')).toBe('raw line')
  })

  it('joins lines with each line-ending style and splits back to the same lines', () => {
    const lines = ['a', '', 'b', '', '', 'c', '']
    for (const eol of ['crlf', 'lf', 'cr', 'mixed'] as const) {
      expect(joinLines(lines, eol).split(/\r\n|\r|\n/)).toEqual(lines)
      expect(joinLines(lines, eol, true).split(/\r\n|\r|\n/)).toEqual([...lines, ''])
    }
    expect(joinLines(['a', 'b', 'c', 'd'], 'mixed')).toBe('a\r\nb\nc\rd')
  })

  it('fills in a well-formed default log', () => {
    const rows = hourlyRows(ms(2025, 1, 27, 14), 3, (_t, i) => i + 1)
    expect(sumCounts(rows)).toBe(6)
    const text = buildCounterFile({ logs: [hourlyLog({ from: ms(2025, 1, 27, 14), hours: 3 })] })
    expect(text).toContain('  *Stored records :00005')
    expect(text).toContain('PERIOD (1/24/0=Timestamps) :001')
    expect(text).toContain('=START(yy-mm-dd hh:mm):25-01-27,14:00')
    // default download = last row hour + 1 h + 34 min
    expect(text).toContain('=DOCK TIME (yy-mm-dd hh:mm):25-01-27 17:34:00')
    expect(text).toContain('=DOCK TIME (yy-mm-dd hh:mm):25-01-27 17:34:40')
    expect(text).toContain('=TIME (yy-mm-dd hh:mm):25-01-27,17:32:00')
    expect(text).toContain(BANNER_LINE)
    expect(text).toContain(MAKER_LINE)
    expect(lineNumberOf(text, 'END OF DATA')).toBeGreaterThan(lineNumberOf(text, (l) => l.startsWith('25-01-27,16:00')))
  })

  it('writes an empty log and a dock trailer', () => {
    const lines = buildCounterLines({ logs: [emptyLog()], dockTrailer: { storedLogs: 7 } })
    expect(lines).toContain('Did not reach START')
    expect(lines).toContain('  -no data collected')
    expect(lines).toContain('  *Stored records :00000')
    expect(lines).toContain('Stored counter logs   :7')
    expect(lines[lines.length - 1]).toBe('++ ENTER COMMAND ++>>')
  })

  it('uses only placeholder banner text (no web addresses)', () => {
    const text = buildCounterFile({ logs: [hourlyLog({ from: ms(2025, 1, 1), hours: 2 }), emptyLog()], dockTrailer: true })
    expect(text).not.toMatch(/www\.|https?:|\.net\b|\.com\b/i)
  })
})

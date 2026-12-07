/**
 * CSV formula-injection escaping (SPEC §8.3, CWE-1236) and the percent display rules shared by the report.
 */
import { describe, expect, it } from 'vitest'
import { buildCounterFile, hourlyLog, ms, utf8Bytes } from '../fixtures/counterText'
import { Engine } from '../../src/engine/Engine'
import { defaultConfig } from '../../src/lib/config'
import { toCsv } from '../../src/lib/export/csv'
import { formatPct, pctDecimals } from '../../src/lib/format'

const BOM = '﻿'
const line = (cells: (string | number)[]) => toCsv([cells], { bom: false }).replace(/\r\n$/, '')

describe('toCsv: formula injection', () => {
  it("prefixes ' to text starting with = + - @, including '-' followed by a digit", () => {
    expect(line(['=1+1', '+A1', '-A1', '@SUM(1)'])).toBe("'=1+1,'+A1,'-A1,'@SUM(1)")
    expect(line(['-1+1', '-2+3'])).toBe("'-1+1,'-2+3")
    expect(line(["-2+3+cmd|' /C calc'!A0"])).toBe("'-2+3+cmd|' /C calc'!A0")
    expect(line(["-1+cmd|' /C calc'!A0"])).toBe("'-1+cmd|' /C calc'!A0")
    // Quoting alone does not stop a spreadsheet reading a formula: the ' comes first, inside the quotes.
    expect(line(['-1+HYPERLINK("http://x.invalid","open")'])).toBe('"\'-1+HYPERLINK(""http://x.invalid"",""open"")"')
    expect(line(['-1&HYPERLINK("x","y")'])).toBe('"\'-1&HYPERLINK(""x"",""y"")"')
  })

  it('also escapes tab/CR starts, full-width signs and signs after leading spaces', () => {
    expect(line(['\tx', '\rx'])).toBe("'\tx,\"'\rx\"")
    expect(line(['＝1+1', '＋1', '－1', '＠x'])).toBe("'＝1+1,'＋1,'－1,'＠x")
    expect(line(['  =1+1', ' -2+3'])).toBe("'  =1+1,' -2+3")
  })

  it('leaves plain numbers written as text, and ordinary text, alone', () => {
    expect(line(['-5', '-12.5', '-3%', '12.5%', 'Ridge Trail', 'A-1', '2025-03-01 10:00', '−3%'])).toBe('-5,-12.5,-3%,12.5%,Ridge Trail,A-1,2025-03-01 10:00,−3%')
    expect(line([-5, 1.25])).toBe('-5,1.25')
  })

  it('escapes a crafted counter name end to end in the hourly CSV', async () => {
    const name = "-1+cmd|' /C calc'!A0"
    const text = buildCounterFile({ logs: [hourlyLog({ serial: 'CS0001', name, from: ms(2025, 1, 1, 10), hours: 1, count: () => 5 })] })
    const engine = new Engine()
    await engine.addFiles([{ name: 'x.TXT', bytes: utf8Bytes(text), addedAt: '2026-12-01T09:00:00' }])
    await engine.compute(defaultConfig())
    expect(await engine.buildHourlyCsv()).toBe(`${BOM}Site,Start,Hours,Users\r\n'${name},2025-01-01 10:00,1,5\r\n`)
  })
})

describe('formatPct / pctDecimals: coverage never rounds across 90% or 100%', () => {
  it('shows a partial coverage just under 90% below 90% (SPEC §6.1: partial = coverage < 90%)', () => {
    const v = 4579 / 5088 // 0.89996…
    expect(formatPct(v)).toBe('89.9%')
    expect(formatPct(v, 1)).toBe('89.99%')
    expect(formatPct(0.895)).toBe('89.5%')
    expect(formatPct(0.8949)).toBe('89%')
    expect(formatPct(0.9)).toBe('90%')
    expect(formatPct(0.9, 1)).toBe('90.0%')
    expect(formatPct(0.9004)).toBe('90%')
    expect(formatPct(0.998)).toBe('99.8%')
    expect(formatPct(0.004)).toBe('0.4%')
  })

  it('picks enough decimals for a rounding spreadsheet format', () => {
    expect(pctDecimals(0.5)).toBe(1)
    expect(pctDecimals(0.9)).toBe(1)
    expect(pctDecimals(0.8996)).toBe(2) // 90.0% → 89.96%
    expect(pctDecimals(4579 / 5088)).toBe(3) // 90.0% / 90.00% → 89.996%
    expect(pctDecimals(0.9996)).toBe(2) // 100.0% → 99.96%
    expect(pctDecimals(0.00004)).toBe(3) // 0.0% / 0.00% → 0.004%
    expect(pctDecimals(null)).toBe(1)
  })
})

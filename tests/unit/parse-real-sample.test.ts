/**
 * Real local sample (never committed; SPEC §1.3). Runs only when the file exists.
 *
 * Expected aggregate numbers were computed independently from the raw file with a separate
 * Python script (row regex + per-log sums), not by running this parser. Site names and serials
 * are never written here: identity checks derive values from the raw text at runtime.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseCounterText } from '../../src/lib/parse/counterFile'
import { decodeText } from '../../src/lib/parse/decode'
import { parseFile } from '../../src/lib/parse/index'
import { HOUR_MS } from '../../src/lib/types'

// Note: two spaces before the date in the file name.
const SAMPLE = fileURLToPath(new URL('../../sample-data/ShuttleFile  250403-082744.TXT', import.meta.url))
const present = existsSync(SAMPLE)

describe.skipIf(!present)('real sample file', () => {
  const bytes = present ? new Uint8Array(readFileSync(SAMPLE)) : new Uint8Array(0)
  const { text, fallback } = decodeText(bytes)
  const r = parseCounterText(text, 'sample.TXT')
  const lines = text.split(/\r\n|\r|\n/)

  /** Independent scan: the =DOCK TIME line nearest above each line starting with `marker`. */
  function dockTimesBefore(marker: string): number[] {
    const out: number[] = []
    lines.forEach((l, i) => {
      if (!l.startsWith(marker)) return
      for (let j = i - 1; j >= 0; j--) {
        const m = /^=DOCK TIME \(.*?\):(\d\d)-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)/.exec(lines[j])
        if (m) {
          const [yy, mo, d, h, mi, s] = m.slice(1).map(Number)
          out.push(Date.UTC(2000 + yy, mo - 1, d, h, mi, s))
          return
        }
      }
    })
    return out
  }

  it('decodes as UTF-8 (plain ASCII)', () => {
    expect(fallback).toBe(false)
  })

  it('finds 4 logs, the first one empty ("no data collected")', () => {
    expect(r.recognised).toBe(true)
    expect(r.issues).toEqual([])
    expect(r.logs.map((l) => l.index)).toEqual([0, 1, 2, 3])
    expect(r.logs.map((l) => l.noDataCollected)).toEqual([true, false, false, false])
  })

  it('has the independently counted bins and totals per log', () => {
    expect(r.logs.map((l) => l.bins.length)).toEqual([0, 1536, 2278, 2279])
    expect(r.logs.map((l) => l.bins.reduce((s, b) => s + b.count, 0))).toEqual([0, 4126, 3309, 3993])
    const total = r.logs.reduce((s, l) => s + l.bins.reduce((t, b) => t + b.count, 0), 0)
    expect(total).toBe(11428)
  })

  it('has no quarantined rows and only hourly, contiguous bins', () => {
    for (const l of r.logs) {
      expect(l.quarantined).toEqual([])
      expect(l.period).toBe(1)
      expect(l.periodInferred).toBe(false)
      expect(l.binHours).toBe(1)
      expect(l.rejected).toBe(false)
      for (let i = 1; i < l.bins.length; i++) expect(l.bins[i].start - l.bins[i - 1].start).toBe(HOUR_MS)
    }
  })

  it('stored records = rows + 2 in every complete log (no truncation warnings)', () => {
    for (const l of r.logs.slice(1)) expect(l.storedRecords).toBe(l.bins.length + 2)
    for (const l of r.logs) expect(l.issues.some((i) => i.kind === 'possibly-truncated')).toBe(false)
  })

  it('downloadedAt is the dock time just before "Counter log end"; downloadStartedAt the one before "Counter log start"', () => {
    const ends = dockTimesBefore('Counter log end')
    const starts = dockTimesBefore('Counter log start')
    expect(ends).toHaveLength(4)
    expect(starts).toHaveLength(4)
    expect(r.logs.map((l) => l.downloadedAt)).toEqual(ends)
    expect(r.logs.map((l) => l.downloadStartedAt)).toEqual(starts)
  })

  it('the last hourly bin is the hour before the download', () => {
    for (const l of r.logs.slice(1)) {
      expect(l.bins[l.bins.length - 1].start).toBe(Math.floor(l.downloadedAt! / HOUR_MS) * HOUR_MS - HOUR_MS)
    }
  })

  it('notes the reset counter clocks of the first two logs only', () => {
    expect(r.logs.map((l) => l.counterClockAtDownload === null)).toEqual([true, true, false, false])
    expect(r.logs.map((l) => l.issues.map((i) => i.kind).sort())).toEqual([
      ['clock-reset', 'empty-log'],
      ['clock-reset'],
      [],
      [],
    ])
  })

  it('uses only the header serial: 3 distinct serials, none equal to a banner S/N', () => {
    const serials = r.logs.map((l) => l.serial)
    expect(serials.every((s) => typeof s === 'string' && s.length > 0)).toBe(true)
    expect(new Set(serials).size).toBe(3)
    const bannerTokens = new Set([...text.matchAll(/S\/N\s*([A-Za-z0-9]+)/g)].map((m) => m[1]))
    expect(bannerTokens.size).toBeGreaterThan(0)
    for (const s of serials) expect(bannerTokens.has(s!)).toBe(false)
  })

  it('names come from the file: 3 distinct names, the empty log shares name and serial with the next log', () => {
    expect(r.logs.every((l) => l.nameFromFile)).toBe(true)
    expect(new Set(r.logs.map((l) => l.rawName)).size).toBe(3)
    expect(r.logs[0].rawName).toBe(r.logs[1].rawName)
    expect(r.logs[0].serial).toBe(r.logs[1].serial)
    for (const l of r.logs) expect(l.rawName).toBe(l.rawName.trim())
  })

  it('parseFile hashes the raw bytes and gives the same logs', async () => {
    const f = await parseFile({ name: 'sample.TXT', bytes, addedAt: '2026-12-06T10:00:00' })
    expect(f.id).toBe(createHash('sha256').update(bytes).digest('hex'))
    expect(f.size).toBe(174521)
    expect(f.logs).toEqual(r.logs)
  })
})

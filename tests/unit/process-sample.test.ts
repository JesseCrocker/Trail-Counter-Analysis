/**
 * End-to-end check on the user's real counter file, which is never committed (SPEC §1.3). Runs only when the file
 * exists locally. Expected numbers were computed independently from the raw text by a separate reference script
 * that follows SPEC §2 and §5 (rows per log, quarantine, (serial, hour) dedupe, name rule); only aggregates are
 * asserted here, so no names or serials from the file appear in this repository.
 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseFile } from '../../src/lib/parse'
import { processData } from '../../src/lib/process'
import { cfg, total } from './process-fixtures'

const SAMPLE = fileURLToPath(new URL('../../sample-data/ShuttleFile  250403-082744.TXT', import.meta.url))

describe.skipIf(!existsSync(SAMPLE))('processData on the local real sample file', () => {
  const load = () => parseFile({ name: 'sample.TXT', bytes: new Uint8Array(readFileSync(SAMPLE)), addedAt: '2026-01-01T00:00:00' })

  it('matches the independently computed aggregates', async () => {
    const parsed = await load()
    const out = processData([parsed], cfg())
    expect(out.sites).toHaveLength(3)
    expect(out.sites.map((s) => [s.bins.length, total(s.bins)]).sort((a, b) => b[0] - a[0])).toEqual([
      [2279, 3993],
      [2278, 3309],
      [1536, 4126],
    ])
    expect(out.sites.reduce((n, s) => n + s.bins.length, 0)).toBe(6093)
    expect(out.sites.reduce((n, s) => n + total(s.bins), 0)).toBe(11428)
    for (const s of out.sites) {
      expect(s.devices).toHaveLength(1)
      expect(s.hasHourly).toBe(true)
      expect(s.hasCoarse).toBe(false)
      expect(s.excluded).toEqual([])
    }
    expect(out.rawNames).toHaveLength(3)
    expect(out.fileStats).toHaveLength(1)
    expect(out.fileStats[0]).toMatchObject({ bins: 6093, newBins: 6093, duplicateBins: 0, conflictBins: 0, quarantinedBins: 0 })
    const kinds = out.issues.map((i) => i.kind)
    expect(kinds.filter((k) => k === 'empty-log')).toHaveLength(1)
    for (const k of ['dedupe-conflict', 'device-overlap', 'device-overlap-gap', 'gap', 'quarantined', 'no-serial'] as const) {
      expect(kinds.filter((x) => x === k)).toEqual([])
    }
  })

  it('treats a second copy of the download (different file id) as fully already loaded', async () => {
    const a = await load()
    const b = { ...a, id: `${a.id}-copy`, name: 'sample copy.TXT' }
    const out = processData([a, b], cfg())
    expect(out.fileStats[1]).toMatchObject({ bins: 6093, newBins: 0, duplicateBins: 6093, conflictBins: 0 })
    expect(out.sites.reduce((n, s) => n + total(s.bins), 0)).toBe(11428)
  })
})

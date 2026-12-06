/**
 * Uses the user's real counter file when it exists locally (never committed; SPEC §1.3). Only aggregate facts are
 * asserted: the byte size (174,521, read independently with `ls -l`), and hashes computed here with node:crypto.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import type { ValidateResult } from '../../src/lib/config'
import { planIngest, sniffContent } from '../../src/lib/ingest'
import { buildProjectZip } from '../../src/lib/project'
import { CONFIG_FORMAT, type ProjectConfig } from '../../src/lib/types'

const SAMPLE = resolve(__dirname, '../../sample-data/ShuttleFile  250403-082744.TXT')
const accept = (input: unknown): ValidateResult => ({ ok: true, config: input as ProjectConfig, warnings: [] })

describe.skipIf(!existsSync(SAMPLE))('real sample file', () => {
  const bytes = () => new Uint8Array(readFileSync(SAMPLE))
  const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

  it('is sniffed as text and offered as a counter file from a folder drop', async () => {
    const b = bytes()
    expect(b.length).toBe(174_521)
    expect(statSync(SAMPLE).size).toBe(174_521)
    expect(sniffContent(b)).toBe('text')
    const plan = await planIngest(
      [
        { path: `Counters/${basename(SAMPLE)}`, bytes: b },
        { path: 'Counters/.DS_Store', bytes: new Uint8Array([0, 0, 0, 1, 0x42, 0x75, 0x64, 0x31]) },
      ],
      accept,
    )
    expect(plan.counterCandidates).toHaveLength(1)
    expect(plan.counterCandidates[0].name).toBe(basename(SAMPLE))
    expect(plan.counterCandidates[0].bytes).toEqual(b)
    expect(plan.rejected).toEqual([])
  })

  it('round-trips through a project zip byte for byte', async () => {
    const b = bytes()
    const config: ProjectConfig = {
      format: CONFIG_FORMAT,
      formatVersion: 1,
      projectName: 'Real sample',
      files: [],
      knownCounterNames: [],
      siteAliases: {},
      sites: {},
      exclusions: [],
      season: { preset: 'calendar', startMonth: 1, startDay: 1, endMonth: 12, endDay: 31, weekStart: 'season' },
      dismissedSuggestions: [],
    }
    const built = buildProjectZip([{ name: basename(SAMPLE), bytes: b, sha256: sha(b), addedAt: '2026-12-06T10:00:00' }], config, {
      savedAt: '2026-12-06T10:15:00',
      appVersion: '0.1.0',
      counterNames: [],
    })
    // The double space in the file name is kept.
    expect(built.config.files[0].path).toBe(`data/${basename(SAMPLE)}`)
    expect(built.config.files[0].size).toBe(174_521)
    expect(unzipSync(built.zip)[built.config.files[0].path]).toEqual(b)

    const plan = await planIngest([{ path: 'real-sample-project.zip', bytes: built.zip }], accept)
    expect(plan.project?.files).toHaveLength(1)
    expect(plan.project?.files[0].problem).toBeUndefined()
    const restored = plan.project?.files[0].bytes ?? new Uint8Array(0)
    expect(restored.length).toBe(174_521)
    expect(sha(restored)).toBe(sha(b))
  })
})

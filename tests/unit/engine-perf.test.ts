/**
 * Engine end-to-end performance (SPEC §9 budget, measured with generous margins for slower CI machines):
 * 1,000,000 hourly bins as counter text (10 counters × 100,000 hours ≈ 11.4 years each, in 5 files of 2 counters)
 * → addFiles (hash + parse) + compute (process, analyse, suggest) < 8 s; an exclusion-only change < 2 s.
 * Counts are synthetic (deterministic LCG); names and serials are invented.
 */
import { describe, expect, it } from 'vitest'
import { buildCounterFile, hourlyLog, ms, utf8Bytes } from '../fixtures/counterText'
import { Engine } from '../../src/engine/Engine'
import { addExclusion, defaultConfig, exclusionFromDays } from '../../src/lib/config'
import type { EngineFileInput } from '../../src/engine/protocol'

const COUNTERS = 10
const HOURS = 100_000
const START = ms(2014, 1, 1)

function counterFiles(): EngineFileInput[] {
  const out: EngineFileInput[] = []
  for (let f = 0; f < COUNTERS / 2; f++) {
    const logs = [0, 1].map((k) => {
      const i = f * 2 + k
      let seed = 1234 + i * 7919
      return hourlyLog({
        serial: `PF${String(i).padStart(4, '0')}`,
        name: `Perf Trail ${i}`,
        from: START,
        hours: HOURS,
        count: (t) => {
          seed = (seed * 1103515245 + 12345) & 0x7fffffff
          const h = new Date(t).getUTCHours()
          return h < 6 ? 0 : seed % 30
        },
      })
    })
    out.push({ name: `perf-${f}.TXT`, bytes: utf8Bytes(buildCounterFile({ logs })), addedAt: '2026-12-01T09:00:00' })
  }
  return out
}

describe('Engine performance', () => {
  it('adds and computes 1,000,000 hourly bins in < 8 s; an exclusion change recomputes in < 2 s', { timeout: 120_000 }, async () => {
    const inputs = counterFiles()
    const engine = new Engine()

    const t0 = performance.now()
    const added = await engine.addFiles(inputs)
    const config = defaultConfig()
    const snap = await engine.compute(config)
    const firstMs = performance.now() - t0

    expect(added.added).toHaveLength(COUNTERS / 2)
    expect(snap.sites).toHaveLength(COUNTERS)
    expect(snap.hourlyRows).toBe(COUNTERS * HOURS)
    expect(snap.analysis.scopes).toHaveLength(COUNTERS + 1)
    expect(firstMs).toBeLessThan(8000)

    const t1 = performance.now()
    const excluded = await engine.compute(
      addExclusion(config, exclusionFromDays({ kind: 'site', name: 'Perf Trail 3' }, '2016-06-01', '2016-06-30', 'Counter moved')),
    )
    const exclusionMs = performance.now() - t1

    expect(excluded.rev).toBe(snap.rev + 1)
    expect(excluded.sites.find((s) => s.site === 'Perf Trail 3')?.excludedBins).toBe(30 * 24)
    expect(engine.runs.parse).toBe(COUNTERS / 2)
    expect(engine.runs.process).toBe(2)
    expect(exclusionMs).toBeLessThan(2000)
    // eslint-disable-next-line no-console
    console.info(`engine perf: first ${firstMs.toFixed(0)} ms, exclusion change ${exclusionMs.toFixed(0)} ms`)
  })
})

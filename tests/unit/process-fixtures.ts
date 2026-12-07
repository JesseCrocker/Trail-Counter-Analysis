/**
 * Builders for ParsedFile / CounterLog objects used by the config and pipeline tests.
 * Synthetic only: invented names ("Example Trail", "Ridge Loop", …) and serials ("AB12CD", …).
 */
import { defaultConfig } from '../../src/lib/config'
import { makeMs } from '../../src/lib/time'
import { HOUR_MS, type CounterLog, type ParsedFile, type ParseIssue, type ProjectConfig, type RawBin } from '../../src/lib/types'

export const H = HOUR_MS
export const D = 24 * HOUR_MS

/** Naive timestamp shorthand (month 1-12). */
export const t = (y: number, m: number, d: number, h = 0): number => makeMs(y, m, d, h)

/** Consecutive bins of `stepHours` starting at `start`, with the given counts. Lines start at `firstLine`. */
export function series(start: number, counts: number[], stepHours = 1, firstLine = 100): RawBin[] {
  return counts.map((count, i) => ({ start: start + i * stepHours * H, count, line: firstLine + i }))
}

/** `n` hourly bins starting at `start`, every count = `value` (or value(i)). */
export function hours(start: number, n: number, value: number | ((i: number) => number) = 1): RawBin[] {
  const out: RawBin[] = []
  for (let i = 0; i < n; i++) out.push({ start: start + i * H, count: typeof value === 'number' ? value : value(i), line: 100 + i })
  return out
}

export interface LogOpts {
  rawName?: string
  serial?: string | null
  binHours?: number
  downloadedAt?: number | null
  bins?: RawBin[]
  quarantined?: RawBin[]
  noDataCollected?: boolean
  rejected?: boolean
  issues?: ParseIssue[]
}

export function log(index: number, o: LogOpts = {}): CounterLog {
  const binHours = o.binHours ?? 1
  return {
    index,
    rawName: o.rawName ?? 'Example Trail',
    nameFromFile: true,
    serial: o.serial === undefined ? 'AB12CD' : o.serial,
    mode: null,
    storedRecords: null,
    period: binHours,
    periodInferred: false,
    binHours,
    timestampMode: false,
    startSetting: null,
    downloadStartedAt: null,
    downloadedAt: o.downloadedAt === undefined ? t(2025, 6, 1) : o.downloadedAt,
    counterClockAtDownload: null,
    noDataCollected: o.noDataCollected ?? false,
    bins: o.bins ?? [],
    quarantined: o.quarantined ?? [],
    rejected: o.rejected ?? false,
    issues: o.issues ?? [],
  }
}

export function file(id: string, logs: CounterLog[], o: { name?: string; recognised?: boolean; issues?: ParseIssue[] } = {}): ParsedFile {
  return {
    id,
    name: o.name ?? `${id}.TXT`,
    size: 1000,
    addedAt: '2026-01-01T10:00:00',
    logs,
    issues: o.issues ?? [],
    recognised: o.recognised ?? true,
  }
}

/** Default config with optional overrides. */
export function cfg(over: Partial<ProjectConfig> = {}): ProjectConfig {
  return { ...defaultConfig(), ...over }
}

/** Sum of values. */
export function total(bins: { value: number }[]): number {
  return bins.reduce((a, b) => a + b.value, 0)
}

/** Seeded PRNG (mulberry32) for property tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = a
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

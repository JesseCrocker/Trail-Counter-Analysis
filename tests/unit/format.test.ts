import { describe, expect, it } from 'vitest'
import { formatPct } from '../../src/lib/format'

describe('formatPct', () => {
  it('rounds to the requested digits', () => {
    expect(formatPct(0.45)).toBe('45%')
    expect(formatPct(0.4567, 1)).toBe('45.7%')
    expect(formatPct(1)).toBe('100%')
    expect(formatPct(0)).toBe('0%')
    expect(formatPct(0.9949)).toBe('99%')
  })

  it('never shows a share below 100% as "100%"', () => {
    expect(formatPct(0.998)).toBe('99.8%')
    expect(formatPct(0.995)).toBe('99.5%')
    expect(formatPct(0.99999)).toBe('99.9%')
    expect(formatPct(0.9996, 1)).toBe('99.96%')
  })

  it('never shows a share above 0 as "0%"', () => {
    expect(formatPct(0.004)).toBe('0.4%')
    expect(formatPct(0.0004, 1)).toBe('0.04%')
    expect(formatPct(0.00001)).toBe('<0.1%')
  })

  it('shows a dash for missing values', () => {
    expect(formatPct(null)).toBe('–')
    expect(formatPct(undefined)).toBe('–')
    expect(formatPct(Number.NaN)).toBe('–')
  })
})

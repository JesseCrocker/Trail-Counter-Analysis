/** validateConfig keeps unknown keys for round-tripping, but never a hostile, over-deep one (defence in depth). */
import { describe, expect, it } from 'vitest'
import { defaultConfig, MAX_UNKNOWN_DEPTH, validateConfig } from '../../src/lib/config'

function nested(depth: number): unknown {
  let v: unknown = 'leaf'
  for (let i = 0; i < depth; i++) v = { x: v }
  return v
}

describe('validateConfig: unknown keys', () => {
  it('keeps ordinary unknown keys unchanged', () => {
    const r = validateConfig({ ...defaultConfig(), futureSetting: { a: [1, 2, { b: 'c' }] } })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.config.futureSetting).toEqual({ a: [1, 2, { b: 'c' }] })
  })

  it('keeps a value nested exactly at the limit', () => {
    const r = validateConfig({ ...defaultConfig(), deep: nested(MAX_UNKNOWN_DEPTH) })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.config.deep).toEqual(nested(MAX_UNKNOWN_DEPTH))
  })

  it('drops an over-deep unknown key with a plain-language warning instead of failing later', () => {
    const r = validateConfig({ ...defaultConfig(), hostile: nested(5000) })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect('hostile' in r.config).toBe(false)
    expect(r.warnings.some((w) => w.includes('"hostile"') && w.includes('left out'))).toBe(true)
    // The rest of the config is intact and can be cloned/serialised.
    expect(() => structuredClone(r.config)).not.toThrow()
    expect(() => JSON.stringify(r.config)).not.toThrow()
  })
})

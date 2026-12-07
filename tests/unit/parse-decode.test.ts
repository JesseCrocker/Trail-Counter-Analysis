import { describe, expect, it } from 'vitest'
import { decodeText } from '../../src/lib/parse/decode'
import { latin1Bytes, utf8Bytes } from '../fixtures/counterText'

const enc = (s: string) => new TextEncoder().encode(s)

describe('decodeText', () => {
  it('decodes plain ASCII as UTF-8 without fallback', () => {
    expect(decodeText(enc('25-01-27,14:00,00027,00000\r\n'))).toEqual({
      text: '25-01-27,14:00,00027,00000\r\n',
      fallback: false,
    })
  })

  it('decodes multi-byte UTF-8 (accented names) without fallback', () => {
    const r = decodeText(enc('  *Counter name   :Côte Brûlée'))
    expect(r.fallback).toBe(false)
    expect(r.text).toBe('  *Counter name   :Côte Brûlée')
  })

  it('strips a UTF-8 BOM', () => {
    const r = decodeText(utf8Bytes('PERIOD (1/24/0=Timestamps) :001', true))
    expect(r.fallback).toBe(false)
    expect(r.text).toBe('PERIOD (1/24/0=Timestamps) :001')
    expect(r.text.charCodeAt(0)).toBe(0x50) // "P", not U+FEFF
  })

  it('falls back to latin1 when the bytes are not valid UTF-8', () => {
    // "Côte" in latin1: 0xF4 is not valid UTF-8 on its own.
    const r = decodeText(latin1Bytes('Name :Côte'))
    expect(r.fallback).toBe(true)
    expect(r.text).toBe('Name :Côte')
  })

  it('latin1 fallback maps every byte to the same code point (not windows-1252)', () => {
    const bytes = new Uint8Array([0x41, 0x80, 0x9f, 0xe9, 0xff])
    const r = decodeText(bytes)
    expect(r.fallback).toBe(true)
    expect([...r.text].map((c) => c.charCodeAt(0))).toEqual([0x41, 0x80, 0x9f, 0xe9, 0xff])
  })

  it('strips the BOM before a latin1 fallback too', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x41, 0xe9])
    const r = decodeText(bytes)
    expect(r.fallback).toBe(true)
    expect(r.text).toBe('Aé')
  })

  it('removes stray NUL bytes (some terminal programs insert them when saving a download)', () => {
    const r = decodeText(enc('\0  *Counter name   :\0Example Trail\r\n25-01-27,\x0014:00,00027,00000\r\n\0'))
    expect(r).toEqual({ text: '  *Counter name   :Example Trail\r\n25-01-27,14:00,00027,00000\r\n', fallback: false })
  })

  it('removes NUL bytes on the latin1 fallback path too, keeping the other bytes', () => {
    const r = decodeText(new Uint8Array([0x00, 0x43, 0xf4, 0x00, 0x74, 0x65, 0x00]))
    expect(r).toEqual({ text: 'Côte', fallback: true })
  })

  it('removes NUL bytes after a BOM, and a file of only NUL bytes decodes to empty text', () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x00, 0x41]))).toEqual({ text: 'A', fallback: false })
    expect(decodeText(new Uint8Array(10))).toEqual({ text: '', fallback: false })
  })

  it('handles empty input', () => {
    expect(decodeText(new Uint8Array(0))).toEqual({ text: '', fallback: false })
  })

  it('decodes long latin1 input completely (beyond internal chunk sizes)', () => {
    const n = 50_001
    const bytes = new Uint8Array(n).fill(0x61)
    bytes[0] = 0xe9
    bytes[n - 1] = 0xe8
    const r = decodeText(bytes)
    expect(r.fallback).toBe(true)
    expect(r.text.length).toBe(n)
    expect(r.text[0]).toBe('é')
    expect(r.text[n - 1]).toBe('è')
    expect(r.text.slice(1, -1)).toBe('a'.repeat(n - 2))
  })
})

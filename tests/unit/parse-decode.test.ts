import { describe, expect, it } from 'vitest'
import { decodeText, sniffKind } from '../../src/lib/parse/decode'
import { buildCounterFile, hourlyLog, latin1Bytes, ms, utf8Bytes } from '../fixtures/counterText'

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

describe('sniffKind', () => {
  it('detects zip by local-file-header magic', () => {
    expect(sniffKind(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]))).toBe('zip')
  })

  it('detects an empty zip by end-of-central-directory magic', () => {
    expect(sniffKind(new Uint8Array([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0]))).toBe('zip')
  })

  it('does not treat other PK-prefixed bytes as zip', () => {
    expect(sniffKind(enc('PK is a text file'))).toBe('text')
  })

  it('classifies a synthetic counter file as text for every line ending', () => {
    for (const eol of ['crlf', 'lf', 'cr', 'mixed'] as const) {
      const text = buildCounterFile({ logs: [hourlyLog({ from: ms(2025, 1, 1), hours: 24 })], eol })
      expect(sniffKind(enc(text))).toBe('text')
    }
  })

  it('classifies empty input as text (the parser then rejects it)', () => {
    expect(sniffKind(new Uint8Array(0))).toBe('text')
  })

  it('classifies anything with a NUL byte in the first 64 KiB as binary', () => {
    const b = enc('hello world')
    b[5] = 0
    expect(sniffKind(b)).toBe('binary')
  })

  it('only inspects the first 64 KiB', () => {
    const b = new Uint8Array(70 * 1024).fill(0x41)
    b[66 * 1024] = 0
    expect(sniffKind(b)).toBe('text')
    b[64 * 1024 - 1] = 0
    expect(sniffKind(b)).toBe('binary')
  })

  it('classifies mostly-control-character data as binary', () => {
    const b = new Uint8Array(1000).fill(0x41)
    for (let i = 0; i < 100; i++) b[i * 10] = 0x01 // 10% control characters
    expect(sniffKind(b)).toBe('binary')
  })

  it('tolerates a few stray control characters', () => {
    const b = new Uint8Array(1000).fill(0x41)
    for (let i = 0; i < 10; i++) b[i * 100] = 0x1b // 1%
    expect(sniffKind(b)).toBe('text')
  })

  it('accepts UTF-8 and lightly accented latin1 text', () => {
    expect(sniffKind(enc('Côte Brûlée — 25-01-27,14:00,00001'))).toBe('text')
    expect(sniffKind(latin1Bytes('Name :Côte\r\n25-01-27,14:00,00001\r\n'))).toBe('text')
  })

  it('rejects data dominated by high bytes that is not UTF-8', () => {
    const b = new Uint8Array(1000)
    for (let i = 0; i < b.length; i++) b[i] = 0x80 + ((i * 37) % 0x7f)
    expect(sniffKind(b)).toBe('binary')
  })

  it('classifies typical image headers as binary', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52])
    expect(sniffKind(png)).toBe('binary')
  })
})

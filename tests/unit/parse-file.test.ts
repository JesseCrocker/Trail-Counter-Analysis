/** Parser: file-level entry point (hash, decode, parse; never throws for bad content). */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as parseIndex from '../../src/lib/parse/index'
import { parseFile } from '../../src/lib/parse/index'
import { buildCounterFile, hourlyLog, latin1Bytes, ms, utf8Bytes } from '../fixtures/counterText'

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const addedAt = '2026-12-06T10:00:00'

describe('parseFile', () => {
  const text = buildCounterFile({
    logs: [
      hourlyLog({ serial: 'AB12CD', name: 'Example Trail', from: ms(2025, 3, 1), hours: 4, count: () => 2 }),
      hourlyLog({ serial: 'EF34GH', name: 'Ridge Loop', from: ms(2025, 3, 1), hours: 2, count: () => 5 }),
    ],
    dockTrailer: true,
  })

  it('hashes, decodes and parses a counter file', async () => {
    const bytes = utf8Bytes(text)
    const f = await parseFile({ name: 'Example download.TXT', bytes, addedAt })
    expect(f.id).toBe(sha(bytes))
    expect(f.id).toMatch(/^[0-9a-f]{64}$/)
    expect(f.name).toBe('Example download.TXT')
    expect(f.size).toBe(bytes.length)
    expect(f.addedAt).toBe(addedAt)
    expect(f.recognised).toBe(true)
    expect(f.issues).toEqual([])
    expect(f.logs.map((l) => [l.rawName, l.bins.reduce((s, b) => s + b.count, 0)])).toEqual([
      ['Example Trail', 8],
      ['Ridge Loop', 10],
    ])
  })

  it('identical bytes give the same id; different bytes a different id', async () => {
    const a = await parseFile({ name: 'a.TXT', bytes: utf8Bytes(text), addedAt })
    const b = await parseFile({ name: 'b.TXT', bytes: utf8Bytes(text), addedAt })
    const c = await parseFile({ name: 'a.TXT', bytes: utf8Bytes(text + '\r\n'), addedAt })
    expect(a.id).toBe(b.id)
    expect(c.id).not.toBe(a.id)
  })

  it('parses a file with a UTF-8 BOM the same way (but hashes the raw bytes)', async () => {
    const plain = await parseFile({ name: 'f.TXT', bytes: utf8Bytes(text), addedAt })
    const bomBytes = utf8Bytes(text, true)
    const bom = await parseFile({ name: 'f.TXT', bytes: bomBytes, addedAt })
    expect(bom.logs).toEqual(plain.logs)
    expect(bom.issues).toEqual([])
    expect(bom.id).toBe(sha(bomBytes))
    expect(bom.size).toBe(plain.size + 3)
  })

  it('falls back to latin1 with an info note at file level', async () => {
    const latin = buildCounterFile({ logs: [hourlyLog({ name: 'Côte Brûlée', from: ms(2025, 3, 1), hours: 2 })] })
    const f = await parseFile({ name: 'f.TXT', bytes: latin1Bytes(latin), addedAt })
    expect(f.recognised).toBe(true)
    expect(f.logs[0].rawName).toBe('Côte Brûlée')
    expect(f.issues).toHaveLength(1)
    expect(f.issues[0].kind).toBe('decode-fallback')
    expect(f.issues[0].level).toBe('info')
    expect(f.issues[0].logIndex).toBeUndefined()
  })

  it('ignores stray NUL bytes anywhere in the file: same logs as without them, file id from the original bytes', async () => {
    // Some terminal programs that save a dock download insert NUL bytes, e.g. right after a ":" in the dock's menu
    // screen. Put them before every value, at line starts and inside data rows, where they would otherwise end up in
    // the counter name or stop rows from being read.
    const clean = await parseFile({ name: 'clean.TXT', bytes: utf8Bytes(text), addedAt })
    const withNul = text
      .replace(/:(?=\S)/g, ':\0')
      .replace(/^/gm, '\0')
      .replace(/(\d\d-\d\d-\d\d),/g, '$1,\0')
    expect((withNul.match(/\0/g) ?? []).length).toBeGreaterThan(50)
    const bytes = utf8Bytes(withNul)
    const f = await parseFile({ name: 'clean.TXT', bytes, addedAt })
    expect(f.id).toBe(sha(bytes))
    expect(f.id).not.toBe(clean.id)
    expect(f.size).toBe(bytes.length)
    expect(f.recognised).toBe(true)
    expect(f.issues).toEqual([])
    expect(f.logs).toEqual(clean.logs)
    expect(f.logs.map((l) => [l.rawName, l.bins.length])).toEqual([
      ['Example Trail', 4],
      ['Ridge Loop', 2],
    ])
  })

  it('reads UTF-8 names without a fallback note', async () => {
    const utf = buildCounterFile({ logs: [hourlyLog({ name: 'Côte Brûlée', from: ms(2025, 3, 1), hours: 2 })] })
    const f = await parseFile({ name: 'f.TXT', bytes: utf8Bytes(utf), addedAt })
    expect(f.logs[0].rawName).toBe('Côte Brûlée')
    expect(f.issues).toEqual([])
  })

  for (const [label, bytes] of [
    ['empty', new Uint8Array(0)],
    ['binary', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0xff, 0xfe, 0x00, 0x01])],
    ['a zip header', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0x08, 0])],
    ['plain prose', new TextEncoder().encode('Dear park staff,\nplease find attached the report.\n')],
  ] as const) {
    it(`never throws for ${label} content: recognised=false with a not-recognised error`, async () => {
      const f = await parseFile({ name: 'x.bin', bytes, addedAt })
      expect(f.recognised).toBe(false)
      expect(f.logs).toEqual([])
      expect(f.size).toBe(bytes.length)
      expect(f.id).toBe(sha(bytes))
      const err = f.issues.find((i) => i.kind === 'not-recognised')!
      expect(err.level).toBe('error')
      expect(err.message).toContain('Not a recognised counter file')
    })
  }

  it('re-exports the parser helpers', () => {
    expect(typeof parseIndex.parseCounterText).toBe('function')
    expect(typeof parseIndex.decodeText).toBe('function')
  })
})

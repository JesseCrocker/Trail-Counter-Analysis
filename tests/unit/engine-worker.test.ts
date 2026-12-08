/**
 * Worker protocol: src/engine/client.ts talking to the real src/engine/worker.ts through a fake Worker that delivers
 * messages asynchronously with structuredClone (including transfer lists, so detaching behaves as in a browser).
 * Also: the in-process fallback when Worker is missing, error replies, and fatal worker failure.
 */
import { unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEngine } from '../../src/engine/client'
import type { EngineApi, EngineRequest, EngineResponse } from '../../src/engine/protocol'
import { defaultConfig, SEASON_PRESETS, setSeason } from '../../src/lib/config'
import { generateSampleFiles } from '../../src/lib/sample'

const enc = new TextEncoder()
const ADDED_AT = '2026-12-01T09:00:00'

interface Scope {
  onmessage: ((ev: { data: EngineRequest }) => void) | null
  postMessage(msg: EngineResponse, opts?: { transfer?: Transferable[] }): void
  peer: FakeWorker | null
  /** Replies as the worker passed them to postMessage (the worker-side originals). */
  posted: EngineResponse[]
}

class FakeWorker {
  static last: FakeWorker | null = null
  onmessage: ((ev: { data: EngineResponse }) => void) | null = null
  onerror: ((ev: { message: string; preventDefault(): void }) => void) | null = null
  onmessageerror: (() => void) | null = null
  terminated = false
  readonly url: string
  readonly options: unknown
  constructor(
    url: URL,
    options: unknown,
    private scope: Scope,
  ) {
    this.url = String(url)
    this.options = options
    scope.peer = this
    FakeWorker.last = this
  }
  postMessage(msg: EngineRequest, transfer: Transferable[] = []) {
    if (this.terminated) return
    const data = structuredClone(msg, { transfer })
    setTimeout(() => this.scope.onmessage?.({ data }), 0)
  }
  terminate() {
    this.terminated = true
  }
  /** Simulate an uncaught error in the worker. */
  crash(message: string) {
    this.onerror?.({ message, preventDefault: () => undefined })
  }
}

function makeScope(): Scope {
  const scope: Scope = {
    onmessage: null,
    peer: null,
    posted: [],
    postMessage(msg, opts) {
      scope.posted.push(msg)
      const data = structuredClone(msg, { transfer: opts?.transfer ?? [] })
      const peer = scope.peer
      setTimeout(() => {
        if (peer && !peer.terminated) peer.onmessage?.({ data })
      }, 0)
    },
  }
  return scope
}

let scope: Scope

/** Fresh worker module (and Engine) wired to a fake Worker; returns the client. */
async function workerClient(options?: Parameters<typeof createEngine>[0]): Promise<EngineApi> {
  scope = makeScope()
  vi.stubGlobal('self', scope)
  const s = scope
  vi.stubGlobal(
    'Worker',
    class extends FakeWorker {
      constructor(url: URL, opts: unknown) {
        super(url, opts, s)
      }
    },
  )
  vi.resetModules()
  await import('../../src/engine/worker')
  const { createEngine: create } = await import('../../src/engine/client')
  return create(options)
}

function sampleInputs() {
  return generateSampleFiles().map((f) => ({ name: f.name, bytes: enc.encode(f.text), addedAt: ADDED_AT }))
}

beforeEach(() => {
  FakeWorker.last = null
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('engine client + worker', () => {
  it('creates a module worker from worker.ts', async () => {
    await workerClient()
    // Tests run unbundled, where Vite's `?worker&inline` wrapper points at the dev URL. The production build's
    // blob: worker is checked by the E2E test.
    expect(FakeWorker.last?.url).toMatch(/\/src\/engine\/worker\.ts\?worker_file&type=module$/)
    expect(FakeWorker.last?.options).toEqual({ type: 'module' })
  })

  it('adds files (transferring their buffers), computes and builds exports', async () => {
    const engine = await workerClient()
    const inputs = sampleInputs()
    const sizes = inputs.map((i) => i.bytes.length)
    const res = await engine.addFiles(inputs)
    expect(res.added.map((f) => f.size)).toEqual(sizes)
    // Transferred: the caller's arrays are detached.
    expect(inputs.every((i) => i.bytes.length === 0)).toBe(true)

    const snap = await engine.compute(defaultConfig())
    expect(snap.files).toHaveLength(2)
    expect(snap.sites.map((s) => s.site)).toEqual(['Nordic Loop', 'Ridge Trail', 'Ridge Trial', 'Valley Path'])

    const wb = await engine.buildWorkbook({ includeHourly: false, generatedAt: '2026-12-06T10:00:00' })
    expect(wb).toBeInstanceOf(Uint8Array)
    expect(Object.keys(unzipSync(wb))).toContain('xl/worksheets/sheet1.xml')
    // The workbook's buffer was transferred out of the worker (moved, not copied).
    const last = scope.posted[scope.posted.length - 1]
    expect(last.ok && (last.result as Uint8Array).byteLength).toBe(0)

    const { zip, config } = await engine.buildProjectZip({ savedAt: '2026-12-06T10:15:30' })
    expect(config.files).toHaveLength(2)
    expect(Object.keys(unzipSync(zip))).toContain('config.json')
    expect((await engine.buildHourlyCsv()).startsWith('﻿Site,Start,Hours,Users\r\n')).toBe(true)
  })

  it('copies instead of transferring when asked to, and copies partial views', async () => {
    const engine = await workerClient({ transferInputs: false })
    const inputs = sampleInputs()
    await engine.addFiles(inputs)
    expect(inputs.every((i) => i.bytes.length > 0)).toBe(true)

    const engine2 = await workerClient()
    const [f] = generateSampleFiles()
    const body = enc.encode(f.text)
    const big = new Uint8Array(body.length + 10)
    big.set(body, 5)
    const view = big.subarray(5, 5 + body.length)
    const res = await engine2.addFiles([{ name: f.name, bytes: view, addedAt: ADDED_AT }])
    expect(res.added).toHaveLength(1)
    expect(big.length).toBe(body.length + 10) // the larger buffer was not detached
    expect(view.length).toBe(body.length)
  })

  it('refuses to send an input that was already transferred', async () => {
    const engine = await workerClient()
    const inputs = sampleInputs()
    await engine.addFiles(inputs)
    await expect(engine.addFiles(inputs)).rejects.toThrow(/already handed to the engine/)
  })

  it('returns the very same snapshot object for identical inputs, and a new one after a change', async () => {
    const engine = await workerClient()
    await engine.addFiles(sampleInputs())
    const config = defaultConfig()
    const a = await engine.compute(config)
    const b = await engine.compute(structuredClone(config))
    expect(b).toBe(a)
    const replies = scope.posted.filter((m) => m.ok && m.result && typeof m.result === 'object' && 'unchangedRev' in m.result)
    expect(replies).toHaveLength(1)
    const c = await engine.compute(setSeason(config, { ...config.season, preset: 'winter', ...SEASON_PRESETS.winter }))
    expect(c).not.toBe(a)
    expect(c.rev).toBe(a.rev + 1)
    const d = await engine.compute(config)
    expect(d.rev).toBe(c.rev + 1)
  })

  it('passes engine errors back as rejections and keeps working', async () => {
    const engine = await workerClient()
    await expect(engine.buildWorkbook({ includeHourly: false, generatedAt: '2026-12-06T10:00:00' })).rejects.toThrow(/Nothing has been calculated/)
    await engine.addFiles(sampleInputs())
    expect((await engine.compute(defaultConfig())).files).toHaveLength(2)
  })

  it('answers unknown methods with an error', async () => {
    await workerClient()
    const replies: EngineResponse[] = []
    const peer = FakeWorker.last!
    peer.onmessage = (ev) => replies.push(ev.data)
    peer.postMessage({ id: 99, method: 'explode' as EngineRequest['method'], args: [] })
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    expect(replies[0]).toEqual({ id: 99, ok: false, error: 'Unknown engine request: explode' })
  })

  it('rejects pending and later calls when the worker fails fatally', async () => {
    const engine = await workerClient()
    const pending = engine.addFiles(sampleInputs())
    FakeWorker.last!.crash('out of memory')
    await expect(pending).rejects.toThrow(/stopped working \(out of memory\)\. Reload the page/)
    expect(FakeWorker.last!.terminated).toBe(true)
    await expect(engine.compute(defaultConfig())).rejects.toThrow(/stopped working/)
  })
})

describe('engine client without Web Workers', () => {
  it('falls back to an in-process engine', async () => {
    vi.stubGlobal('Worker', undefined)
    const engine = createEngine()
    const inputs = sampleInputs()
    const res = await engine.addFiles(inputs)
    expect(res.added).toHaveLength(2)
    expect(inputs[0].bytes.length).toBeGreaterThan(0)
    const a = await engine.compute(defaultConfig())
    expect(await engine.compute(defaultConfig())).toBe(a)
    expect(a.analysis.scopes[0].label).toBe('All sites')
  })
})

/**
 * Main-thread engine client (SPEC §9). `createEngine()` returns an EngineApi backed by the module worker
 * (worker.ts) when Web Workers exist, or by an in-process Engine (loaded lazily) otherwise, e.g. under Node.
 *
 * The production build inlines the worker and starts it from a blob: URL (Vite's `?worker&inline`). A worker loaded
 * from its own URL takes its Content-Security-Policy from its own response headers, and the static host sends none,
 * so it would run with no CSP at all. A blob: worker inherits the page's policy instead, including
 * `connect-src 'none'` (SPEC §1.2). The dev server still serves the worker from its own URL.
 *
 * Input bytes: addFiles() TRANSFERS each input's ArrayBuffer to the worker instead of copying it, because inputs
 * come from File.arrayBuffer() / freshly unzipped or encoded data that the caller doesn't need afterwards. After the
 * call those Uint8Arrays are detached (length 0): don't reuse them. An input that is a view into part of a larger
 * buffer (or a SharedArrayBuffer) is copied first, so the larger buffer is never detached. Pass
 * `{ transferInputs: false }` to createEngine() to always copy instead. Reusing an already-transferred input fails
 * with a clear error rather than silently reading an empty file.
 *
 * If the worker fails fatally (it can't start, crashes, or a message can't be read), every pending request is
 * rejected with a plain-language message, the worker is stopped, and later calls fail with the same message.
 *
 * compute(): identical inputs give the very same Snapshot object on the main thread too (see worker.ts).
 */
import type { AddFilesResult, EngineApi, EngineFileInput, EngineMethod, EngineRequest, EngineResponse, Snapshot, WorkbookOptions } from './protocol'
import type { ProjectConfig } from '../lib/types'
import type { UnchangedSnapshot } from './worker'
import EngineWorker from './worker?worker&inline'

export interface CreateEngineOptions {
  /** Transfer (true, default) or copy (false) addFiles() input buffers to the worker. */
  transferInputs?: boolean
}

const FATAL_PREFIX = 'The analysis engine stopped working'
const FATAL_HINT = 'Reload the page to start again. Your files are not stored by this app, so add them (or your saved project) again.'

/** In-process engine, imported on first use so the worker build doesn't pull the pipeline into the main bundle. */
export function createInProcessEngine(): EngineApi {
  let engine: Promise<EngineApi> | null = null
  const get = (): Promise<EngineApi> => (engine ??= import('./Engine').then((m) => new m.Engine()))
  return {
    addFiles: (files) => get().then((e) => e.addFiles(files)),
    removeFile: (id) => get().then((e) => e.removeFile(id)),
    clear: () => get().then((e) => e.clear()),
    compute: (config) => get().then((e) => e.compute(config)),
    buildWorkbook: (opts) => get().then((e) => e.buildWorkbook(opts)),
    buildHourlyCsv: () => get().then((e) => e.buildHourlyCsv()),
    buildProjectZip: (opts) => get().then((e) => e.buildProjectZip(opts)),
  }
}

function isDetached(buf: ArrayBufferLike): boolean {
  return (buf as { detached?: boolean }).detached === true
}

function isUnchanged(x: unknown): x is UnchangedSnapshot {
  return !!x && typeof x === 'object' && typeof (x as UnchangedSnapshot).unchangedRev === 'number' && !('analysis' in x)
}

interface Pending {
  method: EngineMethod
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
}

export function createEngine(options: CreateEngineOptions = {}): EngineApi {
  if (typeof Worker === 'undefined') return createInProcessEngine()
  let worker: Worker
  try {
    worker = new EngineWorker()
  } catch {
    return createInProcessEngine()
  }
  return workerEngine(worker, options)
}

function workerEngine(worker: Worker, options: CreateEngineOptions): EngineApi {
  const transferInputs = options.transferInputs !== false
  const pending = new Map<number, Pending>()
  let nextId = 1
  let fatal: string | null = null
  let lastSnapshot: Snapshot | null = null

  const fail = (detail: string) => {
    if (fatal) return
    fatal = `${FATAL_PREFIX}${detail ? ` (${detail})` : ''}. ${FATAL_HINT}`
    const err = new Error(fatal)
    for (const p of pending.values()) p.reject(err)
    pending.clear()
    worker.terminate()
  }

  worker.onmessage = (ev: MessageEvent<EngineResponse>) => {
    const msg = ev.data
    const p = msg && pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    if (!msg.ok) {
      p.reject(new Error(msg.error || 'The analysis engine failed.'))
      return
    }
    if (p.method === 'compute') {
      if (isUnchanged(msg.result)) {
        if (lastSnapshot && lastSnapshot.rev === msg.result.unchangedRev) p.resolve(lastSnapshot)
        else p.reject(new Error(`${FATAL_PREFIX} (results out of step). ${FATAL_HINT}`))
        return
      }
      lastSnapshot = msg.result as Snapshot
    }
    p.resolve(msg.result)
  }
  worker.onerror = (ev: ErrorEvent) => {
    ev.preventDefault()
    fail(ev.message || 'it could not start or crashed')
  }
  worker.onmessageerror = () => fail('a result could not be read')

  function call<T>(method: EngineMethod, args: unknown[], transfer: Transferable[] = []): Promise<T> {
    if (fatal) return Promise.reject(new Error(fatal))
    return new Promise<T>((resolve, reject) => {
      const id = nextId++
      pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject })
      try {
        worker.postMessage({ id, method, args } satisfies EngineRequest, transfer)
      } catch (e) {
        pending.delete(id)
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  return {
    addFiles(files: EngineFileInput[]): Promise<AddFilesResult> {
      const transfer = new Set<ArrayBuffer>()
      const sent: EngineFileInput[] = []
      for (const f of files) {
        let bytes = f.bytes
        if (isDetached(bytes.buffer)) {
          return Promise.reject(new Error(`The data of "${f.name}" was already handed to the engine and can't be read again.`))
        }
        const whole = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        if (!whole) bytes = bytes.slice() // own buffer: never detach (or send) more than this input
        if (transferInputs && bytes.byteLength > 0) transfer.add(bytes.buffer as ArrayBuffer)
        sent.push(bytes === f.bytes ? f : { ...f, bytes })
      }
      return call<AddFilesResult>('addFiles', [sent], [...transfer])
    },
    removeFile: (id: string) => call<void>('removeFile', [id]),
    clear: () => call<void>('clear', []),
    compute: (config: ProjectConfig) => call<Snapshot>('compute', [config]),
    buildWorkbook: (opts: WorkbookOptions) => call<Uint8Array>('buildWorkbook', [opts]),
    buildHourlyCsv: () => call<string>('buildHourlyCsv', []),
    buildProjectZip: (opts: { savedAt: string }) => call<{ zip: Uint8Array; config: ProjectConfig }>('buildProjectZip', [opts]),
  }
}

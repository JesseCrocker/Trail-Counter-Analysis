/**
 * Engine Web Worker (module worker, SPEC §9). Holds one Engine and answers EngineRequest messages with
 * EngineResponse messages. Errors thrown by a method are returned as { ok: false, error } (the worker keeps running).
 *
 * Bytes results (buildWorkbook, buildProjectZip's zip) are transferred, not copied.
 *
 * compute() optimisation: when the Engine returns the snapshot this worker already posted (identical inputs), the
 * reply is { unchangedRev: rev } instead of the whole snapshot; client.ts answers with the snapshot object it already
 * holds. Messages are delivered in order, so the client's latest snapshot is always the one this worker posted last.
 */
import { Engine } from './Engine'
import type { EngineMethod, EngineRequest, EngineResponse, Snapshot } from './protocol'

/** The subset of DedicatedWorkerGlobalScope used here (the app tsconfig uses the DOM lib, not WebWorker). */
interface WorkerScope {
  onmessage: ((ev: MessageEvent<EngineRequest>) => void) | null
  postMessage(message: EngineResponse, options?: { transfer?: Transferable[] }): void
}

/** Reply to compute() when the snapshot is the one already posted. */
export interface UnchangedSnapshot {
  unchangedRev: number
}

const METHODS: ReadonlySet<EngineMethod> = new Set<EngineMethod>([
  'addFiles',
  'removeFile',
  'clear',
  'compute',
  'buildWorkbook',
  'buildHourlyCsv',
  'buildProjectZip',
])

const scope = self as unknown as WorkerScope
const engine = new Engine()
let lastPosted: Snapshot | null = null

function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message
  if (typeof e === 'string' && e) return e
  return 'The analysis engine failed.'
}

/** Buffers to transfer for a result (Uint8Array results and { zip } objects). */
function transferables(result: unknown): Transferable[] {
  if (result instanceof Uint8Array) return [result.buffer as ArrayBuffer]
  if (result && typeof result === 'object' && 'zip' in result && result.zip instanceof Uint8Array) {
    return [result.zip.buffer as ArrayBuffer]
  }
  return []
}

async function handle(req: EngineRequest): Promise<void> {
  const id = req?.id
  try {
    if (!req || typeof id !== 'number' || !METHODS.has(req.method)) {
      throw new Error(`Unknown engine request${req && typeof req.method === 'string' ? `: ${req.method}` : ''}`)
    }
    const fn = engine[req.method] as (...args: unknown[]) => Promise<unknown>
    const result = await fn.apply(engine, Array.isArray(req.args) ? req.args : [])
    if (req.method === 'compute') {
      const snap = result as Snapshot
      if (snap === lastPosted) {
        scope.postMessage({ id, ok: true, result: { unchangedRev: snap.rev } satisfies UnchangedSnapshot })
      } else {
        scope.postMessage({ id, ok: true, result: snap })
        lastPosted = snap // only after a successful post, so the client always holds lastPosted
      }
      return
    }
    scope.postMessage({ id, ok: true, result }, { transfer: transferables(result) })
  } catch (e) {
    scope.postMessage({ id: typeof id === 'number' ? id : -1, ok: false, error: errorMessage(e) })
  }
}

scope.onmessage = (ev) => {
  void handle(ev.data)
}

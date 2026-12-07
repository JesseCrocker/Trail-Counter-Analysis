/**
 * Classify dropped/picked inputs (SPEC §7.2). OWNER: suggestions/project/export implementer.
 * Pure aside from async hashing. Does NOT parse counter files (the engine does) — only sniffs content.
 */
import { unzipSync, type UnzipFileInfo } from 'fflate'
import { validateConfig, type ValidateResult } from './config'
import { sha256Hex } from './hash'
import type { ProjectConfig, ProjectFileEntry } from './types'

export interface InputItem {
  /** Relative path ("folder/sub/file.TXT" for folder drops, or just the file name). */
  path: string
  bytes: Uint8Array
}

export interface ProjectFileResolved {
  entry: ProjectFileEntry
  /** Bytes when found (and sha256 matched or was missing); null when missing. */
  bytes: Uint8Array | null
  problem?: 'missing' | 'checksum-mismatch'
}

export interface IngestPlan {
  /** A project found via config.json (in a zip or among the items). */
  project: {
    config: ProjectConfig
    files: ProjectFileResolved[]
    /** Validation warnings and missing/mismatched file notes, in plain language. */
    warnings: string[]
    /** Where it came from ("trail-counts-project-2025-04-03.zip" or a folder name). */
    source: string
  } | null
  /** Error when a config.json was found but invalid, or when > 1 project was supplied. */
  projectError: string | null
  /**
   * Set together with projectError (absent otherwise) so the UI can follow SPEC without parsing the message:
   * 'invalid' = one config.json that can't be used (SPEC §4: offer to load only its data files, which are in
   * counterCandidates); 'multiple' = more than one project in the selection (SPEC §7.2: the selection is rejected,
   * so counterCandidates should not be loaded automatically).
   */
  projectErrorKind?: 'invalid' | 'multiple'
  /** Text files (including files from zips without config.json, and data files not listed in config). */
  counterCandidates: { name: string; bytes: Uint8Array }[]
  /** Files rejected by content sniffing (binary, nested zip errors, …). */
  rejected: { name: string; reason: string }[]
}

/* ================================================================== */
/* Content sniffing and paths                                          */
/* ================================================================== */

export type ContentKind = 'zip' | 'text' | 'binary' | 'empty'

/**
 * Classify bytes by content (SPEC §7.2): 'zip' by magic bytes (PK\x03\x04, or PK\x05\x06 for an empty zip);
 * 'binary' when more than 5% of the first 64 KiB are control characters (other than tab, line feed, form feed,
 * carriage return and the old end-of-file marker 0x1A); 'empty' for zero bytes; otherwise 'text'.
 *
 * NUL counts as a control character like any other, not as proof of binary content: some terminal programs that
 * save a dock download insert a few stray NUL bytes (seen in the dock's menu screen at the end of the file), and the
 * parser ignores them (decodeText strips them). Binary files still fail the 5% test: compressed or random data is
 * about 11% control characters, and UTF-16 text or uncompressed binary formats are far more.
 */
export function sniffContent(bytes: Uint8Array): ContentKind {
  if (bytes.length === 0) return 'empty'
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  ) {
    return 'zip'
  }
  const n = Math.min(bytes.length, 65536)
  let control = 0
  for (let i = 0; i < n; i++) {
    const b = bytes[i]
    if ((b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0c && b !== 0x0d && b !== 0x1a) || b === 0x7f) control++
  }
  return control > n * 0.05 ? 'binary' : 'text'
}

/**
 * Normalise a relative path: backslashes → "/", drop empty and "." segments, resolve "..", Unicode NFC.
 * Returns null when ".." climbs above the root.
 */
export function normalisePath(p: string): string | null {
  const out: string[] = []
  for (const seg of p.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (out.length === 0) return null
      out.pop()
      continue
    }
    out.push(seg)
  }
  return out.join('/').normalize('NFC')
}

/** Path of a supplied file or zip entry: normalised, with ".." that would climb above the root dropped. */
function entryPath(raw: string): string {
  const out: string[] = []
  for (const seg of raw.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return out.join('/').normalize('NFC') || 'unnamed file'
}

function baseName(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? path : path.slice(i + 1)
}

function dirName(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

const JUNK_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini'])

/** Operating-system clutter that is skipped silently: "__MACOSX/", "._*", ".DS_Store", "Thumbs.db", "desktop.ini". */
export function isJunkPath(path: string): boolean {
  const segs = path.replace(/\\/g, '/').split('/').filter((s) => s !== '')
  if (segs.some((s) => s.toLowerCase() === '__macosx')) return true
  const base = segs[segs.length - 1] ?? ''
  return base.startsWith('._') || JUNK_NAMES.has(base.toLowerCase())
}

/* ================================================================== */
/* Messages (plain language)                                           */
/* ================================================================== */

const MSG = {
  corruptZip:
    "This zip file couldn't be opened. It may be damaged or only partly downloaded. Try saving or downloading it again.",
  officeZip:
    'This looks like an office document (a spreadsheet, document or presentation), not counter files or a saved ' +
    'project. Add the text files downloaded from your counters instead.',
  emptyZip: 'This zip file has no files in it that this app can use.',
  tooDeep: 'This zip file is inside a zip that is itself inside another zip, so it wasn\'t opened. Unzip it and add its files directly.',
  unsupportedCompression:
    "This file inside the zip uses a compression method this app can't open. Unzip the file on your computer and add " +
    'the files directly, or re-zip them with standard settings.',
  damagedEntry: "This file inside the zip is damaged and couldn't be read. The other files in the zip were still loaded.",
  binary: "This isn't a plain text file, so it can't be a counter file. Counter files are plain text (.TXT) files.",
  empty: 'This file is empty.',
}

/* ================================================================== */
/* Zip expansion                                                       */
/* ================================================================== */

interface ZipRead {
  files: { name: string; bytes: Uint8Array }[]
  rejected: { name: string; reason: string }[]
}

function readZip(bytes: Uint8Array): ZipRead | { error: string } {
  const infos: UnzipFileInfo[] = []
  try {
    unzipSync(bytes, {
      filter: (f) => {
        infos.push(f)
        return false
      },
    })
  } catch {
    return { error: MSG.corruptZip }
  }
  if (infos.some((f) => f.name === '[Content_Types].xml' || f.name === 'mimetype')) return { error: MSG.officeZip }

  const rejected: ZipRead['rejected'] = []
  const wanted: string[] = []
  const seenNames = new Set<string>()
  for (const f of infos) {
    if (f.name.endsWith('/') || f.name.endsWith('\\') || isJunkPath(f.name) || seenNames.has(f.name)) continue
    seenNames.add(f.name)
    if (f.compression !== 0 && f.compression !== 8) {
      rejected.push({ name: f.name, reason: MSG.unsupportedCompression })
      continue
    }
    wanted.push(f.name)
  }
  const wantedSet = new Set(wanted)

  try {
    const out = unzipSync(bytes, { filter: (f) => wantedSet.has(f.name) })
    return { files: wanted.filter((n) => out[n]).map((n) => ({ name: n, bytes: out[n] })), rejected }
  } catch {
    // Salvage what can be read, one entry at a time.
    const files: ZipRead['files'] = []
    for (const name of wanted) {
      try {
        const one = unzipSync(bytes, { filter: (f) => f.name === name })
        if (one[name]) files.push({ name, bytes: one[name] })
      } catch {
        rejected.push({ name, reason: MSG.damagedEntry })
      }
    }
    return { files, rejected }
  }
}

/* ================================================================== */
/* Planning                                                            */
/* ================================================================== */

interface Entry {
  /** Namespace: 0 = loose items; ≥ 1 = one zip (each zip has its own paths). */
  ns: number
  /** Normalised path within the namespace. */
  path: string
  bytes: Uint8Array
  /** Name for messages ("archive.zip/folder/file.TXT"). */
  display: string
  kind: ContentKind
  /** Used by the project (or skipped on purpose); not classified as a loose file. */
  claimed: boolean
  /** Encounter order, so rejections are reported in input order. */
  seq: number
}

const isConfigName = (path: string) => baseName(path).toLowerCase() === 'config.json'

/**
 * Rules: unzip zips (fflate); ignore "__MACOSX/", "._*", ".DS_Store", "Thumbs.db"; a config.json at any depth defines
 * the project (exactly one across all items — more is projectError, the rest still classified); resolve files[].path
 * relative to config.json's directory; verify sha256 (mismatch → still use bytes but warn); files under the project
 * directory not listed in config become counterCandidates; text files elsewhere become counterCandidates; binary →
 * rejected.
 *
 * Details:
 * - Every zip has its own path namespace; loose items share one (their paths come from folder drops). A zip inside a
 *   zip is opened too (one level); deeper zips are rejected. Damaged zips, office documents (zips holding
 *   "[Content_Types].xml" or "mimetype") and zips with no usable files are rejected with a reason.
 * - A listed file is looked up by its resolved path (exact, then case-insensitive). If it isn't there, or its
 *   checksum doesn't match, any other supplied file with the listed sha256 is used instead (e.g. files picked
 *   individually rather than as a folder). Paths that climb above the namespace root count as missing.
 * - The README.txt next to a config.json (written by the project zip) is skipped, and config.json files themselves
 *   are never counter candidates. With an invalid config, the data files are still offered as counter candidates
 *   (SPEC §4: "an offer to load only the data files").
 * - Empty files are rejected. Candidates keep input order; their name is the file's base name.
 */
export async function planIngest(items: InputItem[], validate: (input: unknown) => ValidateResult = validateConfig): Promise<IngestPlan> {
  const rejectedSeq: { seq: number; name: string; reason: string }[] = []
  const entries: Entry[] = []
  const nsLabels: string[] = ['']
  let seq = 0
  const reject = (name: string, reason: string, at = seq++) => rejectedSeq.push({ seq: at, name, reason })

  const addEntry = (ns: number, rawPath: string, bytes: Uint8Array, displayPrefix: string, zipDepth: number) => {
    const path = entryPath(rawPath)
    const display = displayPrefix ? `${displayPrefix}/${path}` : path
    if (isJunkPath(path)) return
    const kind = sniffContent(bytes)
    if (kind === 'zip') {
      expandZip(bytes, display, zipDepth + 1)
      return
    }
    entries.push({ ns, path, bytes, display, kind, claimed: false, seq: seq++ })
  }

  /** depth = how many zips deep this zip's contents are (1 = a loose zip, 2 = a zip inside it). */
  const expandZip = (bytes: Uint8Array, display: string, depth: number) => {
    if (depth > 2) {
      reject(display, MSG.tooDeep)
      return
    }
    const read = readZip(bytes)
    if ('error' in read) {
      reject(display, read.error)
      return
    }
    if (read.files.length === 0 && read.rejected.length === 0) {
      reject(display, MSG.emptyZip)
      return
    }
    const ns = nsLabels.length
    nsLabels.push(display)
    for (const r of read.rejected) reject(`${display}/${r.name}`, r.reason)
    for (const f of read.files) addEntry(ns, f.name, f.bytes, display, depth)
  }

  for (const item of items) addEntry(0, item.path, item.bytes, '', 0)

  /* ---- Locate config.json files ---- */
  const configs = entries.filter((e) => isConfigName(e.path))
  for (const c of configs) {
    c.claimed = true
    const dir = dirName(c.path)
    const readme = `${dir ? `${dir}/` : ''}readme.txt`.toLowerCase()
    for (const e of entries) if (e.ns === c.ns && e.path.toLowerCase() === readme) e.claimed = true
  }

  const sourceOf = (c: Entry): string => {
    if (c.ns > 0) return nsLabels[c.ns]
    const dir = dirName(c.path)
    return dir || 'the selected files'
  }

  let project: IngestPlan['project'] = null
  let projectError: string | null = null
  let projectErrorKind: IngestPlan['projectErrorKind']

  if (configs.length > 1) {
    projectErrorKind = 'multiple'
    projectError =
      `More than one saved project was found (${configs.map(sourceOf).join(', ')}). ` +
      'Please open one project at a time.'
  } else if (configs.length === 1) {
    const c = configs[0]
    const source = sourceOf(c)
    let parsed: unknown
    let parseOk = true
    try {
      parsed = JSON.parse(new TextDecoder('utf-8').decode(c.bytes))
    } catch {
      parseOk = false
    }
    if (!parseOk) {
      projectErrorKind = 'invalid'
      projectError =
        `The project settings file (config.json in ${source}) is damaged and can't be read, so the saved settings ` +
        'were not restored. You can still load its data files without the saved settings.'
    } else {
      const result = validate(parsed)
      if (!result.ok) {
        projectErrorKind = 'invalid'
        projectError =
          `The project settings in ${source} can't be used: ${result.errors.map((m) => m.replace(/[.\s]+$/, '')).join('; ')}. ` +
          'You can still load its data files without the saved settings.'
      } else {
        project = await resolveProject(result.config, result.warnings, c, source, entries)
      }
    }
  }

  /* ---- Classify everything not used by the project ---- */
  const counterCandidates: IngestPlan['counterCandidates'] = []
  for (const e of entries) {
    if (e.claimed) continue
    if (e.kind === 'text') counterCandidates.push({ name: baseName(e.path), bytes: e.bytes })
    else reject(e.display, e.kind === 'empty' ? MSG.empty : MSG.binary, e.seq)
  }
  const rejected = rejectedSeq.sort((a, b) => a.seq - b.seq).map(({ name, reason }) => ({ name, reason }))

  const plan: IngestPlan = { project, projectError, counterCandidates, rejected }
  if (projectErrorKind) plan.projectErrorKind = projectErrorKind
  return plan
}

async function resolveProject(
  config: ProjectConfig,
  validationWarnings: string[],
  cfg: Entry,
  source: string,
  entries: Entry[],
): Promise<NonNullable<IngestPlan['project']>> {
  const dir = dirName(cfg.path)
  const candidates = entries.filter((e) => e !== cfg && !isConfigName(e.path))
  const local = candidates.filter((e) => e.ns === cfg.ns)
  const byPath = new Map<string, Entry>()
  const byLower = new Map<string, Entry[]>()
  for (const e of local) {
    if (!byPath.has(e.path)) byPath.set(e.path, e)
    const k = e.path.toLowerCase()
    byLower.set(k, [...(byLower.get(k) ?? []), e])
  }

  const hashes = new Map<Entry, string>()
  const hashOf = async (e: Entry) => {
    let h = hashes.get(e)
    if (h === undefined) {
      h = await sha256Hex(e.bytes)
      hashes.set(e, h)
    }
    return h
  }
  const findByHash = async (sha: string): Promise<Entry | null> => {
    let claimedMatch: Entry | null = null
    for (const e of candidates) {
      if ((await hashOf(e)) !== sha) continue
      if (!e.claimed) return e
      claimedMatch ??= e
    }
    return claimedMatch
  }

  const files: ProjectFileResolved[] = []
  const warnings = [...validationWarnings]
  for (const entry of config.files ?? []) {
    const label = entry.originalName || baseName(entry.path ?? '')
    const resolved = typeof entry.path === 'string' ? normalisePath(dir ? `${dir}/${entry.path}` : entry.path) : null
    let found: Entry | undefined
    if (resolved) {
      found = byPath.get(resolved)
      if (!found) {
        const ci = byLower.get(resolved.toLowerCase())
        if (ci && ci.length === 1) found = ci[0]
      }
    }
    const expected = typeof entry.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(entry.sha256) ? entry.sha256.toLowerCase() : null

    if (found && (!expected || (await hashOf(found)) === expected)) {
      found.claimed = true
      files.push({ entry, bytes: found.bytes })
      continue
    }
    const alt = expected ? await findByHash(expected) : null
    if (alt) {
      alt.claimed = true
      files.push({ entry, bytes: alt.bytes })
      continue
    }
    if (found) {
      found.claimed = true
      files.push({ entry, bytes: found.bytes, problem: 'checksum-mismatch' })
      warnings.push(
        `"${label}" has changed since the project was saved (its contents don't match the saved checksum). ` +
          'It was loaded anyway; check that its data looks right.',
      )
      continue
    }
    files.push({ entry, bytes: null, problem: 'missing' })
    warnings.push(
      `"${label}" is listed in the project but wasn't found, so its data isn't loaded and those dates are treated ` +
        'as missing. If you still have the file, add it again.',
    )
  }

  return { config, files, warnings, source }
}

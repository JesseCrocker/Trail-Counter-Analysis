/**
 * Project zip build (SPEC §8.4). OWNER: suggestions/project/export implementer.
 */
import { strToU8, zipSync, type Zippable } from 'fflate'
import { compareNames } from './names'
import { localDateOfStamp } from './time'
import type { ProjectConfig, ProjectFileEntry } from './types'
import { APP_NAME, DISCLAIMER } from './version'

export interface ProjectFileInput {
  name: string
  bytes: Uint8Array
  sha256: string
  addedAt: string
}

export interface BuildProjectOptions {
  savedAt: string
  appVersion: string
  /** Raw counter names present now (becomes knownCounterNames). */
  counterNames: string[]
}

/** Folder inside the zip that holds the raw data files. */
export const DATA_DIR = 'data'

/** File name part of a path (either separator). */
function baseName(name: string): string {
  const parts = name.split(/[\\/]/)
  return parts[parts.length - 1]
}

/**
 * Safe file name for the zip: the original's base name with control characters and characters that Windows can't
 * store (< > : " | ? *) replaced by "_". Empty, "." and ".." become "file".
 */
export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const s = baseName(name).replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
  return s === '' || s === '.' || s === '..' ? 'file' : s
}

/**
 * Pick a stored name that doesn't collide with `taken` (compared case-insensitively, since macOS and Windows
 * folders are case-insensitive). Collisions get " (2)", " (3)", … before the extension. Adds the result to `taken`.
 */
export function uniqueFileName(name: string, taken: Set<string>): string {
  const key = (s: string) => s.normalize('NFC').toLowerCase()
  let candidate = name
  if (taken.has(key(candidate))) {
    const dot = name.lastIndexOf('.')
    const stem = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    for (let k = 2; ; k++) {
      candidate = `${stem} (${k})${ext}`
      if (!taken.has(key(candidate))) break
    }
  }
  taken.add(key(candidate))
  return candidate
}

/**
 * DOS timestamp for the zip entries: the savedAt wall-clock time. fflate reads a Date with local-time getters, so the
 * Date is built from the savedAt parts with the local constructor (localDateOfStamp); the entries then show savedAt in
 * every time zone and the zip bytes don't depend on the machine's zone. (savedAt is a config stamp, not counter data.)
 */
function zipMtime(savedAt: string): Date {
  return localDateOfStamp(savedAt) ?? new Date(1980, 0, 1, 0, 0, 0)
}

function fmtBytes(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'byte' : 'bytes'}`
}

function readmeText(config: ProjectConfig, dataFiles: { path: string; size: number; sha256: string }[], configSize: number): string {
  const savedAt = (config.savedAt ?? '').replace('T', ' ').slice(0, 16)
  const lines: string[] = [
    `${APP_NAME}: saved project`,
    '='.repeat(APP_NAME.length + 15),
    '',
    `Project: ${config.projectName || '(no name)'}`,
    `Saved: ${savedAt || '(unknown)'}`,
    `App version: ${config.appVersion ?? '(unknown)'}`,
    '',
    'WHAT THIS IS',
    '',
    `This zip file is a saved project from ${APP_NAME}, an independent analyser of exported text files.`,
    'It holds your counter data files, exactly as you loaded them, and your settings (config.json):',
    'site names and combined sites, "Divide counts by 2", "Include in All-sites totals", excluded date',
    'ranges, the season, and suggestions you chose to ignore.',
    '',
    'HOW TO CONTINUE NEXT TIME',
    '',
    `1. Open ${APP_NAME} in your web browser.`,
    '2. Drop this zip file onto the page, or choose it with the file picker.',
    '   If your browser or computer unzipped it automatically, drop the whole unzipped folder',
    '   onto the page instead (not the files one by one).',
    '3. Add the new files downloaded from your counters. Data that is already in the project is',
    '   recognised and not counted twice.',
    '4. Save the project again, so next time you have everything in one file.',
    '',
    "Please don't rename, edit or move the files inside. The app checks each data file against the",
    'list below and warns you if one is missing or has changed.',
    '',
    'FILES',
    '',
    `config.json  (settings, ${fmtBytes(configSize)})`,
    'README.txt   (this file)',
  ]
  for (const f of dataFiles) {
    lines.push(`${f.path}`)
    lines.push(`    ${fmtBytes(f.size)}, SHA-256 ${f.sha256 || '(not recorded)'}`)
  }
  if (dataFiles.length === 0) lines.push('(no data files)')
  lines.push('', 'ABOUT', '', DISCLAIMER, '')
  return lines.join('\r\n')
}

/**
 * Build the project zip: config.json (files/knownCounterNames/savedAt/appVersion updated, unknown keys preserved),
 * data/<originalName> byte-for-byte (collisions get " (2)", " (3)" before the extension), README.txt (restore
 * instructions incl. "if your browser unzipped it, drop the whole folder", file list, disclaimer).
 * Returns the zip bytes and the config as written.
 *
 * Details: files with the same sha256 are stored once (first wins). Collisions are detected case-insensitively.
 * Extra keys of an existing config.files entry with the same sha256 are kept. knownCounterNames is the de-duplicated,
 * sorted counterNames. The returned config is exactly JSON.parse(config.json). Entries are deflated (lossless) and
 * time-stamped with savedAt, so the same inputs always give the same bytes.
 */
export function buildProjectZip(files: ProjectFileInput[], config: ProjectConfig, opts: BuildProjectOptions): { zip: Uint8Array; config: ProjectConfig } {
  const oldEntries = new Map<string, ProjectFileEntry>()
  for (const e of config.files ?? []) if (e && typeof e.sha256 === 'string' && !oldEntries.has(e.sha256)) oldEntries.set(e.sha256, e)

  const taken = new Set<string>()
  const seen = new Set<string>()
  const stored: { path: string; bytes: Uint8Array; entry: ProjectFileEntry }[] = []
  for (const f of files) {
    if (f.sha256 && seen.has(f.sha256)) continue
    if (f.sha256) seen.add(f.sha256)
    const name = uniqueFileName(safeFileName(f.name), taken)
    const path = `${DATA_DIR}/${name}`
    const entry: ProjectFileEntry = {
      ...(oldEntries.get(f.sha256) ?? {}),
      path,
      originalName: baseName(f.name) || name,
      sha256: f.sha256,
      size: f.bytes.length,
      addedAt: f.addedAt,
    }
    stored.push({ path, bytes: f.bytes, entry })
  }

  const {
    format,
    formatVersion,
    projectName,
    files: _oldFiles,
    knownCounterNames: _oldKnown,
    savedAt: _oldSavedAt,
    appVersion: _oldAppVersion,
    siteAliases,
    sites,
    exclusions,
    season,
    dismissedSuggestions,
    ...extra
  } = config
  void _oldFiles
  void _oldKnown
  void _oldSavedAt
  void _oldAppVersion

  const ordered: ProjectConfig = {
    format,
    formatVersion,
    projectName,
    savedAt: opts.savedAt,
    appVersion: opts.appVersion,
    files: stored.map((s) => s.entry),
    knownCounterNames: [...new Set(opts.counterNames)].sort(compareNames),
    siteAliases,
    sites,
    exclusions,
    season,
    dismissedSuggestions,
    ...extra,
  }
  const json = `${JSON.stringify(ordered, null, 2)}\n`
  const written = JSON.parse(json) as ProjectConfig
  const configBytes = strToU8(json)

  const readme = readmeText(
    written,
    stored.map((s) => ({ path: s.path, size: s.bytes.length, sha256: s.entry.sha256 })),
    configBytes.length,
  )

  const zippable: Zippable = {
    'config.json': configBytes,
    'README.txt': strToU8(readme),
  }
  for (const s of stored) zippable[s.path] = s.bytes

  const zip = zipSync(zippable, { level: 6, mtime: zipMtime(opts.savedAt) })
  return { zip, config: written }
}

/**
 * Spreadsheet report (SPEC §8.2) and hourly CSV (src/lib/export/report.ts).
 *
 * The workbook is unzipped with fflate and read back by a minimal reader written here (regexes over the sheet XML and
 * the shared-strings table); every XML part is checked for well-formedness with a tag-balance check. Expected values
 * come from `referenceHours`, an independent reader of the synthetic sample text (src/lib/sample.ts) that shares no
 * code with the parser or the pipeline, or are derived by hand. Nothing comes from manufacturer software.
 */
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { buildCounterFile, dailyLog, hourlyLog, ms, utf8Bytes } from '../fixtures/counterText'
import { Engine } from '../../src/engine/Engine'
import type { EngineFileInput } from '../../src/engine/protocol'
import { analyze } from '../../src/lib/analyze'
import { addExclusion, combineSites, defaultConfig, exclusionFromDays, SEASON_PRESETS, setSeason, setSiteSettings } from '../../src/lib/config'
import {
  buildHourlyCsv,
  buildReportWorkbook,
  ESTIMATED_NOTE,
  HOURLY_MAX_ROWS,
  hourlyRowCount,
} from '../../src/lib/export/report'
import { generateSampleFiles } from '../../src/lib/sample'
import { DAY_MS, HOUR_MS, type Bin, type ProcessedData, type ProjectConfig } from '../../src/lib/types'
import { COMPAT_SENTENCE, DISCLAIMER } from '../../src/lib/version'

const enc = new TextEncoder()
const ADDED_AT = '2026-12-01T09:00:00'
const GENERATED_AT = '2026-12-06T10:15:30'

/* ================================================================== */
/* Minimal XLSX reader                                                 */
/* ================================================================== */

type Value = string | number | boolean | null

interface CellRead {
  v: Value
  /** cellXfs style index (0 general, 1 bold, 2 #,##0, 3 #,##0.0, 5 0.0%, 6 date, 7 datetime). */
  s: number
}

interface SheetRead {
  name: string
  xml: string
  rows: CellRead[][]
}

interface Workbook {
  files: Record<string, Uint8Array>
  sheets: SheetRead[]
  sheet(name: string): SheetRead
  strings: string[]
}

const STYLE = { general: 0, bold: 1, integer: 2, decimal1: 3, percent1: 5, date: 6, datetime: 7 }

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&')
}

/** Throws unless every tag is balanced, attributes are quoted and text has no stray "<" or "&". */
function assertWellFormed(xml: string, part: string): void {
  let body = xml
  const decl = /^<\?xml[^?]*\?>\s*/.exec(body)
  if (decl) body = body.slice(decl[0].length)
  const stack: string[] = []
  const re = /<[^<>]*>|[^<]+|</g
  let roots = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(body))) {
    const tok = m[0]
    if (tok === '<') throw new Error(`${part}: stray "<" at ${m.index}`)
    if (!tok.startsWith('<')) {
      if (/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(tok)) throw new Error(`${part}: bad entity in text near ${m.index}`)
      if (stack.length === 0 && tok.trim() !== '') throw new Error(`${part}: text outside the root element`)
      continue
    }
    const close = /^<\/([A-Za-z_][\w.:-]*)\s*>$/.exec(tok)
    if (close) {
      const open = stack.pop()
      if (open !== close[1]) throw new Error(`${part}: </${close[1]}> closes <${open}>`)
      continue
    }
    const open = /^<([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*"[^"<]*")*)\s*(\/?)>$/.exec(tok)
    if (!open) throw new Error(`${part}: malformed tag ${tok.slice(0, 80)}`)
    if (/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(open[2])) throw new Error(`${part}: bad entity in attribute`)
    if (stack.length === 0) roots++
    if (open[3] !== '/') stack.push(open[1])
  }
  if (stack.length > 0) throw new Error(`${part}: unclosed <${stack.join('> <')}>`)
  if (roots !== 1) throw new Error(`${part}: ${roots} root elements`)
}

function colIndex(letters: string): number {
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function readWorkbook(bytes: Uint8Array): Workbook {
  const files = unzipSync(bytes)
  for (const [path, data] of Object.entries(files)) {
    if (path.endsWith('.xml') || path.endsWith('.rels')) assertWellFormed(strFromU8(data), path)
  }
  const strings = [...strFromU8(files['xl/sharedStrings.xml']).matchAll(/<si><t[^>]*>([\s\S]*?)<\/t><\/si>/g)].map((x) => unescapeXml(x[1]))
  const rels = new Map(
    [...strFromU8(files['xl/_rels/workbook.xml.rels']).matchAll(/<Relationship Id="([^"]+)" Type="[^"]+\/worksheet" Target="([^"]+)"\/>/g)].map((x) => [x[1], x[2]]),
  )
  const sheets: SheetRead[] = []
  for (const x of strFromU8(files['xl/workbook.xml']).matchAll(/<sheet name="([^"]*)" sheetId="\d+" r:id="([^"]+)"\/>/g)) {
    const name = unescapeXml(x[1])
    const xml = strFromU8(files[`xl/${rels.get(x[2])}`])
    const rows: CellRead[][] = []
    for (const c of xml.matchAll(/<c r="([A-Z]+)(\d+)"(?: s="(\d+)")?(?: t="(\w+)")?(?:\/>|><v>([^<]*)<\/v><\/c>)/g)) {
      const r = Number(c[2]) - 1
      const col = colIndex(c[1])
      let v: Value = null
      if (c[5] !== undefined) v = c[4] === 's' ? strings[Number(c[5])] : c[4] === 'b' ? c[5] === '1' : Number(c[5])
      ;(rows[r] ??= [])[col] = { v, s: Number(c[3] ?? 0) }
    }
    for (let i = 0; i < rows.length; i++) rows[i] ??= []
    sheets.push({ name, xml, rows })
  }
  return {
    files,
    sheets,
    strings,
    sheet(name) {
      const s = sheets.find((x) => x.name === name)
      if (!s) throw new Error(`no sheet ${name}; have ${sheets.map((x) => x.name).join(', ')}`)
      return s
    },
  }
}

const val = (row: CellRead[] | undefined, i: number): Value => row?.[i]?.v ?? null
const texts = (row: CellRead[] | undefined): Value[] => Array.from(row ?? [], (c) => c?.v ?? null)

/** Data rows of a long sheet as objects keyed by header. */
function records(sheet: SheetRead): Record<string, Value>[] {
  const header = texts(sheet.rows[0]) as string[]
  return sheet.rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, val(r, i)])))
}

const serial = (t: number) => t / DAY_MS + 25569

/* ================================================================== */
/* Independent reference for the synthetic sample                      */
/* ================================================================== */

interface RefHour {
  serial: string
  name: string
  start: number
  count: number
}

/** Unique (serial, hour) rows of the sample text; the earlier file's name wins (it was downloaded first). */
function referenceHours(): RefHour[] {
  const seen = new Map<string, RefHour>()
  for (const f of generateSampleFiles()) {
    let serialNo = ''
    let name = ''
    for (const line of f.text.split(/\r\n|\r|\n/)) {
      const s = /^\s*\*Serial Number\s*:\s*(\S+)/.exec(line)
      if (s) serialNo = s[1]
      const n = /^\s*\*Counter name\s*:(.*)$/.exec(line)
      if (n) name = n[1].replace(/\s+/g, ' ').trim()
      const r = /^(\d{2})-(\d{2})-(\d{2}),(\d{2}):00,(\d+),\d+$/.exec(line)
      if (r) {
        const start = Date.UTC(2000 + Number(r[1]), Number(r[2]) - 1, Number(r[3]), Number(r[4]))
        const key = `${serialNo}|${start}`
        if (!seen.has(key)) seen.set(key, { serial: serialNo, name, start, count: Number(r[5]) })
      }
    }
  }
  return [...seen.values()]
}

const REF = referenceHours()
const refSum = (keep: (h: RefHour) => boolean) => REF.reduce((a, h) => (keep(h) ? a + h.count : a), 0)
const yearOf = (t: number) => new Date(t).getUTCFullYear()

function sampleInputs(): EngineFileInput[] {
  return generateSampleFiles().map((f) => ({ name: f.name, bytes: enc.encode(f.text), addedAt: ADDED_AT }))
}

async function workbookFor(config: ProjectConfig, includeHourly = true, inputs = sampleInputs()): Promise<{ wb: Workbook; bytes: Uint8Array; engine: Engine }> {
  const engine = new Engine()
  await engine.addFiles(inputs)
  await engine.compute(config)
  const bytes = await engine.buildWorkbook({ includeHourly, generatedAt: GENERATED_AT })
  return { wb: readWorkbook(bytes), bytes, engine }
}

function winter(config: ProjectConfig = defaultConfig()): ProjectConfig {
  return setSeason(config, { ...config.season, preset: 'winter', ...SEASON_PRESETS.winter })
}

/* ================================================================== */
/* Tests                                                               */
/* ================================================================== */

describe('report workbook: package and sheets', () => {
  it('is a valid package with every sheet in the SPEC §8.2 order (season wording)', async () => {
    const { wb } = await workbookFor(winter())
    expect(wb.sheets.map((s) => s.name)).toEqual([
      'About',
      'Season totals',
      'Share by site',
      'Monthly',
      'Weekly',
      'Day of week',
      'Hour of day',
      'Data – Season totals',
      'Data – Season change',
      'Data – Monthly',
      'Data – Weekly',
      'Data – Daily',
      'Data – Day of week',
      'Data – Hour of day',
      'Data – Hour x weekday',
      'Coverage',
      'Missing days',
      'Quality',
      'Hourly data',
    ])
    const types = strFromU8(wb.files['[Content_Types].xml'])
    wb.sheets.forEach((_, i) => expect(types).toContain(`/xl/worksheets/sheet${i + 1}.xml`))
    for (const s of wb.sheets) {
      expect(s.name.length).toBeLessThanOrEqual(31)
      expect(s.name).not.toMatch(/[\\/?*[\]:]/)
      expect(s.rows.length).toBeGreaterThan(0)
    }
  })

  it('uses "Year" wording for the calendar preset', async () => {
    const { wb } = await workbookFor(defaultConfig(), false)
    const names = wb.sheets.map((s) => s.name)
    expect(names).toContain('Year totals')
    expect(names).toContain('Data – Year totals')
    expect(names).toContain('Data – Year change')
    expect(names).not.toContain('Hourly data')
    expect(val(wb.sheet('Year totals').rows[0], 0)).toBe('Total user days per year')
    expect(texts(wb.sheet('Data – Year totals').rows[0]).slice(0, 4)).toEqual(['Scope', 'Year', 'Year start', 'Year end'])
  })

  it('gives long sheets a bold frozen header and an auto-filter; wide sheets have neither', async () => {
    const { wb } = await workbookFor(winter())
    for (const s of wb.sheets) {
      const long = s.name.startsWith('Data – ') || ['Coverage', 'Missing days', 'Quality', 'Hourly data'].includes(s.name)
      if (long) {
        expect(s.xml, s.name).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>')
        expect(s.xml, s.name).toContain('<autoFilter ref="A1:')
        expect(s.rows[0].every((c) => c.s === STYLE.bold), s.name).toBe(true)
        expect(val(s.rows[0], 0), s.name).toBe(['Coverage', 'Missing days', 'Hourly data'].includes(s.name) ? 'Site' : s.name === 'Quality' ? 'Level' : 'Scope')
      } else {
        expect(s.xml, s.name).not.toContain('<pane')
        expect(s.xml, s.name).not.toContain('<autoFilter')
        expect(s.rows[0][0].s, s.name).toBe(STYLE.bold) // bold title row
      }
    }
  })

  it('gives the same content for the same inputs', async () => {
    // Compared entry by entry: the zip entries' timestamps come from the clock (xlsx.ts leaves fflate's default mtime).
    const a = await workbookFor(winter())
    const b = await workbookFor(winter())
    expect(Object.keys(b.wb.files)).toEqual(Object.keys(a.wb.files))
    for (const [path, data] of Object.entries(a.wb.files)) expect(b.wb.files[path], path).toEqual(data)
  })
})

describe('report workbook: values', () => {
  it('matches independently computed totals, daily values and hourly rows (calendar preset)', async () => {
    const { wb } = await workbookFor(defaultConfig())
    const totals = records(wb.sheet('Data – Year totals'))
    const sites = ['Nordic Loop', 'Ridge Trail', 'Ridge Trial', 'Valley Path']
    // The calendar window contains every day, so each site's year totals add up to all its unique hours.
    for (const site of sites) {
      const sum = totals.filter((r) => r.Scope === site).reduce((a, r) => a + (r['Total users'] as number), 0)
      expect(sum, site).toBe(refSum((h) => h.name === site))
    }
    for (const year of [2022, 2023, 2024, 2025]) {
      const all = totals.find((r) => r.Scope === 'All sites' && r.Year === String(year))
      expect(all?.['Total users'], String(year)).toBe(refSum((h) => yearOf(h.start) === year))
    }

    // One day, by hand from the reference: Jul 4 2023 (a Tuesday) at Nordic Loop.
    const day = Date.UTC(2023, 6, 4)
    const daily = records(wb.sheet('Data – Daily')).find((r) => r.Scope === 'Nordic Loop' && r.Date === serial(day))
    expect(daily).toMatchObject({
      Year: '2023',
      Weekday: 'Tuesday',
      'Total users': refSum((h) => h.name === 'Nordic Loop' && h.start >= day && h.start < day + DAY_MS),
      'Hours covered (site-hours for All sites)': 24,
      'Complete day': 'Yes',
    })

    const hourly = wb.sheet('Hourly data')
    expect(hourly.rows.length - 1).toBe(REF.length)
    const hourlyRecs = records(hourly)
    for (const site of sites) {
      const sum = hourlyRecs.filter((r) => r.Site === site).reduce((a, r) => a + (r.Users as number), 0)
      expect(sum, site).toBe(refSum((h) => h.name === site))
    }
    const first = hourly.rows[1]
    expect(texts(first)).toEqual(['Nordic Loop', serial(Date.UTC(2022, 10, 1)), 1, REF.find((h) => h.serial === 'DEMO01' && h.start === Date.UTC(2022, 10, 1))!.count])
    expect(first[1].s).toBe(STYLE.datetime)
  })

  it('writes real date cells and the documented number formats, unrounded', async () => {
    const config = setSiteSettings(winter(), 'Valley Path', { halve: true })
    const { wb, engine } = await workbookFor(config)
    const snap = await engine.compute(config)
    const header = texts(wb.sheet('Data – Season totals').rows[0])
    const row = wb.sheet('Data – Season totals').rows.find((r) => val(r, 0) === 'Valley Path' && val(r, 1) === '2022–23')!
    const col = (h: string) => header.indexOf(h)
    expect(row[col('Season start')]).toEqual({ v: serial(Date.UTC(2022, 10, 1)), s: STYLE.date })
    expect(row[col('Season end')]).toEqual({ v: serial(Date.UTC(2023, 4, 31)), s: STYLE.date })
    const expected = snap.analysis.scopes.find((s) => s.scope === 'Valley Path')!.seasonTotals.find((r) => r.seasonKey === 2022)!
    expect(row[col('Total users')]).toEqual({ v: expected.total, s: STYLE.integer })
    expect(expected.total % 1).not.toBe(0) // halved: fractional, and written unrounded
    expect(row[col('Coverage')]).toEqual({ v: expected.coverage, s: STYLE.percent1 })
    expect(row[col('Average per complete day')]).toEqual({ v: expected.avgPerCompleteDay, s: STYLE.decimal1 })
    expect(row[col('Status')].v).toBe('complete')
  })

  it('lays out wide sheets as one block per scope with season columns and status in the heading', async () => {
    const { wb, engine } = await workbookFor(defaultConfig(), false)
    const snap = await engine.compute(defaultConfig())
    const monthly = wb.sheet('Monthly')
    const rows = monthly.rows
    const titleRows = rows.map((r, i) => [i, r] as const).filter(([, r]) => r.length === 1 && r[0]?.s === STYLE.bold && r[0]?.v !== 'Users per month')
    expect(titleRows.map(([, r]) => r[0].v)).toEqual(snap.analysis.scopes.map((s) => s.label))
    const [start] = titleRows[0]
    // Header: label column, one column per season (with status for partial / in-progress years), Notes. All sites in
    // 2024 is partial: "Ridge Trail" stops and "Ridge Trial" starts in June, so 4 active sites cover ≈ 75% of site-hours.
    expect(texts(rows[start + 1])).toEqual(['Month', '2022 (partial, 17%)', '2023', '2024 (partial, 75%)', '2025 (in progress, 42%)', 'Notes'])
    const nordic = titleRows[1][0]
    expect(texts(rows[nordic + 1])).toEqual(['Month', '2022 (partial, 17%)', '2023', '2024', '2025 (in progress, 42%)', 'Notes'])
    expect(rows[start + 1].every((c) => c.s === STYLE.bold)).toBe(true)
    expect(texts(rows[start + 2]).slice(0, 2)).toEqual(['January', null])
    expect(rows.slice(start + 2, start + 14).map((r) => val(r, 0))).toEqual([
      'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
    ])
    expect(rows[start + 14]).toEqual([]) // blank row between blocks
    const nov2022 = snap.analysis.scopes[0].monthly.find((r) => r.seasonKey === 2022 && r.month === 11)!
    expect(rows[start + 12][1]).toEqual({ v: nov2022.value, s: STYLE.integer })

    // Winter: months in season order.
    const w = (await workbookFor(winter(), false)).wb.sheet('Monthly').rows
    const hdr = w.findIndex((r) => val(r, 0) === 'Month')
    expect(w.slice(hdr + 1, hdr + 8).map((r) => val(r, 0))).toEqual(['November', 'December', 'January', 'February', 'March', 'April', 'May'])
    expect(texts(w[hdr]).slice(1, 4)).toEqual(['2022–23', '2023–24', '2024–25'])

    // Day of week and Hour of day have "All years" first.
    expect(texts(wb.sheet('Day of week').rows.find((r) => val(r, 0) === 'Weekday')).slice(0, 2)).toEqual(['Weekday', 'All years'])
    const hod = wb.sheet('Hour of day').rows
    const h0 = hod.findIndex((r) => val(r, 0) === 'Hour starting')
    expect(hod.slice(h0 + 1, h0 + 25).map((r) => val(r, 0))).toEqual(Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`))
    expect(val(hod[h0 + 25], 0)).toBe('Complete days (n)')
  })

  it('shows the season total, coverage, status and like-for-like change per scope', async () => {
    const { wb, engine } = await workbookFor(winter(), false)
    const snap = await engine.compute(winter())
    const rows = wb.sheet('Season totals').rows
    expect(texts(rows[3]).slice(0, 9)).toEqual(['Scope', '2022–23', null, null, '2023–24', null, null, null, '2024–25'])
    expect(texts(rows[4]).slice(1, 8)).toEqual(['Total', 'Coverage', 'Status', 'Total', 'Coverage', 'Status', 'Change vs 2022–23 (like-for-like)'])
    const all = snap.analysis.scopes[0]
    expect(texts(rows[5]).slice(0, 8)).toEqual([
      'All sites',
      all.seasonTotals[0].total,
      all.seasonTotals[0].coverage,
      'complete',
      all.seasonTotals[1].total,
      all.seasonTotals[1].coverage,
      'complete',
      all.seasonChange[0].lflChangePct,
    ])
    expect(rows[5][7].s).toBe(STYLE.percent1)
  })

  it('splits the All-sites totals between the sites in Share by site (A10)', async () => {
    const config = winter()
    const { wb, engine } = await workbookFor(config, false)
    const snap = await engine.compute(config)
    const all = snap.analysis.scopes[0]
    const rows = wb.sheet('Share by site').rows
    const head = rows.findIndex((r) => val(r, 0) === 'Site')
    expect(texts(rows[head]).slice(0, 8)).toEqual(['Site', 'All seasons combined', null, null, '2022–23', null, null, '2023–24'])
    expect(texts(rows[head + 1]).slice(1, 4)).toEqual(['Users', 'Share', 'Coverage'])
    // Combined users per site from the independent reader: every hour in Nov–May (no exclusions, no halving).
    const inWinter = (t: number) => {
      const m = new Date(t).getUTCMonth() + 1
      return m >= 11 || m <= 5
    }
    const grand = refSum((h) => all.sites.includes(h.name) && inWinter(h.start))
    all.sites.forEach((site, i) => {
      const r = rows[head + 2 + i]
      const users = refSum((h) => h.name === site && inWinter(h.start))
      expect(val(r, 0)).toBe(site)
      expect(val(r, 1)).toBe(users)
      expect(val(r, 2) as number).toBeCloseTo(users / grand, 12)
      expect(r[1].s).toBe(STYLE.integer)
    })
    const total = rows[head + 2 + all.sites.length]
    expect(texts(total).slice(0, 3)).toEqual(['All sites', grand, 1])
    // Each season's users per site are the site's own season totals.
    const nordic = snap.analysis.scopes.find((s) => s.scope === 'Nordic Loop')!
    const iNordic = all.sites.indexOf('Nordic Loop')
    expect(val(rows[head + 2 + iNordic], 4)).toBe(nordic.seasonTotals[0].total)
    // The averages block follows, with the sum of the site averages as its whole.
    const avgHead = rows.findIndex((r) => val(r, 0) === 'Average users per complete day')
    expect(avgHead).toBeGreaterThan(head)
    expect(texts(rows[avgHead + 2]).slice(1, 4)).toEqual(['Average per complete day', 'Share', 'Complete days'])
    expect(val(rows[avgHead + 3 + all.sites.length], 0)).toBe('Site averages added together')
  })

  it('marks estimated All-sites averages', async () => {
    // Without combining, "Ridge Trail" stops where "Ridge Trial" starts: the sites cover different periods.
    const config = defaultConfig()
    const { wb, engine } = await workbookFor(config, false)
    const snap = await engine.compute(config)
    const all = snap.analysis.scopes[0]
    expect(all.hourOfDay.all.method).toBe('sum-of-site-averages')
    const hod = wb.sheet('Hour of day').rows
    const allHeader = hod.findIndex((r) => val(r, 0) === 'Hour starting')
    expect(String(val(hod[allHeader + 26], 0))).toMatch(/^Estimated/)
    expect(val(hod[allHeader + 26], 1)).toBe('estimated')
    const recs = records(wb.sheet('Data – Hour of day')).filter((r) => r.Scope === 'All sites' && r.Year === 'All years')
    expect(recs).toHaveLength(24)
    expect(recs.every((r) => r.Note === ESTIMATED_NOTE)).toBe(true)
    const dowEstimated = all.dayOfWeek.all.rows.filter((r) => r.estimated && r.avg !== null).length
    expect(records(wb.sheet('Data – Day of week')).filter((r) => r.Scope === 'All sites' && r.Note === ESTIMATED_NOTE).length).toBeGreaterThanOrEqual(dowEstimated)
    const basis = records(wb.sheet('Data – Year totals')).filter((r) => r['Average based on'] === ESTIMATED_NOTE)
    expect(basis.length).toBe(all.seasonTotals.filter((r) => r.avgMethod === 'sum-of-site-averages').length)
  })

  it('reports season change rows with like-for-like and raw comparability', async () => {
    const { wb } = await workbookFor(defaultConfig(), false)
    const recs = records(wb.sheet('Data – Year change'))
    const r = recs.find((x) => x.Scope === 'Nordic Loop' && x.Year === '2023')!
    expect(r['Previous year']).toBe('2022')
    // 2022 has data only from Nov 1 (17% coverage), so the raw change is not comparable; like-for-like uses Nov–Dec.
    expect(r['Raw change comparable']).toBe('not comparable: partial year')
    expect(r['Like-for-like result']).toBe('Shown')
    expect(r['Overlapping days']).toBe(61)
    const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d)
    const lfl = (y: number) => refSum((h) => h.name === 'Nordic Loop' && h.start >= day(y, 11, 1) && h.start < day(y + 1, 1, 1))
    expect(r['Like-for-like users']).toBe(lfl(2023))
    expect(r['Like-for-like users, previous']).toBe(lfl(2022))
  })

  it('fills Coverage and Quality', async () => {
    const { wb } = await workbookFor(winter(), false)
    const cov = records(wb.sheet('Coverage'))
    const whole = cov.find((r) => r.Site === 'Valley Path' && r.Season === 'Whole record')!
    expect(whole['First record']).toBe(serial(Date.UTC(2022, 10, 1)))
    expect(whole['Hours covered']).toBe(REF.filter((h) => h.serial === 'DEMO03').length)
    const s1 = cov.find((r) => r.Site === 'Nordic Loop' && r.Season === '2022–23')!
    expect(s1).toMatchObject({ 'Days in season': 212, 'Complete days': 212, Coverage: 1 })
    const quality = records(wb.sheet('Quality'))
    const gap = quality.find((q) => q.Kind === 'Gap in the data')!
    // From and To are both inclusive: the first and the last missing hour (data resumes Aug 19, 00:00).
    expect(gap).toMatchObject({ Site: 'Valley Path', From: serial(Date.UTC(2023, 7, 5)), To: serial(Date.UTC(2023, 7, 18, 23)), Count: 336 })
    expect(String(gap.Details)).toContain('treated as missing, not zero')
  })
})

describe('report workbook: Missing days', () => {
  it('lists every range without full data per site and year, the days after the latest data, and complete years', async () => {
    const { wb } = await workbookFor(defaultConfig(), false)
    const sheet = wb.sheet('Missing days')
    expect(texts(sheet.rows[0])).toEqual(['Site', 'Year', 'From', 'To', 'Days', 'Missing', 'Hours recorded', 'Hours excluded', 'Note'])
    const rows = records(sheet)
    const of = (site: string, year: string) => rows.filter((r) => r.Site === site && r.Year === year)
    const day = (y: number, m: number, d: number) => serial(Date.UTC(y, m - 1, d))
    // The logging gap in the sample: no records from Aug 5, 00:00 until Aug 19, 00:00.
    expect(of('Valley Path', '2023')).toEqual([
      { Site: 'Valley Path', Year: '2023', From: day(2023, 8, 5), To: day(2023, 8, 18), Days: 14, Missing: 'No data', 'Hours recorded': null, 'Hours excluded': null, Note: null },
    ])
    // The sample starts on Nov 1, 2022.
    expect(of('Nordic Loop', '2022')).toEqual([
      expect.objectContaining({ From: day(2022, 1, 1), To: day(2022, 10, 31), Days: 304, Missing: 'No data', Note: "Before this site's first record (Nov 1, 2022)" }),
    ])
    expect(of('Nordic Loop', '2024')).toEqual([expect.objectContaining({ From: day(2024, 1, 1), To: day(2024, 12, 31), Days: 0, Missing: 'None' })])
    // The last download ends Jun 2, 2025 at 09:00.
    expect(of('Nordic Loop', '2025')).toEqual([
      expect.objectContaining({ From: day(2025, 6, 2), To: day(2025, 6, 2), Days: 1, Missing: 'Partial day', 'Hours recorded': 9 }),
      expect.objectContaining({ From: day(2025, 6, 3), To: day(2025, 12, 31), Days: 212, Missing: 'After your latest data' }),
    ])
    // "Ridge Trial" (not combined here) takes over from "Ridge Trail" where the second download starts adding hours.
    expect(of('Ridge Trail', '2024').at(-1)).toMatchObject({ To: day(2024, 12, 31), Missing: 'No data', Note: "After this site's last record (Jun 3, 2024)" })
    expect(sheet.rows.slice(1).every((r) => r[2].s === STYLE.date && r[3].s === STYLE.date)).toBe(true)
  })

  it('shows days excluded by you, and partial days with the excluded hours', async () => {
    let config = winter()
    config = addExclusion(config, exclusionFromDays({ kind: 'site', name: 'Nordic Loop' }, '2024-01-10', '2024-01-12', 'Event'))
    config = addExclusion(config, { appliesTo: { kind: 'site', name: 'Nordic Loop' }, start: '2024-01-14T02:00', end: '2024-01-14T06:00', source: 'manual', reason: 'Spike' })
    const { wb } = await workbookFor(config, false)
    const rows = records(wb.sheet('Missing days')).filter((r) => r.Site === 'Nordic Loop' && r.Season === '2023–24')
    expect(rows).toEqual([
      expect.objectContaining({ From: serial(Date.UTC(2024, 0, 10)), To: serial(Date.UTC(2024, 0, 12)), Days: 3, Missing: 'Excluded by you', 'Hours excluded': 72 }),
      expect.objectContaining({ From: serial(Date.UTC(2024, 0, 14)), Days: 1, Missing: 'Partial day', 'Hours recorded': 20, 'Hours excluded': 4 }),
    ])
  })
})

describe('report workbook: About sheet', () => {
  it('documents the project, season, sites, exclusions and methodology, then the disclaimer', async () => {
    let config = winter({ ...defaultConfig(), projectName: 'Valley trails' })
    config = combineSites(config, 'Ridge Trial', 'Ridge Trail', ['Ridge Trial']).config
    config = setSiteSettings(config, 'Valley Path', { halve: true, notes: 'Out and back' })
    config = addExclusion(config, exclusionFromDays({ kind: 'site', name: 'Nordic Loop' }, '2024-01-14', '2024-01-14', 'Counter knocked over'))
    config = { ...config, season: { ...config.season, weekStart: 'iso' } }
    const { wb } = await workbookFor(config, false)
    const rows = wb.sheet('About').rows
    const pair = (k: string) => rows.find((r) => val(r, 0) === k)
    expect(val(pair('Project'), 1)).toBe('Valley trails')
    expect(pair('Generated')?.[1]).toEqual({ v: serial(Date.UTC(2026, 11, 6, 10, 15)), s: STYLE.datetime })
    expect(val(pair('App version'), 1)).toBe('0.1.0')
    expect(val(pair('Season definition'), 1)).toBe('Winter: Nov 1 – May 31')
    expect(String(val(pair('Labels'), 1))).toContain('2024–25')
    expect(String(val(pair('Wording'), 1))).toContain('"season"')
    expect(val(pair('Week numbering'), 1)).toBe('ISO weeks (Mon–Sun)')
    expect(String(val(pair('Hourly data'), 0))).toBe('Hourly data')

    const siteHeader = rows.findIndex((r) => val(r, 0) === 'Site')
    expect(texts(rows[siteHeader])).toEqual([
      'Site', 'Names in counter files', 'Serial numbers', 'Divide counts by 2', 'Include in All-sites totals', 'When counters overlap', 'Users removed by exclusions', 'Notes',
    ])
    expect(texts(rows[siteHeader + 2]).slice(0, 5)).toEqual(['Ridge Trail', 'Ridge Trail, Ridge Trial', 'DEMO02', 'No', 'Yes'])
    expect(texts(rows[siteHeader + 3])).toContain('Out and back')
    expect(val(rows[siteHeader + 3], 3)).toBe('Yes')
    const removed = refSum((h) => h.name === 'Nordic Loop' && h.start >= Date.UTC(2024, 0, 14) && h.start < Date.UTC(2024, 0, 15))
    expect(rows[siteHeader + 1][6]).toEqual({ v: removed, s: STYLE.integer })

    const exHeader = rows.findIndex((r) => val(r, 0) === 'Applies to')
    expect(texts(rows[exHeader + 1])).toEqual([
      'Site: Nordic Loop',
      serial(Date.UTC(2024, 0, 14)),
      serial(Date.UTC(2024, 0, 15)),
      '1 day',
      'Counter knocked over',
      'Manual',
    ])

    const text = rows.map((r) => r.map((c) => (typeof c?.v === 'string' ? c.v : '')).join(' ')).join('\n')
    expect(text).toContain('Counts are counter passes (÷2 for halved sites). A person passing several counters, or doing')
    expect(text).toMatch(/daylight saving time/)
    expect(text).toMatch(/treated as missing, not zero/)
    expect(text).toMatch(/at least 28 full days/)
    expect(text).toContain('Not included in this workbook')
    expect(text).toContain('Hourly data (.csv)')

    // Disclaimer and compatibility sentence close the sheet; the manufacturer name appears nowhere else.
    const aboutTool = rows.findIndex((r) => val(r, 0) === 'About this tool')
    const tail = rows.slice(aboutTool + 1).map((r) => String(val(r, 0))).join(' ')
    expect(tail).toBe(`${COMPAT_SENTENCE} ${DISCLAIMER}`)
    const elsewhere = wb.sheets.flatMap((s) => s.rows.filter((_, i) => s.name !== 'About' || i <= aboutTool)).flatMap((r) => r.map((c) => c?.v))
    expect(elsewhere.filter((v) => typeof v === 'string' && /trafx/i.test(v))).toEqual([])
    for (const s of wb.strings) {
      expect(s).not.toMatch(/datanet/i)
      expect(s).not.toMatch(/:\/\/|www\./i)
    }
    expect(strFromU8(wb.files['docProps/core.xml'])).toContain('<dc:title>Valley trails report</dc:title>')
  })
})

describe('report workbook: hourly data and edge cases', () => {
  it('includes the Hourly data sheet only when asked and when it fits', async () => {
    expect((await workbookFor(winter(), false)).wb.sheets.some((s) => s.name === 'Hourly data')).toBe(false)
    expect((await workbookFor(winter(), true)).wb.sheet('Hourly data').rows.length).toBe(REF.length + 1)

    // Too many rows: left out even when asked, and the About sheet says why. (Synthetic data, empty analysis.)
    const config = defaultConfig()
    const empty = analyze({ sites: [], rawNames: [], fileStats: [], issues: [] }, config)
    const n = HOURLY_MAX_ROWS + 1
    const bins: Bin[] = new Array(n)
    const t0 = Date.UTC(2010, 0, 1)
    for (let i = 0; i < n; i++) bins[i] = { start: t0 + i * HOUR_MS, hours: 1, value: 1 }
    const data: ProcessedData = {
      sites: [{ site: 'Big', rawNames: ['Big'], devices: ['X1'], settings: { halve: false, includeInAll: true, deviceOverlap: 'one' }, bins, excluded: [], deviceOverlapHours: 0, hasHourly: true, hasCoarse: false }],
      rawNames: [],
      fileStats: [],
      issues: [],
    }
    expect(hourlyRowCount(data)).toBe(n)
    const wb = readWorkbook(buildReportWorkbook(empty, data, config, { includeHourly: true, generatedAt: GENERATED_AT, appVersion: '0.1.0' }))
    expect(wb.sheets.some((s) => s.name === 'Hourly data')).toBe(false)
    expect(wb.strings.some((s) => s.includes('more than one sheet can hold'))).toBe(true)
  })

  it('writes the hourly CSV: BOM, CRLF, naive times, unrounded halved values, escaped formulas', async () => {
    const t = ms(2025, 3, 1)
    const text = buildCounterFile({
      logs: [
        hourlyLog({ serial: 'CS0001', name: '=SUM(A1)', from: t, hours: 3, count: (_, i) => [3, 0, 5][i] }),
        dailyLog({ serial: 'CS0002', name: 'Daily Trail', from: t, days: 2, count: () => 7 }),
      ],
    })
    const engine = new Engine()
    await engine.addFiles([{ name: 'csv.TXT', bytes: utf8Bytes(text), addedAt: ADDED_AT }])
    await engine.compute(setSiteSettings(defaultConfig(), '=SUM(A1)', { halve: true }))
    const csv = await engine.buildHourlyCsv()
    expect(csv).toBe(
      '﻿Site,Start,Hours,Users\r\n' +
        "'=SUM(A1),2025-03-01 00:00,1,1.5\r\n" +
        "'=SUM(A1),2025-03-01 01:00,1,0\r\n" +
        "'=SUM(A1),2025-03-01 02:00,1,2.5\r\n" +
        'Daily Trail,2025-03-01 00:00,24,7\r\n' +
        'Daily Trail,2025-03-02 00:00,24,7\r\n',
    )
    const data: ProcessedData = { sites: [], rawNames: [], fileStats: [], issues: [] }
    expect(buildHourlyCsv(data)).toBe('﻿Site,Start,Hours,Users\r\n')
  })

  it('escapes special characters and handles daily-only sites', async () => {
    const t = ms(2025, 1, 1)
    const text = buildCounterFile({
      logs: [
        hourlyLog({ serial: 'SP0001', name: 'A&B <Trail> "x"', from: t, hours: 24 * 40, count: (s) => new Date(s).getUTCHours() % 5 }),
        dailyLog({ serial: 'SP0002', name: "O'Neil Daily", from: t, days: 40, count: () => 30 }),
      ],
    })
    const config = { ...defaultConfig(), projectName: 'Tom & Jerry <test>' }
    const { wb } = await workbookFor(config, true, [{ name: 'x&y.TXT', bytes: utf8Bytes(text), addedAt: ADDED_AT }])
    expect(val(wb.sheet('About').rows.find((r) => val(r, 0) === 'Project'), 1)).toBe('Tom & Jerry <test>')
    const scopes = records(wb.sheet('Data – Year totals')).map((r) => r.Scope)
    expect(scopes).toEqual(['All sites', 'A&B <Trail> "x"', "O'Neil Daily"])
    const hod = wb.sheet('Hour of day').rows
    const daily = hod.findIndex((r) => val(r, 0) === "O'Neil Daily")
    expect(val(hod[daily + 2], 0)).toBe('Hour-of-day needs hourly data; this site records daily (or multi-hour) totals.')
    expect(records(wb.sheet('Data – Hour of day')).some((r) => r.Scope === "O'Neil Daily")).toBe(false)
    expect(records(wb.sheet('Hourly data')).filter((r) => r.Site === "O'Neil Daily").every((r) => r.Hours === 24)).toBe(true)
    expect(strFromU8(wb.files['docProps/core.xml'])).toContain('Tom &amp; Jerry &lt;test&gt; report')
  })

  it('builds a valid workbook with no data at all', async () => {
    const engine = new Engine()
    await engine.compute(defaultConfig())
    const wb = readWorkbook(await engine.buildWorkbook({ includeHourly: true, generatedAt: GENERATED_AT }))
    expect(wb.sheets).toHaveLength(19)
    expect(val(wb.sheet('About').rows.find((r) => val(r, 0) === 'Data in the files'), 1)).toBe('No data')
    expect(records(wb.sheet('Data – Year totals'))).toEqual([])
    expect(records(wb.sheet('Missing days'))).toEqual([])
    expect(val(wb.sheet('Quality').rows[1], 10)).toBe('No data quality issues found.')
    expect(wb.sheet('Hourly data').rows).toHaveLength(1)
  })
})

describe('report workbook: coverage display, split months, About wording and metadata', () => {
  const site = (name: string, bins: Bin[]): ProcessedData['sites'][number] => ({
    site: name,
    rawNames: [name],
    devices: ['X1'],
    settings: { halve: false, includeInAll: true, deviceOverlap: 'one' },
    bins,
    excluded: [],
    deviceOverlapHours: 0,
    hasHourly: true,
    hasCoarse: false,
  })
  const hoursFrom = (from: number, n: number): Bin[] => Array.from({ length: n }, (_, i) => ({ start: from + i * HOUR_MS, hours: 1, value: 1 }))
  const build = (sites: ProcessedData['sites'], config: ProjectConfig) => {
    const data: ProcessedData = { sites, rawNames: [], fileStats: [], issues: [] }
    return readWorkbook(buildReportWorkbook(analyze(data, config), data, config, { includeHourly: false, generatedAt: GENERATED_AT, appVersion: '0.1.0' }))
  }

  it('never shows a partial season just under 90% as 90%', () => {
    // Winter 2024–25 has 212 days = 5,088 hours; 4,579 covered (to May 31, so not in progress) = 89.996%: partial.
    const end = Date.UTC(2025, 5, 1)
    const wb = build([site('Ridge Loop', hoursFrom(end - 4579 * HOUR_MS, 4579))], winter())
    const totals = records(wb.sheet('Data – Season totals')).find((r) => r.Scope === 'Ridge Loop')!
    expect(totals.Status).toBe('partial')
    // Coverage cell: unrounded value, shown with 0.000% (89.996%) instead of 0.0% (90.0%).
    const sheet = wb.sheet('Data – Season totals')
    const col = texts(sheet.rows[0]).indexOf('Coverage')
    const cell = sheet.rows.find((r) => val(r, 0) === 'Ridge Loop')![col]
    expect(cell.v).toBeCloseTo(4579 / 5088, 12)
    expect(cell.s).toBe(10)
    expect(strFromU8(wb.files['xl/styles.xml'])).toContain('<numFmt numFmtId="169" formatCode="0.000%"/>')
    // Season headings in the wide sheets and the About summary floor below 90%.
    expect(wb.strings).toContain('2024–25 (partial, 89.9%)')
    expect(wb.strings.some((s) => s.includes('(partial, 90%)'))).toBe(false)
  })

  it('keeps the opening and closing parts of a month apart (season Jul 15 – Jul 14)', () => {
    const config = setSeason(defaultConfig(), { preset: 'custom', startMonth: 7, startDay: 15, endMonth: 7, endDay: 14, weekStart: 'season' })
    const wb = build([site('Ridge Loop', hoursFrom(Date.UTC(2024, 6, 15), 365 * 24))], config)
    const monthly = wb.sheet('Monthly').rows
    const labels = monthly.map((r) => val(r, 0)).filter((v) => typeof v === 'string' && /^[A-Z][a-z]+( \(|$)/.test(v) && v !== 'Month')
    expect(labels[0]).toBe('July (from Jul 15)')
    expect(labels[labels.length - 1]).toBe('July (to Jul 14)')
    const july = (label: string) => monthly.filter((r) => val(r, 0) === label).map((r) => val(r, 1))
    // One block per scope (All sites and the site): 17 and 14 days of 24 users.
    expect(july('July (from Jul 15)')).toEqual([17 * 24, 17 * 24])
    expect(july('July (to Jul 14)')).toEqual([14 * 24, 14 * 24])
    const recs = records(wb.sheet('Data – Monthly')).filter((r) => r.Scope === 'Ridge Loop' && r.Month === 'July')
    expect(recs.map((r) => [r['First day'], r['Total users']])).toEqual([
      [serial(Date.UTC(2024, 6, 15)), 17 * 24],
      [serial(Date.UTC(2025, 6, 1)), 14 * 24],
    ])
  })

  it('states the partial-week rule and the All-sites estimate rule correctly in the methodology', () => {
    const wb = build([site('Ridge Loop', hoursFrom(Date.UTC(2025, 0, 1), 48))], defaultConfig())
    // Paragraphs are word-wrapped over several rows: join them back into one line of text.
    const text = wb.sheet('About').rows.map((r) => r.map((c) => (typeof c?.v === 'string' ? c.v : '')).join(' ')).join(' ').replace(/\s+/g, ' ')
    expect(text).toContain('A week or month is partial when not all of its days inside the year are complete days')
    expect(text).not.toContain('fewer complete days than days in the year')
    expect(text).toContain('fewer than 3 such days in a period and some sites have full data on other days')
  })

  it('stamps the real generation time: true UTC in docProps, wall-clock time on the zip entries', () => {
    const wb = build([], defaultConfig())
    const created = new Date(2026, 11, 6, 10, 15, 30) // GENERATED_AT in this machine's zone
    expect(strFromU8(wb.files['docProps/core.xml'])).toContain(`<dcterms:created xsi:type="dcterms:W3CDTF">${created.toISOString().replace(/\.\d{3}Z$/, 'Z')}</dcterms:created>`)
    const config = defaultConfig()
    const empty: ProcessedData = { sites: [], rawNames: [], fileStats: [], issues: [] }
    const bytes = buildReportWorkbook(analyze(empty, config), empty, config, { includeHourly: false, generatedAt: GENERATED_AT, appVersion: '0.1.0' })
    // First local file header: DOS time at offset 10, DOS date at offset 12 (little endian).
    const dv = new DataView(bytes.buffer, bytes.byteOffset)
    expect(dv.getUint32(0, true)).toBe(0x04034b50)
    const time = dv.getUint16(10, true)
    const date = dv.getUint16(12, true)
    expect([(date >> 9) + 1980, (date >> 5) & 15, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2]).toEqual([2026, 12, 6, 10, 15, 30])
  })
})

describe('report workbook: ISO week labels match the chart table/CSV', () => {
  it('a single calendar year: Jan 1 (ISO W52 of the year before) is "W52 (previous year)", late December is "W52"', async () => {
    const text = buildCounterFile({
      logs: [hourlyLog({ serial: 'AB12CD', name: 'Example Trail', from: ms(2023, 1, 1), hours: 365 * 24 })],
    })
    const config = setSeason(defaultConfig(), { ...defaultConfig().season, weekStart: 'iso' })
    const { wb } = await workbookFor(config, false, [{ name: 'iso.TXT', bytes: utf8Bytes(text), addedAt: ADDED_AT }])
    const labels = wb.sheet('Weekly').rows.map((r) => val(r, 0)).filter((v): v is string => typeof v === 'string' && v.startsWith('W5'))
    expect(labels).toContain('W52 (previous year)')
    expect(labels).toContain('W52')
    expect(labels).not.toContain('W52 (next year)')
  })
})

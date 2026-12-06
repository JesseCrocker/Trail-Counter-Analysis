/**
 * Minimal, dependency-free XLSX (Office Open XML SpreadsheetML) writer built on fflate.
 *
 * Supports: multiple sheets, strings (shared strings table), numbers, booleans,
 * naive date/datetime cells (Ms timestamps -> Excel serials), a bold header
 * row, frozen header, auto-filter, column widths and a few number formats.
 */
import { strToU8, zipSync } from 'fflate'

export type CellFormat = 'general' | 'integer' | 'decimal1' | 'decimal2' | 'percent1' | 'percent2' | 'percent3' | 'date' | 'datetime' | 'text'

export interface Cell {
  /** null/undefined renders an empty cell. */
  v: string | number | boolean | null | undefined
  /** Number format. Dates/datetimes expect `v` as a naive-wall-clock Ms timestamp. */
  f?: CellFormat
  bold?: boolean
}

export type CellInput = Cell | string | number | boolean | null | undefined

export interface SheetSpec {
  /** Sheet name; sanitized and truncated to 31 chars, made unique. */
  name: string
  rows: CellInput[][]
  /** Treat the first row as a bold header, freeze it and add an auto-filter. Default true. */
  header?: boolean
  /** Column widths in characters. Missing entries are estimated from content. */
  widths?: number[]
}

/* Style indices in styles.xml cellXfs (order matters). */
const STYLE: Record<CellFormat, number> = {
  general: 0,
  integer: 2,
  decimal1: 3,
  decimal2: 4,
  percent1: 5,
  date: 6,
  datetime: 7,
  text: 8,
  percent2: 9,
  percent3: 10,
}
const BOLD_STYLE = 1 // bold general text (header)

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // strip characters that are illegal in XML 1.0 (matching control characters here is intentional)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
}

function colName(index: number): string {
  let n = index + 1
  let s = ''
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

/** Naive wall-clock ms (Date.UTC based) -> Excel serial date (1900 date system). */
export function msToExcelSerial(ms: number): number {
  return ms / 86_400_000 + 25569
}

function normalizeCell(c: CellInput): Cell {
  if (c !== null && typeof c === 'object') return c
  return { v: c }
}

function sanitizeSheetName(name: string, used: Set<string>): string {
  let base = name.replace(/[\\/?*[\]:]/g, ' ').replace(/^'+|'+$/g, '').trim() || 'Sheet'
  base = base.slice(0, 31)
  let candidate = base
  let i = 2
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${i++})`
    candidate = base.slice(0, 31 - suffix.length) + suffix
  }
  used.add(candidate.toLowerCase())
  return candidate
}

class SharedStrings {
  private map = new Map<string, number>()
  readonly list: string[] = []
  count = 0
  index(s: string): number {
    this.count++
    let i = this.map.get(s)
    if (i === undefined) {
      i = this.list.length
      this.list.push(s)
      this.map.set(s, i)
    }
    return i
  }
}

function displayLength(cell: Cell): number {
  const v = cell.v
  if (v === null || v === undefined) return 0
  if (cell.f === 'date') return 10
  if (cell.f === 'datetime') return 16
  if (typeof v === 'number') return Math.min(String(Math.round(v * 100) / 100).length + 2, 18)
  return String(v).length
}

function sheetXml(spec: SheetSpec, sst: SharedStrings): string {
  const header = spec.header !== false
  const rows = spec.rows.map((r) => r.map(normalizeCell))
  const nCols = rows.reduce((m, r) => Math.max(m, r.length), 0)
  const widths: number[] = []
  for (let c = 0; c < nCols; c++) {
    if (spec.widths && spec.widths[c] !== undefined) {
      widths.push(spec.widths[c])
      continue
    }
    let w = 6
    for (let r = 0; r < Math.min(rows.length, 500); r++) {
      const cell = rows[r][c]
      if (cell) w = Math.max(w, displayLength(cell) + (r === 0 && header ? 2 : 1))
    }
    widths.push(Math.min(w, 60))
  }

  const out: string[] = []
  out.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n')
  out.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">')
  if (nCols > 0 && rows.length > 0) {
    out.push(`<dimension ref="A1:${colName(nCols - 1)}${rows.length}"/>`)
  }
  out.push('<sheetViews><sheetView workbookViewId="0">')
  if (header && rows.length > 1) {
    out.push('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>')
    out.push('<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>')
  }
  out.push('</sheetView></sheetViews>')
  out.push('<sheetFormatPr defaultRowHeight="15"/>')
  if (nCols > 0) {
    out.push('<cols>')
    widths.forEach((w, i) => out.push(`<col min="${i + 1}" max="${i + 1}" width="${w.toFixed(1)}" customWidth="1"/>`))
    out.push('</cols>')
  }
  out.push('<sheetData>')
  rows.forEach((row, ri) => {
    const rn = ri + 1
    out.push(`<row r="${rn}">`)
    row.forEach((cell, ci) => {
      const ref = `${colName(ci)}${rn}`
      const v = cell.v
      const isHeader = header && ri === 0
      let s = cell.bold || isHeader ? BOLD_STYLE : STYLE[cell.f ?? 'general']
      if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) {
        if (s !== 0) out.push(`<c r="${ref}" s="${s}"/>`)
        return
      }
      if (typeof v === 'number') {
        let num = v
        if (cell.f === 'date' || cell.f === 'datetime') num = msToExcelSerial(v)
        if (cell.bold && cell.f && cell.f !== 'general') s = STYLE[cell.f] // keep number format over bold
        out.push(`<c r="${ref}" s="${s}"><v>${num}</v></c>`)
      } else if (typeof v === 'boolean') {
        out.push(`<c r="${ref}" s="${s}" t="b"><v>${v ? 1 : 0}</v></c>`)
      } else {
        out.push(`<c r="${ref}" s="${s}" t="s"><v>${sst.index(String(v))}</v></c>`)
      }
    })
    out.push('</row>')
  })
  out.push('</sheetData>')
  if (header && rows.length > 1 && nCols > 0) {
    out.push(`<autoFilter ref="A1:${colName(nCols - 1)}${rows.length}"/>`)
  }
  out.push('<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>')
  out.push('</worksheet>')
  return out.join('')
}

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="6">' +
  '<numFmt numFmtId="164" formatCode="#,##0.0"/>' +
  '<numFmt numFmtId="165" formatCode="0.0%"/>' +
  '<numFmt numFmtId="166" formatCode="yyyy-mm-dd"/>' +
  '<numFmt numFmtId="167" formatCode="yyyy-mm-dd hh:mm"/>' +
  '<numFmt numFmtId="168" formatCode="0.00%"/>' +
  '<numFmt numFmtId="169" formatCode="0.000%"/>' +
  '</numFmts>' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="11">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' + // 0 general
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' + // 1 bold
  '<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // 2 #,##0
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // 3 #,##0.0
  '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // 4 #,##0.00
  '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // 5 0.0%
  '<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // 6 date
  '<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // 7 datetime
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // 8 text
  '<xf numFmtId="168" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // 9 0.00%
  '<xf numFmtId="169" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' + // 10 0.000%
  '</cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>'

/** Build an .xlsx file. Returns the zipped bytes. */
export function buildXlsx(sheets: SheetSpec[], meta: { title?: string; creator?: string; created?: Date } = {}): Uint8Array {
  if (sheets.length === 0) throw new Error('A workbook needs at least one sheet')
  const sst = new SharedStrings()
  const used = new Set<string>()
  const names = sheets.map((s) => sanitizeSheetName(s.name, used))
  const sheetXmls = sheets.map((s) => sheetXml(s, sst))

  const files: Record<string, Uint8Array> = {}
  const put = (path: string, xml: string) => {
    files[path] = strToU8(xml)
  }

  put(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
      '</Types>',
  )
  put(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
      '</Relationships>',
  )
  const created = (meta.created ?? new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z')
  put(
    'docProps/core.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      `<dc:title>${esc(meta.title ?? 'Trail counter report')}</dc:title>` +
      `<dc:creator>${esc(meta.creator ?? 'Trail Counter Analysis')}</dc:creator>` +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created>` +
      '</cp:coreProperties>',
  )
  put(
    'docProps/app.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
      '<Application>Trail Counter Analysis</Application></Properties>',
  )
  put(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<bookViews><workbookView/></bookViews><sheets>' +
      names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
      '</sheets>' +
      // Defined names make the auto-filters recognised by Excel.
      (() => {
        const defs = sheets
          .map((s, i) => {
            const header = s.header !== false
            const nCols = s.rows.reduce((m, r) => Math.max(m, r.length), 0)
            if (!header || s.rows.length < 2 || nCols === 0) return ''
            const quoted = `'${names[i].replace(/'/g, "''")}'`
            return `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(quoted)}!$A$1:$${colName(nCols - 1)}$${s.rows.length}</definedName>`
          })
          .join('')
        return defs ? `<definedNames>${defs}</definedNames>` : ''
      })() +
      '</workbook>',
  )
  put(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `<Relationship Id="rId${names.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
      '</Relationships>',
  )
  put('xl/styles.xml', STYLES_XML)
  sheetXmls.forEach((xml, i) => put(`xl/worksheets/sheet${i + 1}.xml`, xml))
  put(
    'xl/sharedStrings.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sst.count}" uniqueCount="${sst.list.length}">` +
      sst.list.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('') +
      '</sst>',
  )
  // Fixed entry timestamps (the creation date) so identical content gives identical bytes.
  return zipSync(files, { level: 6, mtime: meta.created ?? new Date(2000, 0, 1) })
}

/** RFC 4180 CSV with a UTF-8 BOM so Excel opens non-ASCII text correctly. */
export type CsvValue = string | number | boolean | null | undefined

/**
 * Text a spreadsheet could read as a formula (CWE-1236, SPEC §8.3): it starts with = + - @ (or their full-width
 * forms), possibly after leading spaces, or with a tab or carriage return. Such text is prefixed with ' so it stays
 * text. A plain number written as text ("-5", "12.5%") is left alone: a spreadsheet reads it as that number, never as
 * a formula. Anything else that starts with '-', including "-1+cmd|…" or "-2+3", is escaped.
 */
const FORMULA_START = /^(?:[\t\r]|[ 　]*[=+\-@＝＋－＠])/
const PLAIN_NUMBER = /^-?\d+(?:\.\d+)?%?$/

function cell(v: CsvValue): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 1e6) / 1e6) : ''
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  let s = FORMULA_START.test(v) && !PLAIN_NUMBER.test(v) ? `'${v}` : v
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`
  return s
}

export function toCsv(rows: CsvValue[][], { bom = true }: { bom?: boolean } = {}): string {
  return (bom ? '﻿' : '') + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'
}

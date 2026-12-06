/** File-level parse entry point. OWNER: parser implementer. */
import { sha256Hex } from '../hash'
import type { ParsedFile, ParseIssue } from '../types'
import { parseCounterText, type ParseResult } from './counterFile'
import { decodeText } from './decode'

export { parseCounterText, type ParseResult } from './counterFile'
export { decodeText, sniffKind } from './decode'

export interface ParseFileInput {
  name: string
  bytes: Uint8Array
  /** Local wall clock "YYYY-MM-DDTHH:mm:ss". */
  addedAt: string
}

const NOT_RECOGNISED: ParseIssue = {
  kind: 'not-recognised',
  level: 'error',
  message: 'Not a recognised counter file: it could not be read as a counter text file. The file was not loaded.',
  count: 1,
}

/** Hash, decode and parse one file. Never throws for bad content: returns recognised=false with an issue. */
export async function parseFile(input: ParseFileInput): Promise<ParsedFile> {
  const { name, bytes, addedAt } = input
  const id = await sha256Hex(bytes)
  const issues: ParseIssue[] = []
  let result: ParseResult
  try {
    const { text, fallback } = decodeText(bytes)
    if (fallback) {
      issues.push({
        kind: 'decode-fallback',
        level: 'info',
        message:
          'This file is not standard UTF-8 text, so it was read as Western European (Latin-1) text. ' +
          'Accented letters in counter names may look different from what you expect.',
        count: 1,
      })
    }
    result = parseCounterText(text, name)
  } catch {
    // Defensive: the parser is not expected to throw, but bad content must never break loading.
    result = { logs: [], issues: [{ ...NOT_RECOGNISED }], recognised: false }
  }
  return {
    id,
    name,
    size: bytes.length,
    addedAt,
    logs: result.logs,
    issues: [...issues, ...result.issues],
    recognised: result.recognised,
  }
}

/**
 * Byte-level helpers. OWNER: parser implementer.
 */

/** Bytes inspected by sniffKind. */
const SNIFF_BYTES = 64 * 1024

/** Decode bytes as ISO-8859-1 (each byte is one code point U+0000–U+00FF). */
function decodeLatin1(bytes: Uint8Array): string {
  // Done by hand: TextDecoder('latin1') is windows-1252 in browsers and Node,
  // which differs for 0x80–0x9F.
  let out = ''
  const CHUNK = 0x2000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return out
}

function hasUtf8Bom(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
}

/** Decode file bytes: UTF-8 (fatal) first, falling back to latin1. Strips a UTF-8 BOM. */
export function decodeText(bytes: Uint8Array): { text: string; fallback: boolean } {
  const body = hasUtf8Bom(bytes) ? bytes.subarray(3) : bytes
  try {
    // ignoreBOM: true keeps any further U+FEFF (we already removed the leading BOM bytes).
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)
    return { text, fallback: false }
  } catch {
    return { text: decodeLatin1(body), fallback: true }
  }
}

/**
 * Classify by content: 'zip' (PK\x03\x04 or empty-zip PK\x05\x06 magic), 'text' (no NUL bytes in the
 * first 64 KiB and mostly printable/whitespace), else 'binary'.
 */
export function sniffKind(bytes: Uint8Array): 'zip' | 'text' | 'binary' {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  ) {
    return 'zip'
  }
  const sample = bytes.subarray(0, SNIFF_BYTES)
  if (sample.length === 0) return 'text'
  let control = 0
  let high = 0
  for (const b of sample) {
    if (b === 0) return 'binary'
    // Tab, LF, VT, FF, CR are whitespace; ESC/other C0 controls and DEL are not printable.
    if ((b < 0x20 && (b < 0x09 || b > 0x0d)) || b === 0x7f) control++
    else if (b >= 0x80) high++
  }
  // "Mostly printable": at most 5% control characters.
  if (control / sample.length > 0.05) return 'binary'
  if (high > 0) {
    // Bytes >= 0x80 are fine in UTF-8 text (or a few accented latin1 letters), but a sample that is
    // not UTF-8 and is dominated by high bytes is almost certainly binary.
    let utf8 = true
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: true })
    } catch {
      utf8 = false
    }
    if (!utf8 && high / sample.length > 0.3) return 'binary'
  }
  return 'text'
}

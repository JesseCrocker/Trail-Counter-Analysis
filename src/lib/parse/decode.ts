/**
 * Byte-level helpers. OWNER: parser implementer.
 * (Telling text from binary and zip happens before parsing, in sniffContent in ../ingest.ts.)
 */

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

/**
 * Decode file bytes: UTF-8 (fatal) first, falling back to latin1. Strips a UTF-8 BOM.
 *
 * NUL characters are removed (SPEC §2.1). Counter files never contain them, but some terminal programs insert stray
 * NUL bytes when saving a dock download. Left in, one before a value ("…name   :\0Ridge") would end up in a counter
 * name or stop a header or data row from being read. A NUL byte is never part of a multi-byte UTF-8 sequence, so
 * removing it after decoding changes nothing else.
 */
export function decodeText(bytes: Uint8Array): { text: string; fallback: boolean } {
  const body = hasUtf8Bom(bytes) ? bytes.subarray(3) : bytes
  let text: string
  let fallback = false
  try {
    // ignoreBOM: true keeps any further U+FEFF (we already removed the leading BOM bytes).
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)
  } catch {
    text = decodeLatin1(body)
    fallback = true
  }
  return { text: text.replaceAll('\0', ''), fallback }
}

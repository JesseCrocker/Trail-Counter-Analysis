/** Normalise a counter name: trim and collapse internal whitespace runs to one space (SPEC §2.3). */
export function normalizeName(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

/** Loose key for "same name" comparison: lowercase, letters and digits only. */
export function looseKey(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/** Locale-aware, case-insensitive, numeric-aware comparison for sorting site names. */
export function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }) || (a < b ? -1 : a > b ? 1 : 0)
}

/**
 * Default counter name of a counter that was never configured (SPEC §2.7). It is a value read from the user's own
 * files ("*Counter name" header), not manufacturer text, so matching it is allowed.
 */
export const FACTORY_NAME = 'FRESH FROM FACTORY'

/** True when a counter name read from a file is the factory default (case- and whitespace-insensitive). */
export function isFactoryCounterName(raw: string): boolean {
  return normalizeName(raw).toUpperCase() === FACTORY_NAME
}

/** Factory default or its disambiguated form "FRESH FROM FACTORY (<serial>)" (case- and whitespace-insensitive). */
const FACTORY_DERIVED = /^FRESH FROM FACTORY(?: \(.+\))?$/

/**
 * True for a raw name the parser derived from the factory default name: "FRESH FROM FACTORY" (no serial) or
 * "FRESH FROM FACTORY (<serial>)" (SPEC §2.7). Such names say nothing about where a counter stood, so they are never
 * suggested as spelling variants of other names (SPEC §6.4).
 */
export function isFactoryDerivedName(name: string): boolean {
  return FACTORY_DERIVED.test(normalizeName(name).toUpperCase())
}

/** Raw name for a factory-default log that has records: the serial keeps different unconfigured counters apart. */
export function factoryRawName(serial: string | null): string {
  return serial === null ? FACTORY_NAME : normalizeName(`${FACTORY_NAME} (${serial})`)
}

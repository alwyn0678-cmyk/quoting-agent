/**
 * Road door ends (P1b road, design §1; ASSUMPTIONS.md L1–L4). A road end is an address, identified by
 * its ISO country and postcode. A postcode is always a STRING — leading zeros ("01067") and letters
 * ("3011AB") are part of it — and is normalised per country to one canonical spelling:
 *   NL 4 digits (no leading 0), optionally + 2 letters: "3011 ab" → "3011AB", "5928" stays "5928";
 *   DE, FR, IT, ES 5 digits; BE, AT, DK 4 digits; PL "00-001" (also written "00001").
 * A leading code of the same country ("DE-60311") is accepted, since that is how the canonical door
 * key itself is written. A country without a format here is not a road country: the gate escalates it.
 */

export const ROAD_COUNTRIES = ["NL", "DE", "BE", "AT", "DK", "FR", "IT", "ES", "PL"] as const;
export type RoadCountry = (typeof ROAD_COUNTRIES)[number];

/** Per country: the accepted shape (spaces removed, upper-cased) and its canonical spelling. */
const FORMATS: Readonly<Record<RoadCountry, { re: RegExp; canonical: (m: RegExpExecArray) => string }>> = {
  NL: { re: /^([1-9]\d{3})([A-Z]{2})?$/, canonical: (m) => `${m[1]}${m[2] ?? ""}` },
  DE: { re: /^(\d{5})$/, canonical: (m) => m[1]! },
  BE: { re: /^(\d{4})$/, canonical: (m) => m[1]! },
  AT: { re: /^(\d{4})$/, canonical: (m) => m[1]! },
  DK: { re: /^(\d{4})$/, canonical: (m) => m[1]! },
  FR: { re: /^(\d{5})$/, canonical: (m) => m[1]! },
  IT: { re: /^(\d{5})$/, canonical: (m) => m[1]! },
  ES: { re: /^(\d{5})$/, canonical: (m) => m[1]! },
  PL: { re: /^(\d{2})-?(\d{3})$/, canonical: (m) => `${m[1]}-${m[2]}` },
};

export function isRoadCountry(country: unknown): country is RoadCountry {
  return typeof country === "string" && Object.hasOwn(FORMATS, country);
}

/** The canonical postcode, or null when it is malformed or the country has no road format. */
export function normalizePostcode(country: string, raw: string): string | null {
  if (!isRoadCountry(country)) return null;
  const prefix = new RegExp(`^${country}[\\s-]+`);
  const compact = raw.trim().toUpperCase().replace(prefix, "").replace(/\s+/g, "");
  const m = FORMATS[country].re.exec(compact);
  return m ? FORMATS[country].canonical(m) : null;
}

export interface DoorEnd {
  country: RoadCountry;
  /** Canonical (normalizePostcode). */
  postcode: string;
}

/** The canonical road end, as priced, matched and shown: "DE-60311", "PL-00-001". */
export function doorKey(end: DoorEnd): string {
  return `${end.country}-${end.postcode}`;
}

/** A door key back to its end; null for anything that is not a canonical road end (e.g. a UN/LOCODE). */
export function parseDoorKey(key: string): DoorEnd | null {
  const country = key.slice(0, 2);
  const postcode = key.slice(3);
  if (key[2] !== "-" || !isRoadCountry(country) || normalizePostcode(country, postcode) !== postcode) return null;
  return { country, postcode };
}

/** A place name as the postcode data may hold one (postcode-places.json; its generator drops any other):
 *  letters, digits, spaces and . ' ( ) / - only — no markup, braces or control characters; at most 60. */
export const PLACE_NAME = /^[\p{L}\p{N}'][\p{L}\p{M}\p{N} .'()/-]{0,59}$/u;

/** How each country's postcodes are written in running text (separators and case as people type them),
 *  bounded so a postcode is never read out of a longer number. NL letters are optional. */
const IN_TEXT: Readonly<Record<RoadCountry, RegExp>> = {
  NL: /(?<![0-9])([1-9][0-9]{3})(?:[ \t]?([A-Za-z]{2}))?(?![A-Za-z0-9])/g,
  DE: /(?<![0-9])[0-9]{5}(?![0-9])/g,
  FR: /(?<![0-9])[0-9]{5}(?![0-9])/g,
  IT: /(?<![0-9])[0-9]{5}(?![0-9])/g,
  ES: /(?<![0-9])[0-9]{5}(?![0-9])/g,
  BE: /(?<![0-9])[0-9]{4}(?![0-9])/g,
  AT: /(?<![0-9])[0-9]{4}(?![0-9])/g,
  DK: /(?<![0-9])[0-9]{4}(?![0-9])/g,
  PL: /(?<![0-9])[0-9]{2}[- ]?[0-9]{3}(?![0-9])/g,
};

/**
 * Whether the text contains this (canonical) postcode, compared after normalisation (review A M6): a
 * model may only report a road postcode the customer actually wrote. An NL postcode written with its
 * letters also counts as its four digits; the letters a model adds must be in the text.
 */
export function postcodeInText(end: DoorEnd, text: string): boolean {
  for (const m of text.matchAll(IN_TEXT[end.country])) {
    if (normalizePostcode(end.country, m[0]) === end.postcode) return true;
    if (end.country === "NL" && m[1] === end.postcode) return true;
  }
  return false;
}

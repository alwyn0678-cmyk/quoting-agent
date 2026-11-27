import data from "./postcode-places.json" with { type: "json" };
import { normalizePostcode } from "./postcodes.js";

export { PLACE_NAME } from "./postcodes.js";

/**
 * A road door's town, from public data: the GeoNames postal-code files for NL, DE, AT and BE (CC BY 4.0;
 * NOTICE), reduced by scripts/gen-postcode-places.ts to one place per postcode, or none (ASSUMPTIONS.md
 * L69). NL keys on its four digits. Code-owned, reviewed data: the email's place text never names a door
 * (invariant 3).
 */
const PLACES: Readonly<Record<string, Readonly<Record<string, string>>>> = data;

/** The town of a postcode ("60311" → "Frankfurt am Main"), or null when the postcode is malformed or not
 *  in the data, or the country is not covered. */
export function placeName(country: string, postcode: string): string | null {
  const canonical = normalizePostcode(country, postcode);
  if (canonical === null || !Object.hasOwn(PLACES, country)) return null;
  const places = PLACES[country]!;
  const key = country === "NL" ? canonical.slice(0, 4) : canonical;
  return Object.hasOwn(places, key) ? places[key]! : null;
}

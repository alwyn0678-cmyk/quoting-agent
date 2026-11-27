import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PLACE_NAME, normalizePostcode } from "../packages/core/src/places/postcodes.js";

/**
 * Regenerates packages/core/src/places/postcode-places.json from the GeoNames postal-code files
 * (https://download.geonames.org/export/zip/ — NL.zip, DE.zip, AT.zip, BE.zip; CC BY 4.0, NOTICE):
 *   node --import tsx scripts/gen-postcode-places.ts <dir>/NL.txt <dir>/DE.txt <dir>/AT.txt <dir>/BE.txt
 * The downloaded files are untrusted data: they are only read as text, and a name that is not plain text
 * (PLACE_NAME) is dropped. Output: { country: { postcode: place } } — one place per postcode, or none.
 *
 * The rule (ASSUMPTIONS.md L69), per postcode:
 *  1. Key: the repo's normalised postcode (places/postcodes.ts); NL keys on its four digits. A postcode
 *     that does not normalise, or a country outside NL, DE, AT and BE, fails the run.
 *  2. Codes that are not doors are dropped. DE: a postcode none of whose rows GeoNames could locate (no
 *     accuracy) — the big-customer and PO-box codes, named after organisations ("Deutsche Post AG …",
 *     "… GmbH"). Any country: a row named as a PO box ("Eisenstadt Postfach", AT).
 *  3. A row's place is its name, NFC-normalised, up to a comma or a spaced slash ("Wien, Innere Stadt"
 *     → "Wien", "Graz,01.Bez.:Innere Stadt" → "Graz", "Hornstein / Vorištan" → "Hornstein").
 *  4. A row counts for a town: its community (GeoNames admin name 3) when that community is also one of
 *     the postcode's places, the municipality seat ("Mühlau" in Innsbruck → "Innsbruck"); else the place it
 *     is a district of ("Hamburg Billstedt" → "Hamburg", when "Hamburg" is one of its places); else itself.
 *  5. The postcode's town is its seat, when exactly one of its places is a seat (4020: Linz, although two
 *     of its three rows are villages of Leonding); else the town a strict majority of its rows count for;
 *     else none, and the route shows the postcode alone.
 * First-listed and shortest-name rules were measured and rejected: GeoNames lists AT 7000's villages
 * before Eisenstadt, and AT 6020's shortest place is the village Vill, not Innsbruck.
 */

const COUNTRIES = ["NL", "DE", "AT", "BE"] as const;
type Places = Record<string, Record<string, string>>;

/** The columns of a GeoNames postal-code row that the reduction reads. */
export interface GeoNamesRow {
  country: string;
  postcode: string;
  name: string;
  /** admin name 3: the community (municipality) for AT; a district or county elsewhere. */
  community: string;
  /** Whether GeoNames could place the row (its accuracy column is set). */
  located: boolean;
}

/** GeoNames postal-code text: tab-separated, 12 columns per row (the file's readme.txt). */
export function parseGeoNames(text: string): GeoNamesRow[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line !== "")
    .map((line, i) => {
      const f = line.split("\t");
      if (f.length !== 12) throw new Error(`line ${i + 1}: expected 12 columns, got ${f.length}`);
      return { country: f[0]!, postcode: f[1]!, name: f[2]!, community: f[7]!, located: f[11] !== "" };
    });
}

/** The place a row names (rule 3), or null when it is a PO box (rule 2) or not plain text. */
function placeOf(name: string): string | null {
  if (/\sPostfach$/.test(name)) return null;
  const place = name.normalize("NFC").split(/,|\s\/\s/)[0]!.trim();
  return PLACE_NAME.test(place) ? place : null;
}

/** The town of one postcode's rows (rules 4–5), or null. */
function townOf(group: readonly GeoNamesRow[]): string | null {
  const rows = group.flatMap((r) => {
    const place = placeOf(r.name);
    return place ? [{ place, community: r.community.normalize("NFC") }] : [];
  });
  const places = [...new Set(rows.map((r) => r.place))].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  const seats = new Set(rows.filter((r) => places.includes(r.community)).map((r) => r.community));
  if (seats.size === 1) return [...seats][0]!;
  const counts = new Map<string, number>();
  for (const r of rows) {
    const town = seats.has(r.community) ? r.community : places.find((p) => r.place.startsWith(`${p} `)) ?? r.place;
    counts.set(town, (counts.get(town) ?? 0) + 1);
  }
  for (const [town, n] of counts) if (n * 2 > rows.length) return town;
  return null;
}

/** GeoNames rows → { country: { postcode: town } } (rules 1–5). */
export function reducePlaces(rows: readonly GeoNamesRow[]): Places {
  const groups = new Map<string, { country: string; key: string; rows: GeoNamesRow[] }>();
  for (const r of rows) {
    if (!(COUNTRIES as readonly string[]).includes(r.country)) throw new Error(`country '${r.country}' is not one of ${COUNTRIES.join(", ")}`);
    const canonical = normalizePostcode(r.country, r.postcode);
    if (canonical === null) throw new Error(`${r.country} postcode '${r.postcode}' does not normalise`);
    const key = r.country === "NL" ? canonical.slice(0, 4) : canonical;
    const id = `${r.country}-${key}`;
    if (!groups.has(id)) groups.set(id, { country: r.country, key, rows: [] });
    groups.get(id)!.rows.push(r);
  }
  const out: Places = {};
  for (const g of groups.values()) {
    if (g.country === "DE" && !g.rows.some((r) => r.located)) continue;
    const town = townOf(g.rows);
    if (town !== null) (out[g.country] ??= {})[g.key] = town;
  }
  return out;
}

/** JSON with sorted keys and one postcode per line (reviewable diffs), compact otherwise. */
export function serialisePlaces(places: Places): string {
  const sorted = (keys: string[]) => keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const countries = sorted(Object.keys(places)).map((c) => {
    const entries = sorted(Object.keys(places[c]!)).map((k) => `${JSON.stringify(k)}: ${JSON.stringify(places[c]![k])}`);
    return `${JSON.stringify(c)}: {\n${entries.join(",\n")}\n}`;
  });
  return `{\n${countries.join(",\n")}\n}\n`;
}

function main(files: string[]): void {
  if (files.length === 0) throw new Error("usage: gen-postcode-places.ts <NL.txt> <DE.txt> <AT.txt> <BE.txt>");
  const rows = files.flatMap((f) => parseGeoNames(readFileSync(f, "utf8")));
  const places = reducePlaces(rows);
  const text = serialisePlaces(places);
  const out = resolve(dirname(fileURLToPath(import.meta.url)), "../packages/core/src/places/postcode-places.json");
  writeFileSync(out, text);
  for (const c of COUNTRIES) {
    const codes = new Set(rows.filter((r) => r.country === c).map((r) => r.postcode)).size;
    console.log(`${c}: ${rows.filter((r) => r.country === c).length} rows, ${codes} postcodes, ${Object.keys(places[c] ?? {}).length} named`);
  }
  console.log(`wrote ${out} (${Buffer.byteLength(text)} bytes)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

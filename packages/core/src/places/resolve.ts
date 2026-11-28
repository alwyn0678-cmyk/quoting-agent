import { AIRPORTS, airportNameIndex, isKnownAirport } from "./airports.js";
import { foldName as fold, isKnownLocode, locodesByName } from "./locodes.js";
import { countryOf, isIata, isUnlocode } from "./places.js";
import { placeName } from "./postcode-places.js";
import { doorKey, normalizePostcode, ROAD_COUNTRIES, type DoorEnd, type RoadCountry } from "./postcodes.js";
import { PORT_LABELS } from "./ports.js";

/**
 * Deterministic cross-check of the model's UN/LOCODE against the place text it came from. The model
 * maps "Rotterdam" → NLRTM; code verifies the mapping wherever it can, so a wrong but well-formed code
 * ("Antwerp" → NLRTM) is caught instead of silently pricing the wrong lane. The index covers the
 * canonical labels plus common local-language names; a code outside it is checked against the UNECE port
 * list's names (places/locodes.ts); a place neither knows is left to the model (unrecognised), never
 * rejected. An IATA code (air, P1b) is checked against the airport list instead.
 * A road door (P1b road) is checked against the country and town names its place text writes.
 */

/** Local-language and common alternative names → UN/LOCODE (canonical English labels are added below). */
const ALIASES: Readonly<Record<string, string>> = {
  "roterdã": "NLRTM", "roterdao": "NLRTM", "roterdam": "NLRTM", "rotterdamm": "NLRTM", "鹿特丹": "NLRTM",
  "antwerpen": "BEANR", "anvers": "BEANR", "amberes": "BEANR", "antuerpia": "BEANR", "安特卫普": "BEANR",
  "hamburgo": "DEHAM", "hambourg": "DEHAM", "汉堡": "DEHAM",
  "nueva york": "USNYC", "nova york": "USNYC", "nova iorque": "USNYC", "nyc": "USNYC", "纽约": "USNYC",
  "los angeles": "USLAX", "洛杉矶": "USLAX",
  "上海": "CNSHA", "宁波": "CNNGB", "深圳": "CNSZX", "青岛": "CNTAO", "厦门": "CNXMN", "天津": "CNTSN",
  "新加坡": "SGSIN", "cingapura": "SGSIN", "singapur": "SGSIN",
  "xangai": "CNSHA", "shanghái": "CNSHA", "schanghai": "CNSHA",
  "duisburgo": "DEDUI", "le havre": "FRLEH", "durbã": "ZADUR", "santos": "BRSSZ",
};

const INDEX: ReadonlyMap<string, string> = new Map([
  ...Object.entries(PORT_LABELS).map(([code, name]) => [fold(name), code] as const),
  ...Object.entries(ALIASES).map(([name, code]) => [fold(name), code] as const),
]);

const hasCjk = (s: string) => /\p{Script=Han}/u.test(s);

/** Known UN/LOCODEs named in a place text (word-bounded for alphabetic names, substring for Han). */
export function namedPorts(raw: string): string[] {
  const text = ` ${fold(raw)} `;
  const found = new Set<string>();
  for (const [name, code] of INDEX) {
    if (hasCjk(name) ? text.includes(name) : text.includes(` ${name} `)) found.add(code);
  }
  for (const m of raw.toUpperCase().matchAll(/\b[A-Z]{2}[A-Z2-9]{3}\b/g)) if (PORT_LABELS[m[0]]) found.add(m[0]);
  return [...found].sort();
}

/**
 * Known UN/LOCODE ports (the UNECE list, places/locodes.ts) named in a place text: by a name, whole words and
 * longest first ("General Santos" is not Santos), or by a known code written in capitals; a name of the
 * curated index means its curated port only ("Rotterdam" is NLRTM, not the listed USRAJ).
 */
export function namedLocodes(raw: string): string[] {
  const words = [...raw.normalize("NFKD").replace(/\p{M}/gu, "").matchAll(/[\p{L}\p{N}]+/gu)].map((m) => m[0]);
  const folded = words.map((w) => w.toLowerCase());
  const found = new Set<string>();
  for (let i = 0; i < words.length; ) {
    let n = words.length - i;
    for (; n > 0; n--) {
      const name = folded.slice(i, i + n).join(" ");
      const curated = INDEX.get(name);
      const codes = curated ? [curated] : locodesByName(name);
      if (codes.length === 0) continue;
      for (const c of codes) found.add(c);
      break;
    }
    if (n === 0 && isUnlocode(words[i]) && isKnownLocode(words[i]!)) found.add(words[i]!);
    i += Math.max(n, 1);
  }
  return [...found].sort();
}

/** Airport names, longest first, so a longer name is consumed before a name inside it (马德里 before 德里). */
const AIRPORT_INDEX = airportNameIndex()
  .map((e) => ({ ...e, folded: fold(e.name) }))
  .sort((x, y) => y.folded.length - x.folded.length || (x.folded < y.folded ? -1 : x.folded > y.folded ? 1 : 0));

/**
 * Listed airports named in a place text: by an airport's own name or its code in capitals ("Heathrow",
 * "LHR"; not mid-phrase in all-caps text), or by its city ("London" → LHR and LGW). A city counts only when the text names none of that
 * city's airports itself, so "London Heathrow" is LHR alone.
 */
export function namedAirports(raw: string): string[] {
  let text = ` ${fold(raw)} `;
  const specific = new Set<string>();
  const byCity = new Map<string, string[]>();
  for (const e of AIRPORT_INDEX) {
    let hit = false;
    if (hasCjk(e.folded)) {
      if (text.includes(e.folded)) {
        hit = true;
        text = text.split(e.folded).join(" ");
      }
    } else {
      const word = ` ${e.folded} `;
      while (text.includes(word)) {
        hit = true;
        text = text.replace(word, "  ");
      }
    }
    if (!hit) continue;
    if (e.specific) for (const c of e.codes) specific.add(c);
    else byCity.set(e.city, e.codes);
  }
  // A code is a capitalised three-letter token, but not one in the middle of an all-caps phrase: codes
  // are written before or after a name ("LONDON LHR", "LHR London", "Dubai DWC"), while "DEL" in
  // "CIUDAD DEL CABO" is a word of the name (review A).
  for (const m of raw.matchAll(/\b[A-Z]{3}\b/g)) {
    const capsBefore = /(?:^|[^\p{L}])\p{Lu}{2,}\s+$/u.test(raw.slice(0, m.index!));
    const capsAfter = /^\s+\p{Lu}{2,}(?:[^\p{L}]|$)/u.test(raw.slice(m.index! + 3));
    if (isKnownAirport(m[0]) && !(capsBefore && capsAfter)) specific.add(m[0]);
  }
  const named = new Set(specific);
  const namedCities = new Set([...specific].map((c) => AIRPORTS[c]!.city));
  for (const [city, codes] of byCity) if (!namedCities.has(city)) for (const c of codes) named.add(c);
  return [...named].sort();
}

export type PlaceCheck = "consistent" | "contradicts" | "unrecognised";

/** `code` is a UN/LOCODE (sea, rail, barge) or an IATA airport code (air). */
export function checkPlace(raw: string, code: string): PlaceCheck {
  if (isIata(code)) {
    const named = namedAirports(raw);
    if (named.length === 0 || !isKnownAirport(code)) return "unrecognised";
    return named.includes(code) ? "consistent" : "contradicts";
  }
  const named = namedPorts(raw);
  if (PORT_LABELS[code]) return named.length === 0 ? "unrecognised" : named.includes(code) ? "consistent" : "contradicts";
  if (!isKnownLocode(code)) return "unrecognised";
  // A listed code outside the curated list (ASSUMPTIONS.md C5): the text names it, or names another port —
  // a curated one anywhere, or a listed one of the same country. The full list names small places after
  // common words ("China" in Japan, "Porto" in Portugal), so a listed name abroad says nothing.
  const listed = namedLocodes(raw);
  if (listed.includes(code)) return "consistent";
  const other = [...named, ...listed.filter((c) => PORT_LABELS[c] || countryOf(c) === countryOf(code))];
  return other.length > 0 ? "contradicts" : "unrecognised";
}

// ── Road doors ────────────────────────────────────────────────────────────────────────────────

/** The road countries by name in en, nl, de, fr, es, pt, it, pl, da and zh (ASSUMPTIONS.md L74). */
const COUNTRY_NAMES: Readonly<Record<RoadCountry, readonly string[]>> = {
  NL: ["Netherlands", "Holland", "Nederland", "Niederlande", "Pays-Bas", "Países Bajos", "Paesi Bassi", "Holanda", "Holandia", "荷兰"],
  DE: ["Germany", "Deutschland", "Duitsland", "Allemagne", "Alemania", "Alemanha", "Germania", "Niemcy", "Tyskland", "德国"],
  BE: ["Belgium", "België", "Belgien", "Belgique", "Bélgica", "Belgio", "Belgia", "比利时"],
  AT: ["Austria", "Österreich", "Oesterreich", "Oostenrijk", "Autriche", "Áustria", "Østrig", "奥地利"],
  DK: ["Denmark", "Danmark", "Dänemark", "Danemark", "Denemarken", "Dinamarca", "Danimarca", "Dania", "丹麦"],
  FR: ["France", "Frankreich", "Frankrijk", "Francia", "França", "Francja", "Frankrig", "法国"],
  IT: ["Italy", "Italien", "Italië", "Italie", "Italia", "Itália", "Włochy", "意大利"],
  ES: ["Spain", "Spanien", "Spanje", "Espagne", "España", "Espanha", "Spagna", "Hiszpania", "西班牙"],
  PL: ["Poland", "Polen", "Pologne", "Polonia", "Polónia", "Polska", "波兰"],
};
const COUNTRY_INDEX: readonly { name: string; country: RoadCountry }[] = ROAD_COUNTRIES.flatMap((country) =>
  COUNTRY_NAMES[country].map((n) => ({ name: fold(n), country })),
);

/** A name is in folded text as whole words (alphabetic) or anywhere (Han). */
const names = (folded: string, name: string): boolean => (hasCjk(name) ? folded.includes(name) : folded.includes(` ${name} `));

/**
 * Why a door's place text contradicts it, or null (P1b road final review): the text names another road
 * country ("5020 Salzburg, Österreich" read as NL-5020), or a town that the public postcode data gives the
 * same postcode in another country ("5020 Salzburg" read as NL-5020). The reason uses code-owned words
 * only. A two-letter town is never matched: it could be an NL postcode's letters ("3665 AS" is not BE As).
 */
export function doorContradiction(raw: string, door: DoorEnd): string | null {
  const text = ` ${fold(raw)} `;
  const countries = [...new Set(COUNTRY_INDEX.filter((e) => e.country !== door.country && names(text, e.name)).map((e) => e.country))];
  if (countries.length > 0) return `names ${countries.join(", ")}`;
  const own = placeName(door.country, door.postcode);
  const ownWord = own ? fold(own) : null;
  const digits = door.country === "NL" ? door.postcode.slice(0, 4) : door.postcode;
  for (const country of ROAD_COUNTRIES) {
    if (country === door.country) continue;
    const postcode = normalizePostcode(country, digits);
    const town = postcode ? placeName(country, postcode) : null;
    if (!postcode || !town) continue;
    const word = fold(town);
    if (word.length > 2 && word !== ownWord && names(text, word)) return `names ${town}, which is ${doorKey({ country, postcode })}`;
  }
  return null;
}

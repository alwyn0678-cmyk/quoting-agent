import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { UNLOCODE_FILE } from "../packages/agents/src/sources/unlocode.js";
import { isUnlocode } from "../packages/core/src/places/places.js";

/**
 * Writes the local, gitignored packages/core/src/places/unlocode-ports.json from the UNECE UN/LOCODE code list
 * (https://unlocode.unece.org/publications/ — the release's csv/"UNLOCODE CodeListPart1.csv" … Part3). UNECE's
 * data is not distributed with this project (NOTICE): `npm run data:unlocode` (scripts/fetch-unlocode.ts)
 * downloads the pinned release under UNECE's terms and runs this reduction. From CSV files already downloaded:
 *   node --import tsx scripts/gen-unlocode-ports.ts --release 2025-1 --retrieved 2026-11-28 <Part1.csv> <Part2.csv> <Part3.csv>
 * The release and retrieval date are not in the files, so they are given. The downloaded files are untrusted
 * data: they are only parsed as CSV text, and a row outside the published layout or value sets (a field
 * count, code, change indicator, function or status the Recommendation 16 file layout does not define, or a
 * name that is not plain text) fails the run — nothing is guessed. Output: one line per port, sorted by code.
 *
 * The rule (ASSUMPTIONS.md C5):
 *  1. A row has the 12 fields of the file layout (unlocode.unece.org/docs/data-attributes): change, country,
 *     location, name, name without diacritics, subdivision, function, status, date, IATA, coordinates,
 *     remarks. A row without a location (a country header ".ANDORRA", a reference "Antwerp = Antwerpen") is
 *     not a location and is skipped.
 *  2. A port is a location whose function position 1 is "1" (Recommendation 16: a port exists within the
 *     location). The file has no position for inland water transport (8): river ports carry 1 (Duisburg
 *     DEDUI, Basel CHBSL). Rail, road and multimodal terminals without a port are not taken: with them the
 *     list is 0.8–1.2 MB rather than 0.5 MB; P1c's rail ends are in the curated list (places/ports.ts).
 *  3. Dropped: change indicator X (marked for deletion), status XX (to be removed from the next issue), RQ
 *     (request under consideration, not to be used until validated) and RR (request rejected, a legacy code).
 *     Kept: the approved and recognised statuses AA AC AF AI AM AQ AS RL RN; the legacy QQ (not re-verified
 *     since its date — Jebel Ali AEJEA is QQ) and UR (included on a user's request); and a blank status
 *     (seven recent entries, e.g. Neom SANEO). Any other status fails the run.
 *  4. Per code: its function digits ("12345---" → "12345"), its name with diacritics, then its other names —
 *     the name without diacritics where it differs ("Göteborg", "Goteborg"), and the names of the code's other
 *     rows (INNSA is listed as "Nhava Sheva (Jawaharlal Nehru)" and "Jawaharlal Nehru (Nhava Sheva)").
 */

/** One row of the code list, the fields the reduction reads. */
export interface LocodeRow {
  change: string;
  country: string;
  location: string;
  name: string;
  nameWoDiacritics: string;
  /** Eight positions, one per function: "1" port, "2" rail, "3" road, "4" air, "5" postal, "6" multimodal,
   *  "7" fixed installation, "B" border crossing; "-" absent; position 1 may hold "0" (function not known). */
  functions: string;
  status: string;
}

export interface Meta {
  release: string;
  retrieved: string;
}

/** A port: its code, function digits and names (rule 4). */
export type Port = readonly [code: string, functions: string, ...names: string[]];

const CHANGES = new Set(["", "+", "#", "|", "¦", "!", "=", "X"]);
const KEEP = new Set(["AA", "AC", "AF", "AI", "AM", "AQ", "AS", "RL", "RN", "QQ", "UR", ""]);
const DROP = new Set(["XX", "RQ", "RR"]);
const FUNCTIONS = /^[01A-][2-][3-][4-][5-][6-][7-][B-]$/;
const NAME = /^[\p{L}\p{N}'][\p{L}\p{M}\p{N} '().,/&=-]{0,79}$/u;

/** CSV text → rows of fields (RFC 4180: quoted fields, doubled quotes; LF or CRLF line ends). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") endField();
    else if (ch === "\n") endRow();
    else if (ch === "\r" && text[i + 1] === "\n") {
      endRow();
      i++;
    } else field += ch;
  }
  if (quoted) throw new Error("unterminated quoted field");
  if (field !== "" || row.length > 0) endRow();
  return rows;
}

/** Code-list CSV text → its location rows (rule 1). */
export function parseUnlocode(text: string): LocodeRow[] {
  return parseCsv(text).flatMap((f, i) => {
    const at = `line ${i + 1}`;
    if (f.length !== 12) throw new Error(`${at}: expected 12 fields, got ${f.length}`);
    const [change, country, location, name, nameWoDiacritics, , functions, status] = f as [string, string, string, string, string, string, string, string];
    if (!CHANGES.has(change)) throw new Error(`${at}: unknown change indicator '${change}'`);
    if (!/^[A-Z]{2}$/.test(country)) throw new Error(`${at}: country '${country}' is not two capitals`);
    if (location === "") return [];
    if (!/^[A-Z0-9]{3}$/.test(location)) throw new Error(`${at}: location '${location}' is not three capitals or digits`);
    if (!FUNCTIONS.test(functions)) throw new Error(`${at}: function '${functions}' is not the 8-position layout`);
    return [{ change, country, location, name, nameWoDiacritics, functions, status }];
  });
}

/** Location rows → ports (rules 2–4), sorted by code. */
export function reducePorts(rows: readonly LocodeRow[]): Port[] {
  const ports = new Map<string, { functions: string[]; names: string[] }>();
  for (const r of rows) {
    const code = `${r.country}${r.location}`;
    if (!KEEP.has(r.status) && !DROP.has(r.status)) throw new Error(`${code}: unknown status '${r.status}'`);
    if (r.functions[0] !== "1" || r.change === "X" || DROP.has(r.status)) continue;
    if (!isUnlocode(code)) throw new Error(`${code}: a port code outside the UN/LOCODE shape (digits 2–9 only)`);
    for (const n of [r.name, r.nameWoDiacritics]) if (!NAME.test(n)) throw new Error(`${code}: name '${n}' is not plain text`);
    const port = ports.get(code) ?? { functions: [], names: [] };
    port.functions.push(r.functions);
    for (const n of [r.name.normalize("NFC"), r.nameWoDiacritics.normalize("NFC")]) if (!port.names.includes(n)) port.names.push(n);
    ports.set(code, port);
  }
  return [...ports.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([code, p]) => {
      const digits = [...p.functions[0]!].map((_, i) => p.functions.map((f) => f[i]!).find((c) => c !== "-") ?? "-").join("").replace(/-/g, "");
      return [code, digits, ...p.names] as const;
    });
}

/** JSON: the release and the rule first, then one port per line (reviewable diffs). */
export function serialisePorts(meta: Meta, ports: readonly Port[]): string {
  const head = {
    source: `UNECE UN/LOCODE ${meta.release}, https://unlocode.unece.org/publications/ (UNLOCODE CodeListPart1-3.csv); see NOTICE`,
    release: meta.release,
    retrieved: meta.retrieved,
    rule: "function position 1 is 1 (port); change X and status XX, RQ, RR dropped; scripts/gen-unlocode-ports.ts, docs/ASSUMPTIONS.md C5",
    format: "[code, function digits, name, other names (without diacritics, other listings)]",
  };
  const fields = Object.entries(head).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  const lines = ports.map((p) => JSON.stringify(p));
  return `{\n${fields.join(",\n")},\n"ports": [\n${lines.join(",\n")}\n]\n}\n`;
}

/** Code-list CSV texts → the port-list file's text (rules 1–4), its ports and the location rows read. */
export function buildPortsFile(meta: Meta, csvTexts: readonly string[]): { text: string; ports: Port[]; rows: LocodeRow[] } {
  const rows = csvTexts.flatMap(parseUnlocode);
  const ports = reducePorts(rows);
  return { text: serialisePorts(meta, ports), ports, rows };
}

/** Writes the local port-list file and reports what it read. */
export function writePortsFile(meta: Meta, csvTexts: readonly string[]): void {
  const { text, ports, rows } = buildPortsFile(meta, csvTexts);
  writeFileSync(UNLOCODE_FILE, text);
  const statuses = new Map<string, number>();
  for (const r of rows) if (r.functions[0] === "1") statuses.set(r.status || "(blank)", (statuses.get(r.status || "(blank)") ?? 0) + 1);
  console.log(`${rows.length} locations; port rows by status: ${[...statuses].map(([s, n]) => `${s} ${n}`).join(", ")}`);
  console.log(`wrote ${UNLOCODE_FILE}: ${ports.length} ports (${Buffer.byteLength(text)} bytes)`);
}

function main(args: string[]): void {
  const flag = (name: string): string => {
    const i = args.indexOf(name);
    const value = i >= 0 ? args.splice(i, 2)[1] : undefined;
    if (!value) throw new Error(`usage: gen-unlocode-ports.ts --release <YYYY-N> --retrieved <YYYY-MM-DD> <Part1.csv> <Part2.csv> <Part3.csv> (missing ${name})`);
    return value;
  };
  const meta = { release: flag("--release"), retrieved: flag("--retrieved") };
  if (!/^\d{4}-\d$/.test(meta.release) || !/^\d{4}-\d{2}-\d{2}$/.test(meta.retrieved)) throw new Error("--release is YYYY-N, --retrieved is YYYY-MM-DD");
  if (args.length === 0) throw new Error("no code-list CSV files given");
  writePortsFile(meta, args.map((f) => readFileSync(f, "utf8")));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

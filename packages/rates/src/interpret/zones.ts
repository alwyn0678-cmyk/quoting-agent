import type { ZoneWire } from "../../../core/src/places/zones.js";
import type { ZoneSourceSpec } from "../mapping.js";
import { address, cellRef, colNumber } from "../read/grid.js";
import type { Ctx, ReadCell } from "./context.js";

/**
 * Road zone tables (research G07, R14; D2 `zones`): from the mapping (a person-confirmed constant, such
 * as the origin zone of a tariff "ab Hamburg") or from a zones sheet, laid out as rows (zone label |
 * prefix list) or columns (zone label header, prefix cells below). A prefix list reads "20-25; 27; 29":
 * single prefixes and ranges of the declared length; a stored number has lost its leading zero, so it is
 * padded to the length (1 → "01"), while typed text must already have it. Every label needs a declared
 * zone id. Overlaps are the strict loader's to find (it names the zones; the zone's label cell is kept).
 */

export interface ZonesResult {
  tables: Record<string, ZoneWire[]>;
  /** Every zone id, for line-end resolution. */
  ids: Set<string>;
  /** A zone's label cell (or the mapping, for a constant zone). */
  cells: Map<string, string>;
}

function prefixesOf(cell: ReadCell, prefixLen: number): { prefixes: string[]; ranges: { from: string; to: string }[] } | string {
  const prefixes: string[] = [];
  const ranges: { from: string; to: string }[] = [];
  const fix = (p: string): string | null => {
    const t = p.trim();
    if (!/^\d+$/.test(t)) return null;
    const padded = cell.type === "number" ? t.padStart(prefixLen, "0") : t;
    return padded.length === prefixLen ? padded : null;
  };
  for (const token of cell.text.split(/[;,]/).map((t) => t.trim()).filter((t) => t !== "")) {
    const m = /^(\d+)\s*[-–]\s*(\d+)$/.exec(token);
    if (m) {
      const [from, to] = [fix(m[1]!), fix(m[2]!)];
      if (!from || !to || from > to) return `'${token}' is not a range of ${prefixLen}-digit prefixes`;
      ranges.push({ from, to });
    } else {
      const p = fix(token);
      if (!p) return `'${token}' is not a ${prefixLen}-digit prefix`;
      prefixes.push(p);
    }
  }
  return prefixes.length + ranges.length === 0 ? "the cell lists no prefixes" : { prefixes, ranges };
}

export function buildZones(ctx: Ctx, sources: readonly ZoneSourceSpec[]): ZonesResult {
  const out: ZonesResult = { tables: {}, ids: new Set(), cells: new Map() };
  for (const src of sources) {
    if ("const" in src) {
      out.tables[src.table] = [...src.const];
      for (const z of src.const) {
        out.ids.add(z.id);
        out.cells.set(z.id, `mapping:zones.${src.table}`);
      }
      continue;
    }
    const sheet = ctx.sheet(src.sheet);
    if (!sheet) {
      ctx.add("INGEST_MAPPING_MISMATCH", `zone table '${src.table}': the file has no sheet '${src.sheet}'`, cellRef(src.sheet, "A1"));
      continue;
    }
    const entries: { label: string; labelRef: string; cells: ReadCell[] }[] = [];
    if (src.layout === "rows") {
      const [lc, pc] = [colNumber(src.label)!, colNumber(src.prefixes)!];
      for (let r = src.start_row; r <= Math.min(src.end_row ?? sheet.rowCount, sheet.rowCount); r++) {
        const label = ctx.read(sheet, r, lc);
        const list = ctx.read(sheet, r, pc);
        if (!label.ok || !list.ok) continue; // a formula: already reported as blocking
        if (label.cell.text.trim() === "" && list.cell.text.trim() === "") continue;
        entries.push({ label: label.cell.text.trim(), labelRef: label.cell.ref, cells: [list.cell] });
      }
    } else {
      for (let c = 1; c <= sheet.colCount; c++) {
        const label = ctx.read(sheet, src.header_row, c);
        if (!label.ok || label.cell.text.trim() === "") continue;
        const cells: ReadCell[] = [];
        for (let r = src.header_row + 1; r <= sheet.rowCount; r++) {
          const v = ctx.read(sheet, r, c);
          if (!v.ok) continue;
          if (v.cell.text.trim() === "") break;
          cells.push(v.cell);
        }
        entries.push({ label: label.cell.text.trim(), labelRef: label.cell.ref, cells });
      }
    }
    const zones: ZoneWire[] = [];
    for (const e of entries) {
      const id = Object.hasOwn(src.ids, e.label) ? src.ids[e.label]! : undefined;
      if (!id) {
        ctx.add("INGEST_MAPPING_MISMATCH", `zone '${e.label}' on sheet '${sheet.name}' has no zone id in the mapping`, e.labelRef);
        continue;
      }
      const zone: ZoneWire = { id, country: src.country, prefix_len: src.prefix_len, prefixes: [], ranges: [] };
      for (const cell of e.cells) {
        const p = prefixesOf(cell, src.prefix_len);
        if (typeof p === "string") ctx.add("INGEST_UNPARSEABLE_CELL", `zone '${e.label}': ${p}`, cell.ref);
        else {
          zone.prefixes!.push(...p.prefixes);
          zone.ranges!.push(...p.ranges);
        }
      }
      if (zone.prefixes!.length === 0) delete zone.prefixes;
      if (zone.ranges!.length === 0) delete zone.ranges;
      zones.push(zone);
      out.ids.add(id);
      out.cells.set(id, e.labelRef);
    }
    for (const label of Object.keys(src.ids)) {
      if (!entries.some((e) => e.label === label)) {
        ctx.add("INGEST_MAPPING_MISMATCH", `zone '${label}' is not on sheet '${sheet.name}'`, cellRef(sheet.name, address(1, 1)));
      }
    }
    if (zones.length > 0) out.tables[src.table] = zones;
  }
  return out;
}

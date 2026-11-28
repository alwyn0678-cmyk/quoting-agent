import { issue, type Issue, type IssueCode } from "../codes.js";
import { MAX_SOURCE_TEXT, normalizeSourceText, sourceTextHash, type MappingSpec } from "../mapping.js";
import {
  address, cellRef, parseAddress, parseRange, sheetByName, valueCell, type CellType, type Grid, type GridSheet,
} from "../read/grid.js";
import type { FuelRuleWire } from "../../../core/src/pricing/fuel.js";

/**
 * What every interpreter step shares: the grid, the mapping, the caller's options, the issues found so
 * far, and the cells accounted for. Every cell the interpreter reads goes through `read`, which applies
 * the formula policy (blocked, or the cached value reported) and follows merged ranges to their origin;
 * every cell it reads or a declaration covers is "accounted", so content nobody mapped can be reported
 * instead of silently dropped (research XEN-UP: "nothing is silently dismissed").
 */

export interface Catalog {
  /** The tenant's charge codes: any other code is INGEST_UNKNOWN_CHARGE_CODE. */
  charge_codes: readonly string[];
  /** The tenant's fuel rules by name, for FUEL_INDEX constants. */
  fuel_rules?: Readonly<Record<string, FuelRuleWire>>;
  /** Tariff ids a subject-to charge may be linked to (e.g. the tenant's local-charges tariff). */
  tariffs?: readonly string[];
}

export interface InterpretOptions {
  /** From authentication, never from the file (invariant 5). */
  tenantId: string;
  /** The import's as-of date (YYYY-MM-DD): rows that ended before it are reported, not imported. */
  asOf: string;
  catalog: Catalog;
  /** The snapshot version written on every tariff; default `m<mapping version>-<sha256 prefix>`. */
  version?: string;
  /** Data rows a reviewer excludes from this import ("don't import these rates", research XEN-UP): each is
   *  SKIPPED(excluded_by_reviewer), never read. */
  excludeRows?: readonly { sheet: string; row: number }[];
}

/** A cell as the interpreter reads it: shown text and type (a formula's cached result when allowed). */
export interface ReadCell {
  text: string;
  type: Exclude<CellType, "formula" | "merge">;
  ref: string;
}

export type CellRead = { ok: true; cell: ReadCell } | { ok: false; code: IssueCode; message: string; ref: string };

export class Ctx {
  readonly issues: Issue[] = [];
  private readonly reported = new Set<string>();
  private readonly accounted = new Map<string, Set<string>>();
  /** Sheets a declaration names, even where it covers only empty cells past the sheet's used area. */
  private readonly declared = new Set<string>();

  constructor(readonly grid: Grid, readonly mapping: MappingSpec, readonly options: InterpretOptions) {}

  add(code: IssueCode, message: string, cell?: string): void {
    this.issues.push(issue(code, message, cell));
  }

  /** Add an issue once per (code, cell) — a merged or shared cell is read many times. */
  addOnce(code: IssueCode, message: string, cell: string): void {
    const key = `${code}\u0000${cell}`;
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.add(code, message, cell);
  }

  sheet(name: string): GridSheet | undefined {
    return sheetByName(this.grid, name);
  }

  account(sheet: string, row: number, col: number): void {
    let set = this.accounted.get(sheet);
    if (!set) this.accounted.set(sheet, (set = new Set()));
    set.add(address(row, col));
  }

  /** Account a range, capped at the sheet's used area: cells past it are empty, so nothing is allocated for them. */
  accountRange(sheet: string, top: number, left: number, bottom: number, right: number): void {
    this.declared.add(sheet);
    const used = this.sheet(sheet);
    const [lastRow, lastCol] = [Math.min(bottom, used?.rowCount ?? 0), Math.min(right, used?.colCount ?? 0)];
    for (let r = top; r <= lastRow; r++) for (let c = left; c <= lastCol; c++) this.account(sheet, r, c);
  }

  /** Whether the interpreter read or a declaration covered any cell of this sheet. */
  touched(sheet: string): boolean {
    return this.declared.has(sheet) || (this.accounted.get(sheet)?.size ?? 0) > 0;
  }

  isAccounted(sheet: string, addr: string): boolean {
    return this.accounted.get(sheet)?.has(addr) ?? false;
  }

  /** The value showing at (row, col) under the formula policy; an empty cell reads as "". */
  read(sheet: GridSheet, row: number, col: number): CellRead {
    this.account(sheet.name, row, col);
    const c = valueCell(sheet, row, col);
    const ref = cellRef(sheet.name, c?.address ?? address(row, col));
    if (!c) return { ok: true, cell: { text: "", type: "string", ref } };
    if (c.type === "formula") {
      if (this.mapping.formulas === "block") {
        const message = `formula =${c.formula ?? ""} is never evaluated (the mapping may declare formulas: cached)`;
        this.addOnce("INGEST_FORMULA_CELL", message, ref);
        return { ok: false, code: "INGEST_FORMULA_CELL", message, ref };
      }
      this.addOnce("INGEST_FORMULA_CACHED", `the cached value '${c.text}' of formula =${c.formula ?? ""} was used`, ref);
      return { ok: true, cell: { text: c.text, type: c.resultType ?? "string", ref } };
    }
    return { ok: true, cell: { text: c.text, type: c.type === "merge" ? "string" : c.type, ref } };
  }

  /**
   * A constant's source cell, read, against the text a person confirmed it from (`confirmed_sources`, by the
   * cited address on its sheet): a cell that reads otherwise, or was never confirmed, blocks at its cell — once
   * per cell, however many constants cite it. `what` names the citing constant ("constant MYC").
   */
  confirmSource(addr: string, defaultSheet: string, cell: ReadCell, what: string): void {
    const key = addr.lastIndexOf("!") >= 0 ? addr : `${defaultSheet}!${addr}`;
    const text = normalizeSourceText(cell.text);
    const shown = text.length > MAX_SOURCE_TEXT ? `${text.slice(0, MAX_SOURCE_TEXT)}…` : text;
    const confirmed = Object.hasOwn(this.mapping.confirmed_sources, key) ? this.mapping.confirmed_sources[key] : undefined;
    if (!confirmed) {
      const entry = `confirmed_sources: { ${JSON.stringify(key)}: { text: ${JSON.stringify(shown)}, sha256: ${sourceTextHash(text)} } }`;
      this.addOnce("INGEST_CONSTANT_SOURCE_CHANGED", `${what}: ${key} has no confirmed text in the mapping — once a person has checked the cell, ${entry}`, cell.ref);
    } else if (confirmed.sha256 !== sourceTextHash(text)) {
      this.addOnce("INGEST_CONSTANT_SOURCE_CHANGED", `${what}: ${key} no longer reads as confirmed: '${confirmed.text}' → '${shown}'`, cell.ref);
    }
  }

  /** A mapping cell address ("B2" on `defaultSheet`, or "Sheet!B2"), read. */
  readAddress(addr: string, defaultSheet: string): CellRead {
    const bang = addr.lastIndexOf("!");
    const [sheetName, a] = bang >= 0 ? [addr.slice(0, bang), addr.slice(bang + 1)] : [defaultSheet, addr];
    const sheet = this.sheet(sheetName);
    const at = parseAddress(a);
    if (!sheet || !at) {
      const message = `the mapping names cell ${sheetName}!${a}, and the file has no sheet '${sheetName}'`;
      return { ok: false, code: "INGEST_MAPPING_MISMATCH", message, ref: cellRef(sheetName, a) };
    }
    return this.read(sheet, at.row, at.col);
  }

  /** Every non-empty cell in a sheet region (a range, or the whole sheet). */
  regionCells(sheet: GridSheet, range?: string): { row: number; col: number }[] {
    const r = range ? parseRange(range) : { top: 1, left: 1, bottom: sheet.rowCount, right: sheet.colCount };
    if (!r) return [];
    return [...sheet.cells.values()]
      .filter((c) => c.type !== "merge" && (c.text.trim() !== "" || c.type === "formula"))
      .filter((c) => c.row >= r.top && c.row <= r.bottom && c.col >= r.left && c.col <= r.right)
      .sort((a, b) => a.row - b.row || a.col - b.col)
      .map((c) => ({ row: c.row, col: c.col }));
  }
}

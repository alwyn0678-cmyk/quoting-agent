import type { Issue, IssueCode } from "./codes.js";
import type { MappingSpec } from "./mapping.js";
import type { PlaceContext } from "./parse/place.js";
import type { Grid } from "./read/grid.js";
import { applyConstants, buildTariffs, checkChargeCodes, checkDuplicates, resolveSubjectTo, type LineProvenance } from "./interpret/assemble.js";
import { Ctx, type InterpretOptions } from "./interpret/context.js";
import type { LineDraft, RowOutcome } from "./interpret/draft.js";
import { interpretLong } from "./interpret/long.js";
import { interpretMatrix } from "./interpret/matrix.js";
import { interpretRows } from "./interpret/rows.js";
import { accountSheets } from "./interpret/sheets.js";
import { buildFrame } from "./interpret/table.js";
import { buildZones } from "./interpret/zones.js";
import type { ImportTariff } from "./tariff.js";

/**
 * The interpreter (P2a design §4): grid + mapping + as-of → canonical tariffs, an outcome for every
 * source data row and every issue found. Deterministic and model-free: the mapping is the only thing
 * that gives a cell meaning. Every row ends MAPPED(n lines), SKIPPED(reason) or REJECTED(code, cell),
 * and the counts must add up (research D4); rows that ended before the as-of date are reported, not
 * imported (M19); every line carries its receipt; every tariff returned passes the strict loader. A row
 * read "until further notice" is imported open-ended (INGEST_UFN, blocking): its lines and its tariff carry
 * no end date until a reviewer's end date fills them at activation (the database's act).
 */

export type { InterpretOptions, Catalog } from "./interpret/context.js";
export type { RowOutcome } from "./interpret/draft.js";
export type { LineProvenance } from "./interpret/assemble.js";

export interface TableReconciliation {
  sheet: string;
  table: number;
  data_rows: number;
  mapped: number;
  skipped: number;
  rejected: number;
  lines: number;
  skipped_by_reason: Record<string, number>;
  rejected_by_code: Partial<Record<IssueCode, number>>;
  balanced: boolean;
}

/** The reconciliation as an import stores it (rate_imports.reconciliation, read by the dashboard). */
export interface ReconciliationRecord {
  tables: TableReconciliation[];
  totals: { mapped: number; skipped: number; rejected: number; lines: number };
}

export function reconciliationRecord(tables: readonly TableReconciliation[]): ReconciliationRecord {
  const sum = (k: "mapped" | "skipped" | "rejected" | "lines") => tables.reduce((n, t) => n + t[k], 0);
  return { tables: [...tables], totals: { mapped: sum("mapped"), skipped: sum("skipped"), rejected: sum("rejected"), lines: sum("lines") } };
}

export interface InterpretResult {
  /** Candidate tariffs; open-ended (no valid_to) only under INGEST_UFN. */
  tariffs: ImportTariff[];
  rows: RowOutcome[];
  issues: Issue[];
  lines: LineProvenance[];
  reconciliation: TableReconciliation[];
}

const placeKind = (mode: string): PlaceContext["kind"] => (mode === "AIR" ? "airport" : mode === "LTL" || mode === "FTL" ? "zone" : "port");

/** One table's row outcomes against its data rows and its lines (research D4). */
export function reconcileTable(sheet: string, table: number, dataRows: number, outcomes: readonly RowOutcome[], drafts: readonly LineDraft[]): TableReconciliation {
  const count = (s: RowOutcome["status"]) => outcomes.filter((o) => o.status === s).length;
  const tally = <K extends string>(keys: K[]) => keys.reduce<Record<string, number>>((acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }), {});
  const mappedLines = new Set(outcomes.flatMap((o) => (o.status === "MAPPED" ? o.lines : [])));
  const draftIds = new Set(drafts.map((d) => d.id));
  const [mapped, skipped, rejected] = [count("MAPPED"), count("SKIPPED"), count("REJECTED")];
  const sameLines = mappedLines.size === draftIds.size && [...draftIds].every((id) => mappedLines.has(id));
  return {
    sheet, table: table + 1, data_rows: dataRows, mapped, skipped, rejected, lines: draftIds.size,
    skipped_by_reason: tally(outcomes.flatMap((o) => (o.status === "SKIPPED" ? [o.reason] : []))),
    rejected_by_code: tally(outcomes.flatMap((o) => (o.status === "REJECTED" ? [o.code] : []))),
    balanced: mapped + skipped + rejected === dataRows && outcomes.length === dataRows && sameLines,
  };
}

export function interpret(grid: Grid, mapping: MappingSpec, options: InterpretOptions): InterpretResult {
  const ctx = new Ctx(grid, mapping, options);
  const zones = buildZones(ctx, mapping.zones);
  const drafts: LineDraft[] = [];
  const rows: RowOutcome[] = [];
  const reconciliation: TableReconciliation[] = [];

  mapping.tables.forEach((spec, i) => {
    const frame = buildFrame(ctx, i, spec);
    if ("missingSheet" in frame) {
      ctx.add(frame.missingSheet.code, frame.missingSheet.message, frame.missingSheet.ref);
      reconciliation.push(reconcileTable(spec.sheet, i, 0, [], []));
      return;
    }
    const places: PlaceContext = {
      kind: placeKind(frame.tariff.mode!), aliases: mapping.places.aliases, groups: mapping.places.groups, zones: zones.ids,
      ...(mapping.places.strip_markers ? { stripMarkers: mapping.places.strip_markers } : {}),
    };
    for (const src of frame.tariff.line?.sources ?? []) {
      const r = ctx.readAddress(src, frame.sheet.name);
      if (!r.ok) ctx.addOnce(r.code, r.message, r.ref);
      else if (r.cell.text.trim() === "") ctx.addOnce("INGEST_MAPPING_MISMATCH", "a line constant's source cell is empty", r.cell.ref);
      else ctx.confirmSource(src, frame.sheet.name, r.cell, `line constants of table ${i + 1}`);
    }
    const out = spec.layout === "matrix" ? interpretMatrix(ctx, frame, places) : spec.long ? interpretLong(ctx, frame, places) : interpretRows(ctx, frame, places);
    if (out.expired.length > 0) {
      const list = out.expired.slice(0, 20).map((e) => e.row).join(", ");
      ctx.add("INGEST_EXPIRED_ROWS", `${out.expired.length} row(s) of table ${i + 1} ended before ${options.asOf} and are not imported (rows ${list}${out.expired.length > 20 ? ", …" : ""})`, out.expired[0]!.ref);
    }
    drafts.push(...out.drafts);
    rows.push(...out.outcomes);
    reconciliation.push(reconcileTable(frame.sheet.name, i, frame.dataRows.length, out.outcomes, out.drafts));
  });

  const defaultSheet = mapping.tables[0]!.sheet;
  applyConstants(ctx, drafts, defaultSheet);
  resolveSubjectTo(ctx, defaultSheet);
  checkChargeCodes(ctx, drafts);
  checkDuplicates(ctx, drafts);
  for (const r of reconciliation) {
    if (!r.balanced) ctx.add("INGEST_ROW_RECONCILIATION", `table ${r.table} on '${r.sheet}': ${r.data_rows} data rows, ${r.mapped} mapped + ${r.skipped} skipped + ${r.rejected} rejected, ${r.lines} lines`);
  }
  accountSheets(ctx);
  const { tariffs, lines } = buildTariffs(ctx, drafts, zones);
  return { tariffs, rows, issues: ctx.issues, lines, reconciliation };
}

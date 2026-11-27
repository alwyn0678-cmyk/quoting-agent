import { statesAmount } from "../parse/number.js";
import { address, cellRef, parseRange } from "../read/grid.js";
import type { Ctx } from "./context.js";

/**
 * After the tables, zones and constants are read: everything else in the workbook is accounted for, or
 * reported (research M2, M3, M12, M13; XEN-UP "nothing is silently dismissed").
 *  - Note areas: a note no constant or link cites is ignored — INGEST_NOTE_WITH_AMOUNT when it states a
 *    price, else INGEST_NOTE_IGNORED (both need acknowledging).
 *  - Declared ignored tables (an add-on table, M20): INGEST_TABLE_IGNORED. Declared ignored cells
 *    (titles, legends) are silent unless they state an amount.
 *  - Sheets: a hidden sheet nobody maps is INGEST_HIDDEN_SHEET_IGNORED, even when declared ignored; a
 *    visible one with content and no mapping is INGEST_TABLE_IGNORED; a declared ignored visible sheet
 *    ("Read me") is silent. On a mapped sheet, content outside every mapped region is one
 *    INGEST_TABLE_IGNORED.
 */
export function accountSheets(ctx: Ctx): void {
  const m = ctx.mapping;
  for (const n of m.notes) {
    const sheet = ctx.sheet(n.sheet);
    if (!sheet) {
      ctx.add("INGEST_MAPPING_MISMATCH", `notes: the file has no sheet '${n.sheet}'`, cellRef(n.sheet, "A1"));
      continue;
    }
    for (const { row, col } of ctx.regionCells(sheet, n.range)) {
      if (ctx.isAccounted(sheet.name, address(row, col))) continue; // cited by a constant or a link
      const read = ctx.read(sheet, row, col);
      if (!read.ok) continue;
      const text = read.cell.text.trim().replace(/\s+/g, " ");
      if (statesAmount(text)) ctx.addOnce("INGEST_NOTE_WITH_AMOUNT", `note states an amount and nothing in the mapping uses it: '${text.slice(0, 120)}'`, read.cell.ref);
      else ctx.addOnce("INGEST_NOTE_IGNORED", `note is not used by the mapping: '${text.slice(0, 120)}'`, read.cell.ref);
    }
    const r = n.range ? parseRange(n.range) : { top: 1, left: 1, bottom: sheet.rowCount, right: sheet.colCount };
    if (r) ctx.accountRange(sheet.name, r.top, r.left, r.bottom, r.right);
  }
  for (const t of m.ignore_tables) {
    const r = parseRange(t.range)!;
    ctx.add("INGEST_TABLE_IGNORED", `table ${t.sheet}!${t.range} is not imported (${t.reason})`, cellRef(t.sheet, address(r.top, r.left)));
    ctx.accountRange(t.sheet, r.top, r.left, r.bottom, r.right);
  }
  for (const ic of m.ignore_cells) {
    const sheet = ctx.sheet(ic.sheet);
    const r = parseRange(ic.range)!;
    if (sheet) {
      for (const { row, col } of ctx.regionCells(sheet, ic.range)) {
        const c = sheet.cells.get(address(row, col))!;
        if (statesAmount(c.text)) ctx.addOnce("INGEST_NOTE_WITH_AMOUNT", `ignored cell (${ic.reason}) states an amount: '${c.text.trim().slice(0, 120)}'`, cellRef(sheet.name, c.address));
      }
    }
    ctx.accountRange(ic.sheet, r.top, r.left, r.bottom, r.right);
  }
  const ignoredSheets = new Map(m.ignore_sheets.map((s) => [s.sheet, s.reason]));
  for (const sheet of ctx.grid.sheets) {
    const content = ctx.regionCells(sheet);
    const reason = ignoredSheets.get(sheet.name);
    if (reason !== undefined || !ctx.touched(sheet.name)) {
      if (content.length === 0) continue;
      if (sheet.hidden) ctx.add("INGEST_HIDDEN_SHEET_IGNORED", `hidden sheet '${sheet.name}' is not imported${reason ? ` (${reason})` : ""}`, cellRef(sheet.name, "A1"));
      else if (reason === undefined) ctx.add("INGEST_TABLE_IGNORED", `sheet '${sheet.name}' has content and no mapping`, cellRef(sheet.name, address(content[0]!.row, content[0]!.col)));
      continue;
    }
    const loose = content.filter(({ row, col }) => !ctx.isAccounted(sheet.name, address(row, col)));
    if (loose.length > 0) {
      ctx.add("INGEST_TABLE_IGNORED", `${loose.length} cell(s) on sheet '${sheet.name}' are outside every mapped table, note and ignored range`, cellRef(sheet.name, address(loose[0]!.row, loose[0]!.col)));
    }
  }
}

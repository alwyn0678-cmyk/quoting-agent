import { interpret, type InterpretOptions, type InterpretResult } from "../interpret.js";
import { parseMappingYaml } from "../mapping.js";
import { readRateFile } from "../read/index.js";
import { xlsxBytes, type SheetSpec } from "./workbook.js";

/** Test support: an in-memory workbook through the reader, a YAML mapping and the interpreter. */
export async function importSheets(
  sheets: readonly SheetSpec[],
  mappingYaml: string,
  options: Partial<InterpretOptions> & { fileName?: string } = {},
): Promise<InterpretResult> {
  const read = await readRateFile({ name: options.fileName ?? "sheet.xlsx", bytes: await xlsxBytes(sheets) });
  if (!read.ok) throw new Error(read.issues.map((i) => `${i.code}: ${i.message}`).join("; "));
  const m = parseMappingYaml(mappingYaml);
  if (!m.ok) throw new Error(m.issues.map((i) => i.message).join("; "));
  return interpret(read.grid, m.mapping, {
    tenantId: options.tenantId ?? "elbkai",
    asOf: options.asOf ?? "2026-11-27",
    catalog: options.catalog ?? { charge_codes: [] },
    ...(options.version ? { version: options.version } : {}),
    ...(options.reviewerValidTo ? { reviewerValidTo: options.reviewerValidTo } : {}),
  });
}

/** Issue codes with their cells, sorted — the shape golden tests assert. */
export const codesOf = (r: InterpretResult): string[] => r.issues.map((i) => `${i.code}${i.cell ? ` @${i.cell}` : ""}`).sort();

import { ok, unparseable, type Parsed } from "./result.js";

/** Several values in one cell (research M10): "LHR/LGW" → one line per value; at most 10. */
export function splitCell(text: string, separator: string): Parsed<string[]> {
  const parts = text.split(separator).map((p) => p.trim());
  if (parts.some((p) => p === "")) return unparseable(`'${text.trim()}' has an empty part between '${separator}'`);
  if (new Set(parts).size !== parts.length) return unparseable(`'${text.trim()}' repeats a value`);
  if (parts.length > 10) return unparseable(`'${text.trim()}' has more than 10 values`);
  return ok(parts);
}

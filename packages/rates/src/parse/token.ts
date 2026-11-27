import { norm } from "./result.js";

/**
 * Value states (research D3, M6, M7). Every mapped amount cell is one of:
 *   NUMBER       an amount to parse;
 *   INCLUDED     no charge line — the code is recorded as included on the line's freight;
 *   NOT_OFFERED  no line (blank, "n/a");
 *   ON_REQUEST   no line ("auf Anfrage", "sob consulta");
 *   SUBJECT_TO   blocks activation until a person links it or marks it not charged ("at cost").
 * Tokens are the mapping's, compared trimmed and case-insensitively. A blank cell is NOT_OFFERED — no
 * source defines blank (research O1) — unless the column declares `blank: zero`, which wins over a token.
 */

export type ValueState = "NUMBER" | "INCLUDED" | "NOT_OFFERED" | "ON_REQUEST" | "SUBJECT_TO";
export type TokenState = Exclude<ValueState, "NUMBER">;

export function valueState(text: string, tokens: Readonly<Record<string, TokenState>>, blank: "not_offered" | "zero"):
  { state: "NUMBER"; text: string } | { state: TokenState } {
  const key = norm(text);
  if (key === "" && blank === "zero") return { state: "NUMBER", text: "0" };
  const token = Object.entries(tokens).find(([k]) => norm(k) === key);
  if (token) return { state: token[1] };
  if (key === "") return { state: "NOT_OFFERED" };
  return { state: "NUMBER", text: text.trim() };
}

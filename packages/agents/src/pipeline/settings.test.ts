import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CURRENCIES } from "../../../core/src/money/money.js";
import { LANGUAGES } from "../../../core/src/draft/phrasebook.js";

const MIGRATION = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../../supabase/migrations/0040_company_settings_roles.sql"), "utf8");

/** A `c_<name> constant text[] := array[…]` list of company_settings_problems. */
function sqlList(name: string): string[] {
  const m = MIGRATION.match(new RegExp(`c_${name}\\s+constant text\\[\\] := array\\[([^\\]]*)\\]`));
  if (!m) throw new Error(`c_${name} not found in 0040`);
  return [...m[1]!.matchAll(/'([^']*)'/g)].map((x) => x[1]!);
}

describe("P3a-1 — the database's settings check knows exactly core's currencies and languages (ASSUMPTIONS P7)", () => {
  it("quote_currency: the SQL list is core's CURRENCIES", () => {
    expect(sqlList("currencies").sort()).toEqual(Object.keys(CURRENCIES).sort());
  });
  it("reply_languages: the SQL list and the column default are core's LANGUAGES, English first", () => {
    expect(sqlList("languages")).toEqual([...LANGUAGES]);
    const def = MIGRATION.match(/reply_languages\s+text\[\] not null default array\[([^\]]*)\]/);
    expect([...def![1]!.matchAll(/'([^']*)'/g)].map((x) => x[1])).toEqual([...LANGUAGES]);
    expect(LANGUAGES[0]).toBe("en");
  });
});

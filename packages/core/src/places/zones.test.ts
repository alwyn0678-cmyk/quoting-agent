import { describe, it, expect } from "vitest";
import { lookupZone, loadZoneTables, type ZoneTableWire } from "./zones.js";
import type { DoorEnd } from "./postcodes.js";

/**
 * Postcode zones (P1b road R2, design §2). W15's table is DHL-BE's DE Maut zones: Zone 2 is the verified
 * prefix list of research R14; Zone 4 holds "01" (W15) — its other prefixes were not read, so they are
 * left out here.
 */
const DE_MAUT: ZoneTableWire = [
  { id: "MAUT-2", country: "DE", prefix_len: 2, prefixes: ["34", "60", "61", "63", "64", "97"], ranges: [{ from: "26", to: "31" }, { from: "36", to: "38" }, { from: "66", to: "69" }, { from: "74", to: "77" }] },
  { id: "MAUT-4", country: "DE", prefix_len: 2, prefixes: ["01"] },
];
const tables = (w: Record<string, ZoneTableWire>) => {
  const r = loadZoneTables(w);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.tables;
};
const errors = (w: Record<string, ZoneTableWire>) => {
  const r = loadZoneTables(w);
  return r.ok ? [] : r.errors;
};
const de = (postcode: string): DoorEnd => ({ country: "DE", postcode });

describe("W15 — a postcode matches its zone by its first prefix_len characters", () => {
  const maut = tables({ "DE-MAUT": DE_MAUT }).get("DE-MAUT")!;
  it("DE 60311 → prefix '60' → Zone 2", () => {
    expect(lookupZone(maut, de("60311"))).toMatchObject({ kind: "zone", zone: { id: "MAUT-2" } });
  });
  it("DE 01067 → prefix '01' → Zone 4: the postcode stays a string, so the leading zero is kept", () => {
    expect(lookupZone(maut, de("01067"))).toMatchObject({ kind: "zone", zone: { id: "MAUT-4" } });
    expect(lookupZone(maut, de("10670"))).toMatchObject({ kind: "none" });
  });
  it("ranges are inclusive at both ends ('26'–'31'); a prefix outside every zone has none", () => {
    for (const pc of ["26000", "29999", "31999", "34117", "97070"]) expect(lookupZone(maut, de(pc))).toMatchObject({ kind: "zone", zone: { id: "MAUT-2" } });
    for (const pc of ["25999", "32000", "35000", "65000"]) expect(lookupZone(maut, de(pc)).kind).toBe("none");
  });
  it("no zone → out_of_scope_lane with a detail that names the end ('no zone for DE 99999')", () => {
    expect(lookupZone(maut, de("99999"))).toEqual({ kind: "none", reason: "out_of_scope_lane", detail: "no zone for DE 99999" });
  });
  it("a zone matches its own country only", () => {
    expect(lookupZone(maut, { country: "NL", postcode: "6031AB" }).kind).toBe("none");
  });
});

describe("zone keys and prefix lengths", () => {
  it("NL letters count as characters; PL matches without its hyphen ('00-001' → key '00001')", () => {
    const t = tables({
      Z: [
        { id: "NL-RTM", country: "NL", prefix_len: 6, ranges: [{ from: "3011AA", to: "3011ZZ" }] },
        { id: "NL-59", country: "NL", prefix_len: 2, prefixes: ["59"] },
        { id: "PL-WAW", country: "PL", prefix_len: 3, ranges: [{ from: "000", to: "049" }] },
      ],
    }).get("Z")!;
    expect(lookupZone(t, { country: "NL", postcode: "3011AB" })).toMatchObject({ zone: { id: "NL-RTM" } });
    expect(lookupZone(t, { country: "NL", postcode: "3011" }).kind).toBe("none"); // four digits only: shorter than prefix_len
    expect(lookupZone(t, { country: "NL", postcode: "5928" })).toMatchObject({ zone: { id: "NL-59" } });
    expect(lookupZone(t, { country: "PL", postcode: "00-001" })).toMatchObject({ zone: { id: "PL-WAW" } });
    expect(lookupZone(t, { country: "PL", postcode: "05-500" }).kind).toBe("none");
  });
});

describe("zone tables load fail-closed: every error named", () => {
  it("one postcode in two zones of the same table → load error (same length, range, and different lengths)", () => {
    expect(errors({ T: [...DE_MAUT, { id: "X", country: "DE", prefix_len: 2, ranges: [{ from: "59", to: "60" }] }] }).join()).toMatch(/zones 'MAUT-2' and 'X' overlap/);
    expect(errors({ T: [...DE_MAUT, { id: "X", country: "DE", prefix_len: 3, prefixes: ["603"] }] }).join()).toMatch(/zones 'MAUT-2' and 'X' overlap/);
    expect(errors({ T: [...DE_MAUT, { id: "X", country: "DE", prefix_len: 1, prefixes: ["0"] }] }).join()).toMatch(/zones 'MAUT-4' and 'X' overlap/);
  });
  it("the same prefixes in another country or in another table do not overlap", () => {
    expect(errors({ T: [...DE_MAUT, { id: "NL-60", country: "NL", prefix_len: 2, prefixes: ["60"] }] })).toEqual([]);
    expect(errors({ A: DE_MAUT, B: [{ id: "DE-ALL", country: "DE", prefix_len: 1, ranges: [{ from: "0", to: "9" }] }] })).toEqual([]);
  });
  it("rejects bad zones: unknown country, wrong lengths, from > to, empty, prefix longer than the country's postcodes, duplicate ids", () => {
    const one = (z: Partial<ZoneTableWire[number]>) => errors({ T: [{ id: "Z", country: "DE", prefix_len: 2, prefixes: ["60"], ...z }] }).join();
    expect(one({ country: "CH" })).toMatch(/'CH' is not a road country/);
    expect(one({ prefixes: ["600"] })).toMatch(/length/);
    expect(one({ prefixes: undefined, ranges: [{ from: "61", to: "6" }] })).toMatch(/length/);
    expect(one({ prefixes: undefined, ranges: [{ from: "61", to: "60" }] })).toMatch(/start '61' is after its end '60'/);
    expect(one({ prefixes: [] })).toMatch(/no prefixes or ranges/);
    expect(one({ prefix_len: 6, prefixes: ["603110"] })).toMatch(/longer than a DE postcode/);
    expect(one({ prefixes: ["6a"] })).toMatch(/invalid|A-Z0-9/);
    expect(errors({ A: [{ id: "Z", country: "DE", prefix_len: 2, prefixes: ["60"] }], B: [{ id: "Z", country: "DE", prefix_len: 2, prefixes: ["61"] }] }).join()).toMatch(/duplicate zone id 'Z'/);
  });
});

describe("zone tables are bounded and load fast (review A M3)", () => {
  const code = (n: number, len = 5) => String(n).padStart(len, "0");
  /** `tables` tables of `zones` zones, each with `entries` distinct single 5-digit prefixes. */
  const grid = (tables: number, zones: number, entries: number): Record<string, ZoneTableWire> => {
    let n = 0;
    return Object.fromEntries(Array.from({ length: tables }, (_, t) => [`T${t}`, Array.from({ length: zones }, (_, z) => ({
      id: `T${t}-Z${z}`, country: "DE", prefix_len: 5, prefixes: Array.from({ length: entries }, () => code(n++)),
    }))]));
  };
  it("caps: 50 tables per tariff, 2,000 entries per zone, 20,000 entries per tariff", () => {
    expect(errors(grid(51, 1, 1))).toEqual(["zone_tables: at most 50 zone tables (has 51)"]);
    const big = [{ id: "Z", country: "DE", prefix_len: 5, prefixes: Array.from({ length: 1500 }, (_, i) => code(i)), ranges: Array.from({ length: 501 }, (_, i) => ({ from: code(50000 + i), to: code(50000 + i) })) }];
    expect(errors({ T: big }).join()).toMatch(/zone 'Z' has 2001 prefixes and ranges \(at most 2000\)/);
    expect(errors(grid(11, 2, 1000)).join()).toMatch(/22000 zone entries \(at most 20000\)/);
  });
  it("the schema maxima (50 tables, a 2,000-entry zone, 20,000 entries in all) load in under 500 ms", () => {
    const w = grid(50, 20, 18); // 18,000 entries …
    w["T0"]!.push({ id: "BIG", country: "AT", prefix_len: 4, prefixes: Array.from({ length: 2000 }, (_, i) => code(i, 4)) }); // … + 2,000
    const t0 = performance.now();
    const r = loadZoneTables(w);
    expect(r.ok).toBe(true);
    expect(performance.now() - t0).toBeLessThan(500);
  });
  it("an input far over the caps (one table of 200 zones × 400 entries) is refused, also in under 500 ms", () => {
    const t0 = performance.now();
    expect(loadZoneTables(grid(1, 200, 400)).ok).toBe(false);
    expect(performance.now() - t0).toBeLessThan(500);
  });
  it("the sweep finds overlaps across prefix lengths and ranges, and only real ones", () => {
    const one = (zones: ZoneTableWire) => errors({ T: zones }).join();
    expect(one([{ id: "a", country: "DE", prefix_len: 1, prefixes: ["6"] }, { id: "b", country: "DE", prefix_len: 2, prefixes: ["60"] }])).toMatch(/zones 'a' and 'b' overlap/);
    expect(one([{ id: "a", country: "DE", prefix_len: 2, ranges: [{ from: "26", to: "31" }] }, { id: "b", country: "DE", prefix_len: 1, prefixes: ["3"] }])).toMatch(/zones 'a' and 'b' overlap/);
    expect(one([{ id: "a", country: "NL", prefix_len: 4, prefixes: ["3011"] }, { id: "b", country: "NL", prefix_len: 6, prefixes: ["3011AB"] }])).toMatch(/zones 'a' and 'b' overlap/);
    expect(one([{ id: "a", country: "DE", prefix_len: 2, ranges: [{ from: "26", to: "29" }] }, { id: "b", country: "DE", prefix_len: 1, prefixes: ["3"] }])).toBe("");
    expect(one([{ id: "a", country: "DE", prefix_len: 1, prefixes: ["1"] }, { id: "b", country: "AT", prefix_len: 1, prefixes: ["1"] }])).toBe("");
    // a zone overlapping itself is harmless; a third zone inside a wide one is found though a same-zone entry sits between
    expect(one([{ id: "a", country: "DE", prefix_len: 2, ranges: [{ from: "10", to: "50" }, { from: "20", to: "21" }] }, { id: "b", country: "DE", prefix_len: 2, prefixes: ["45"] }])).toMatch(/zones 'a' and 'b' overlap/);
    expect(one([{ id: "a", country: "DE", prefix_len: 2, ranges: [{ from: "10", to: "50" }, { from: "20", to: "21" }] }])).toBe("");
  });
});

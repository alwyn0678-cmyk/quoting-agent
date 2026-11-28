import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadTariff, TariffModeSchema, type TariffWire, type RateLineWire, type ChargeWire } from "./model.js";
import { matchOffers, type MatchQuery } from "./matcher.js";

const charge = (over: Partial<ChargeWire> = {}): ChargeWire => ({
  id: "OF", code: "OF", description: "Ocean freight", category: "FREIGHT", basis: "PER_CONTAINER",
  rate: "1000", currency: "USD", ...over,
});
const line = (over: Partial<RateLineWire> = {}): RateLineWire => ({
  id: "L1", offer_id: "O1", mode: "FCL", carrier: "Northwind Lines",
  origin: { unlocode: "CNSHA" }, destination: { unlocode: "NLRTM" }, equipment: "45G1",
  priority: 0, price_kind: "BUY", charges: [charge()], source_ref: "sheet!R1", ...over,
});
const tariff = (lines: RateLineWire[], over: Partial<TariffWire> = {}): TariffWire => ({
  id: "T1", tenant_id: "linkport", version: "2026-10-v1", source: { kind: "mock-world", ref: "t1.json" },
  valid_from: "2026-10-01", valid_to: "2026-12-31", port_groups: { CN_MAIN: ["CNSHA", "CNNGB"] }, lines, ...over,
});
const q = (over: Partial<MatchQuery> = {}): MatchQuery => ({
  mode: "FCL", origin: "CNSHA", destination: "NLRTM", equipment: ["45G1"], as_of: "2026-10-21", pricing_date: "2026-10-21", ...over,
});
const ok = (w: TariffWire) => {
  const r = loadTariff(w);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.tariff;
};

describe("tariff validation — fail closed with named errors", () => {
  it("accepts a valid tariff and computes a stable content hash", () => {
    const a = ok(tariff([line()]));
    const b = ok(tariff([line()]));
    expect(a.content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.content_hash).toBe(b.content_hash);
    expect(ok(tariff([line({ priority: 1 })])).content_hash).not.toBe(a.content_hash);
  });
  it("the hash ignores line order (canonical)", () => {
    const l2 = line({ id: "L2", equipment: "22G1" });
    expect(ok(tariff([line(), l2])).content_hash).toBe(ok(tariff([l2, line()])).content_hash);
  });
  const errs = (w: TariffWire) => {
    const r = loadTariff(w);
    return r.ok ? [] : r.errors;
  };
  it("rejects duplicate line ids and duplicate charge ids within a line", () => {
    expect(errs(tariff([line(), line()])).join()).toMatch(/duplicate rate line id 'L1'/);
    expect(errs(tariff([line({ charges: [charge(), charge()] })])).join()).toMatch(/duplicate charge id 'OF'/);
  });
  it("rejects PCT_OF cycles, dangling references and cross-currency bases", () => {
    const cyc = [charge({ id: "A", basis: "PCT_OF", rate: "0.1", percent_of: ["B"] }), charge({ id: "B", basis: "PCT_OF", rate: "0.1", percent_of: ["A"] })];
    expect(errs(tariff([line({ charges: cyc })])).join()).toMatch(/cycle/);
    expect(errs(tariff([line({ charges: [charge({ id: "P", basis: "PCT_OF", rate: "0.1", percent_of: ["X"] })] })])).join()).toMatch(/unknown charge 'X'/);
    const cross = [charge(), charge({ id: "P", basis: "PCT_OF", rate: "0.1", percent_of: ["OF"], currency: "EUR" })];
    expect(errs(tariff([line({ charges: cross })])).join()).toMatch(/same currency/);
    const dup = [charge(), charge({ id: "P", basis: "PCT_OF", rate: "0.1", percent_of: ["OF", "OF"] })];
    expect(errs(tariff([line({ charges: dup })])).join()).toMatch(/duplicate percent_of/); // pricing review #5
  });
  it("rejects clamps that the currency cannot represent, and min > max", () => {
    expect(errs(tariff([line({ charges: [charge({ min: "10.005" })] })])).join()).toMatch(/precision/);
    expect(errs(tariff([line({ charges: [charge({ min: "50", max: "10" })] })])).join()).toMatch(/min > max/);
  });
  it("enforces mode/basis/equipment consistency", () => {
    expect(errs(tariff([line({ equipment: undefined })])).join()).toMatch(/FCL line .* equipment/);
    expect(errs(tariff([line({ mode: "LCL", charges: [charge({ basis: "PER_CONTAINER" })] , equipment: undefined })])).join()).toMatch(/PER_CONTAINER .* not valid for LCL/);
  });
  it("one price_kind per offer", () => {
    expect(errs(tariff([line(), line({ id: "L2", equipment: "22G1", price_kind: "SELL" })])).join()).toMatch(/offer 'O1' mixes BUY and SELL/);
  });
  it("rejects validity windows that end before they start", () => {
    expect(errs(tariff([line()], { valid_from: "2026-12-31", valid_to: "2026-01-01" })).join()).toMatch(/valid_from after valid_to/);
  });
});

describe("matching — specificity partial order, priority, validity, mixed equipment", () => {
  it("an exact port pair dominates a group or country match", () => {
    const t = ok(tariff([
      line({ id: "exact" }),
      line({ id: "group", origin: { group: "CN_MAIN" } }),
      line({ id: "country", origin: { country: "CN" } }),
    ]));
    const r = matchOffers([t], q());
    expect(r.kind).toBe("matched");
    if (r.kind !== "matched") return;
    expect(r.offers).toHaveLength(1);
    expect(r.offers[0]!.lines.map((l) => l.line.id)).toEqual(["exact"]);
  });
  it("incomparable matches (exact origin vs exact destination) tie → priority decides, else ambiguous", () => {
    const a = line({ id: "A", destination: { country: "NL" } });
    const b = line({ id: "B", origin: { country: "CN" } });
    expect(matchOffers([ok(tariff([a, b]))], q()).kind).toBe("ambiguous");
    const r = matchOffers([ok(tariff([a, { ...b, priority: 5 }]))], q());
    expect(r.kind === "matched" && r.offers[0]!.lines[0]!.line.id).toBe("B");
  });
  it("different carriers are different offers (options), not ambiguity", () => {
    const r = matchOffers([ok(tariff([line(), line({ id: "L2", carrier: "Aurora Shipping", offer_id: "O9" })]))], q());
    expect(r.kind === "matched" && r.offers.length).toBe(2);
  });
  it("mixed equipment composes one offer only when every type resolves within the same offer", () => {
    const t = ok(tariff([line(), line({ id: "L20", equipment: "22G1" }), line({ id: "X40", offer_id: "O2", carrier: "Aurora Shipping" })]));
    const r = matchOffers([t], q({ equipment: ["22G1", "45G1"] }));
    expect(r.kind).toBe("matched");
    if (r.kind !== "matched") return;
    expect(r.offers).toHaveLength(1); // Aurora lacks 22G1 → excluded, recorded
    expect(r.offers[0]!.lines.map((l) => l.equipment).sort()).toEqual(["22G1", "45G1"]);
    expect(r.trace.excluded).toContainEqual({ key: "T1/Aurora Shipping/O2", reason: "incomplete_equipment" });
  });
  it("validity is checked on the pricing date alone (inclusive ends; H4): a line that starts after the as-of still matches", () => {
    const t = ok(tariff([line({ valid_from: "2026-11-01", valid_to: "2026-11-15" })]));
    expect(matchOffers([t], q({ pricing_date: "2026-11-01" })).kind).toBe("matched");
    expect(matchOffers([t], q({ pricing_date: "2026-11-15" })).kind).toBe("matched");
    const late = matchOffers([t], q({ pricing_date: "2026-11-16" }));
    expect(late.kind === "none" && late.reason).toBe("rate_expired");
    const early = matchOffers([t], q({ pricing_date: "2026-10-31" }));
    expect(early.kind === "none" && early.reason).toBe("rate_not_yet_valid");
  });
  it("no lane at all → out_of_scope_lane; lane but no line for the requested equipment → out_of_scope_container", () => {
    const t = ok(tariff([line()]));
    const r1 = matchOffers([t], q({ destination: "USNYC" }));
    expect(r1.kind === "none" && r1.reason).toBe("out_of_scope_lane");
    const r2 = matchOffers([t], q({ equipment: ["22G1"] }));
    expect(r2.kind === "none" && r2.reason).toBe("out_of_scope_container");
  });
  it("mixed equipment where one type's only rate has expired → rate_expired (not 'container')", () => {
    const t = ok(tariff([line(), line({ id: "L20", equipment: "22G1", valid_to: "2026-10-15" })]));
    const r = matchOffers([t], q({ equipment: ["22G1", "45G1"] }));
    expect(r.kind === "none" && r.reason).toBe("rate_expired");
  });
  it("LCL lines match without equipment", () => {
    const lcl = line({ id: "LCL1", mode: "LCL", equipment: undefined, charges: [charge({ basis: "PER_WM", rate: "85" })] });
    const r = matchOffers([ok(tariff([lcl]))], q({ mode: "LCL", equipment: [] }));
    expect(r.kind === "matched" && r.offers[0]!.lines[0]!.line.id).toBe("LCL1");
  });
});

describe("tariff validation — scope rules the engine relies on", () => {
  const errs = (w: TariffWire) => {
    const r = loadTariff(w);
    return r.ok ? [] : r.errors;
  };
  it("PCT_OF may not reference a shipment-level charge (it would double count per equipment line)", () => {
    const l = line({ charges: [charge(), charge({ id: "DOC", basis: "PER_BL", category: "DOCUMENT" }), charge({ id: "P", basis: "PCT_OF", rate: "0.1", percent_of: ["DOC"] })] });
    expect(errs(tariff([l])).join()).toMatch(/shipment-level/);
  });
  it("line validity must sit inside the tariff's validity", () => {
    expect(errs(tariff([line({ valid_to: "2027-01-31" })])).join()).toMatch(/outside the tariff/);
  });
});

describe("Codex review (core 1–4) — tariff/snapshot hardening", () => {
  it("#3 identifiers are unique across the whole snapshot (tariff ids, rate-line ids)", async () => {
    const { loadSnapshot } = await import("./model.js");
    const a = tariff([line()]);
    expect(loadSnapshot([a, { ...a }]).ok).toBe(false);
    expect(loadSnapshot([a, tariff([line()], { id: "T2" })]).ok).toBe(false); // line L1 twice
    expect(loadSnapshot([a, tariff([line({ id: "L9" })], { id: "T2" })]).ok).toBe(true);
  });
  it("#5 the content hash is canonical over charge order, group member order and decimal spelling", () => {
    const two = [charge(), charge({ id: "DOC", code: "DOC", basis: "PER_BL", category: "DOCUMENT", rate: "50" })];
    const h1 = ok(tariff([line({ charges: two })])).content_hash;
    expect(ok(tariff([line({ charges: [...two].reverse() })])).content_hash).toBe(h1);
    expect(ok(tariff([line({ charges: [charge({ rate: "1000.00" }), two[1]!] })])).content_hash).toBe(h1);
    expect(ok(tariff([line()], { port_groups: { CN_MAIN: ["CNNGB", "CNSHA"] } })).content_hash).toBe(ok(tariff([line()])).content_hash);
  });
  it("#6 bounded decimal strings (≤ 16 chars) and ≤ 20 carriers per snapshot", async () => {
    const { loadSnapshot } = await import("./model.js");
    const r = loadTariff(tariff([line({ charges: [charge({ rate: "999999999999.99999999" })] })]));
    expect(r.ok).toBe(false);
    const many = Array.from({ length: 21 }, (_, i) => line({ id: `L${i}`, carrier: `Carrier ${i}`, offer_id: `O${i}` }));
    expect(loadSnapshot([tariff(many)]).ok).toBe(false);
  });
  it("#8 tariff dates must be real calendar dates", () => {
    expect(loadTariff(tariff([line()], { valid_to: "2026-02-31" })).ok).toBe(false);
  });
  it("#9 the trace records dominated and lower-priority lines", () => {
    const t = ok(tariff([line({ id: "exact" }), line({ id: "country", origin: { country: "CN" } }), line({ id: "low", origin: { country: "CN" }, destination: { country: "NL" }, priority: -1 })]));
    const r = matchOffers([t], q());
    expect(r.trace.excluded).toContainEqual({ key: "country", reason: "dominated" });
  });
});

describe("P1a close-out A7 — equipment codes are own keys of the ISO table", () => {
  it.each(["toString", "__proto__", "constructor"])("equipment '%s' (an Object.prototype key) is a load error", (equipment) => {
    const r = loadTariff(tariff([line({ equipment })]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toMatch(/needs a valid ISO 6346 equipment code/);
  });
});

describe("review R1 — port groups are own properties only (prototype-safe)", () => {
  it.each(["toString", "constructor", "__proto__", "hasOwnProperty"])("a line naming undefined group '%s' is a load error, not a crash later", (g) => {
    const r = loadTariff(tariff([line({ origin: { group: g } })], { port_groups: {} }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toContain(`unknown port group '${g}'`);
  });
});

describe("canonical hash — pinned for existing FCL/LCL tariffs (P1b air T3 must not move them)", () => {
  it("the FCL and LCL test tariffs hash exactly as before the AIR fields existed", () => {
    expect(ok(tariff([line()])).content_hash).toBe("b039b642466bbc04237ddd4865eead84215fb1cd995f13f2b060ea728eeee4fc");
    const lcl = line({ id: "LCL1", mode: "LCL", equipment: undefined, charges: [charge({ basis: "PER_WM", rate: "85", min: "85" })] });
    expect(ok(tariff([lcl])).content_hash).toBe("fbfe9bafb8ad5edb6e4e6479fa103b4f58177ee42a95a74f3ac87246c1f20091");
  });
});

describe("AIR tariffs (P1b air T3) — airport ends, volume divisor, weight breaks, per-kg bases", () => {
  // W12 tariff (research, INVENTED rates): M 75.00 · N 4.80 · Q45 3.90 · Q100 3.20 · Q300 2.95 · Q500 2.70 · Q1000 2.50.
  const W12_BREAKS = [
    { min_kg: "45", rate: "3.90" }, { min_kg: "100", rate: "3.20" }, { min_kg: "300", rate: "2.95" },
    { min_kg: "500", rate: "2.70" }, { min_kg: "1000", rate: "2.50" },
  ];
  const freight = (over: Partial<ChargeWire> = {}): ChargeWire => charge({
    id: "AF", code: "AF", description: "Air freight", basis: "PER_KG_CHARGEABLE", currency: "EUR", rate: "4.80", min: "75.00", breaks: W12_BREAKS, ...over,
  });
  const perKg = (id: string, rate: string, over: Partial<ChargeWire> = {}): ChargeWire =>
    charge({ id, code: id, description: id, category: "SURCHARGE", basis: "PER_KG_CHARGEABLE", currency: "EUR", rate, ...over });
  const airLine = (over: Partial<RateLineWire> = {}): RateLineWire => line({
    id: "A1", mode: "AIR", carrier: "Linkair", origin: { iata: "AMS" }, destination: { iata: "JFK" }, equipment: undefined,
    charges: [
      freight(), perKg("MYC", "1.10"), perKg("SCC", "0.15"),
      perKg("SCR", "0.06", { category: "LOCAL", basis: "PER_KG_GROSS", min: "25.00" }),
      perKg("THC", "0.12", { category: "LOCAL", min: "30.00" }),
      charge({ id: "AWC", code: "AWC", description: "AWB fee", category: "DOCUMENT", basis: "PER_SHIPMENT", rate: "35.00", currency: "EUR" }),
    ],
    ...over,
  });
  const errs = (w: TariffWire) => {
    const r = loadTariff(w);
    return r.ok ? "" : r.errors.join("\n");
  };
  const withFreight = (over: Partial<ChargeWire>) => tariff([airLine({ charges: [freight(over)] })]);

  it("a valid AIR line loads: exact breaks (N = the charge's rate, M = its min), divisor 6000 and the higher-break rule by default", () => {
    const l = ok(tariff([airLine()])).lines[0]!;
    expect(l.mode).toBe("AIR");
    expect(l.origin).toEqual({ iata: "AMS" });
    expect(l.volume_divisor?.toString()).toBe("6000");
    expect(l.higher_break_rule).toBe(true);
    const af = l.charges.find((c) => c.id === "AF")!;
    expect(af.rate.toString()).toBe("4.8");
    expect(af.min?.minor).toBe(7500n);
    expect(af.breaks.map((b) => [b.min_kg.toString(), b.rate.toString()])).toEqual([["45", "3.9"], ["100", "3.2"], ["300", "2.95"], ["500", "2.7"], ["1000", "2.5"]]);
    expect(l.charges.find((c) => c.id === "SCR")!.breaks).toEqual([]);
    const custom = ok(tariff([airLine({ volume_divisor: "5000", higher_break_rule: false })])).lines[0]!;
    expect([custom.volume_divisor?.toString(), custom.higher_break_rule]).toEqual(["5000", false]);
  });
  it("sea lines carry no air fields", () => {
    const l = ok(tariff([line()])).lines[0]!;
    expect([l.volume_divisor, l.higher_break_rule, l.charges[0]!.breaks]).toEqual([null, null, []]);
  });
  it("break minimums must be > 0 and strictly increasing", () => {
    expect(errs(withFreight({ breaks: [{ min_kg: "0", rate: "3.90" }] }))).toMatch(/charge 'AF': break minimum must be > 0/);
    expect(errs(withFreight({ breaks: [{ min_kg: "45", rate: "3.90" }, { min_kg: "45", rate: "3.20" }] }))).toMatch(/break minimums must be strictly increasing/);
    expect(errs(withFreight({ breaks: [{ min_kg: "100", rate: "3.20" }, { min_kg: "45", rate: "3.10" }] }))).toMatch(/break minimums must be strictly increasing/);
  });
  it("rates must not increase from N through the breaks (equal rates are allowed)", () => {
    expect(errs(withFreight({ breaks: [{ min_kg: "45", rate: "4.90" }] }))).toMatch(/break rates are not monotonic/);
    expect(errs(withFreight({ breaks: [{ min_kg: "45", rate: "3.90" }, { min_kg: "100", rate: "3.95" }] }))).toMatch(/break rates are not monotonic/);
    expect(errs(withFreight({ breaks: [{ min_kg: "45", rate: "4.80" }, { min_kg: "100", rate: "4.80" }] }))).toBe("");
  });
  it("a weight-break freight charge may not set max (its cap would be ambiguous against M and the breaks; P1b air T4)", () => {
    expect(errs(withFreight({ max: "5000.00" }))).toMatch(/charge 'AF': a weight-break charge must not set max/);
    expect(errs(tariff([airLine({ charges: [freight(), perKg("MYC", "1.10", { max: "500.00" })] })]))).toBe(""); // flat per-kg charges keep min/max
  });
  it("the minimum M is ≥ 0 (a negative min is a load error)", () => {
    expect(loadTariff(withFreight({ min: "-1" })).ok).toBe(false);
    expect(errs(withFreight({ min: "0" }))).toBe("");
  });
  it("breaks only on a PER_KG_CHARGEABLE FREIGHT charge", () => {
    const only = /weight breaks are only valid on a PER_KG_CHARGEABLE FREIGHT charge/;
    expect(errs(tariff([airLine({ charges: [freight(), perKg("MYC", "1.10", { breaks: W12_BREAKS })] })]))).toMatch(only);
    expect(errs(withFreight({ basis: "PER_KG_GROSS" }))).toMatch(only);
    expect(errs(tariff([line({ charges: [charge({ breaks: [{ min_kg: "45", rate: "900" }] })] })]))).toMatch(only);
  });
  it("the volume divisor must be > 0, and only AIR lines carry a divisor or a break rule", () => {
    expect(errs(tariff([airLine({ volume_divisor: "0" })]))).toMatch(/AIR line 'A1': volume_divisor must be > 0/);
    expect(errs(tariff([line({ volume_divisor: "6000" })]))).toMatch(/FCL line 'L1': volume_divisor and higher_break_rule are only valid on AIR lines/);
    expect(errs(tariff([line({ higher_break_rule: true })]))).toMatch(/only valid on AIR lines/);
  });
  it.each(["PER_CONTAINER", "PER_TEU", "PER_WM", "PER_CBM", "PER_TON", "PER_BL"] as const)("AIR refuses the sea basis %s", (basis) => {
    expect(errs(tariff([airLine({ charges: [freight(), perKg("X", "1", { basis })] })]))).toMatch(new RegExp(`charge 'X': ${basis} is not valid for AIR`));
  });
  it.each(["FCL", "LCL", "BARGE", "RAIL"] as const)("%s refuses the per-kg air bases", (mode) => {
    const l = line({ mode, ...(mode === "LCL" ? { equipment: undefined } : {}), charges: [charge({ basis: "PER_KG_CHARGEABLE" }), charge({ id: "G", basis: "PER_KG_GROSS" })] });
    const e = errs(tariff([l]));
    expect(e).toMatch(new RegExp(`charge 'OF': PER_KG_CHARGEABLE is not valid for ${mode}`));
    expect(e).toMatch(new RegExp(`charge 'G': PER_KG_GROSS is not valid for ${mode}`));
  });
  it("AIR lines have airport ends and no equipment; sea lines have no airport ends", () => {
    expect(errs(tariff([airLine({ equipment: "45G1" })]))).toMatch(/AIR line 'A1' must not set equipment/);
    expect(errs(tariff([airLine({ origin: { unlocode: "NLAMS" } })]))).toMatch(/AIR line 'A1' needs airport ends/);
    expect(errs(tariff([line({ destination: { iata: "JFK" } })]))).toMatch(/FCL line 'L1': airport ends are only valid on AIR lines/);
    expect(loadTariff(tariff([airLine({ origin: { iata: "ams" } })])).ok).toBe(false);
  });
  it("an AIR end must be a listed airport, since the gate accepts no other (P1b air final review L1)", () => {
    expect(errs(tariff([airLine({ origin: { iata: "XYZ" } })]))).toMatch(/AIR line 'A1': origin airport 'XYZ' is not a listed airport/);
    expect(errs(tariff([airLine({ destination: { iata: "QQQ" } })]))).toMatch(/AIR line 'A1': destination airport 'QQQ' is not a listed airport/);
    expect(errs(tariff([airLine({ destination: { iata: "LHR" } })]))).toBe("");
  });
  it("the hash is semantic for AIR fields: decimal spelling and explicit defaults do not move it; values do", () => {
    const h = ok(tariff([airLine()])).content_hash;
    expect(ok(tariff([airLine({ volume_divisor: "6000.0", higher_break_rule: true })])).content_hash).toBe(h);
    const respelt = W12_BREAKS.map((b) => ({ min_kg: `${b.min_kg}.000`, rate: b.rate.replace(/0$/, "") }));
    expect(ok(tariff([airLine({ charges: [freight({ breaks: respelt }), ...airLine().charges.slice(1)] })])).content_hash).toBe(h);
    expect(ok(tariff([airLine({ volume_divisor: "5000" })])).content_hash).not.toBe(h);
    expect(ok(tariff([airLine({ higher_break_rule: false })])).content_hash).not.toBe(h);
    expect(ok(tariff([airLine({ charges: [freight({ breaks: W12_BREAKS.slice(0, 4) }), ...airLine().charges.slice(1)] })])).content_hash).not.toBe(h);
  });
  it("AIR lines match on their airport codes", () => {
    const t = ok(tariff([airLine()]));
    const air = q({ mode: "AIR", origin: "AMS", destination: "JFK", equipment: [] });
    const r = matchOffers([t], air);
    expect(r.kind === "matched" && r.offers[0]!.lines[0]!.line.id).toBe("A1");
    const other = matchOffers([t], { ...air, origin: "LHR" });
    expect(other.kind === "none" && other.reason).toBe("out_of_scope_lane");
    expect(matchOffers([t], { ...air, mode: "FCL", equipment: ["45G1"] }).kind).toBe("none");
  });
});

describe("quote modes — one source of truth (P1b air final review M2)", () => {
  it("the latest quotes_version_shape CHECK allows exactly the core tariff modes for a v2 quote", () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../../supabase/migrations");
    const latest = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .filter((sql) => sql.includes("quotes_version_shape") && sql.includes("add constraint"))
      .pop()!;
    const block = latest.slice(latest.lastIndexOf("add constraint quotes_version_shape"));
    const modes = block.match(/mode in \(([^)]*)\)/)![1]!;
    const listed = [...modes.matchAll(/'([A-Z]+)'/g)].map((m) => m[1]);
    expect([...listed].sort()).toEqual([...TariffModeSchema.options].sort());
  });
  it("rate ingestion (0036) stores and accepts exactly the core tariff modes (snapshot modes check, create_rate_import)", () => {
    const sql = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../../supabase/migrations/0036_rate_ingestion.sql"), "utf8");
    const lists = [...sql.matchAll(/array\[('[A-Z]+'(?:, *'[A-Z]+')*)\]::text\[\]/g)].map((m) => [...m[1]!.matchAll(/'([A-Z]+)'/g)].map((x) => x[1]).sort());
    expect(lists).toHaveLength(2);
    for (const l of lists) expect(l).toEqual([...TariffModeSchema.options].sort());
  });
});

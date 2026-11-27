import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildMockWorld, type MockTenant, type MockWorld } from "./build.js";
import { MOCK_WORLD_DIR, readMockWorld, redateMockWorld, tenantRuntime, mockWorldSource } from "./load.js";
import { MOCK_WORLD_AS_OF } from "./build.js";
import { offlineTenant } from "../pipeline/tenant.js";
import { price } from "../../../core/src/pricing/engine.js";
import { Dec } from "../../../core/src/money/dec.js";
import { checkInvariants, guardPricing } from "../../../core/src/guard/guard.js";
import { canonicalJson } from "../../../core/src/tariff/model.js";
import { normalizeCargo } from "../../../core/src/request/normalize.js";
import type { Cargo } from "../../../core/src/request/schema.js";
import { money } from "../../../core/src/money/money.js";
import { TariffConfigError } from "../sources/tariff-source.js";
import { fuelRate } from "../../../core/src/pricing/fuel.js";
import { selectMarginRule } from "../../../core/src/margin/margin.js";
import { isoWeek } from "../../../core/src/time/dates.js";

const cargo = (over: Partial<Cargo>): Cargo => ({
  containers: [], pieces: [], stated_total_weight: null, stated_total_volume: null, commodity: null,
  dangerous_goods: null, temperature_controlled: null, ...over,
});

describe("mock world — deterministic, valid, priceable", () => {
  it("regenerating reproduces the committed files byte for byte", () => {
    const w = buildMockWorld();
    const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
    expect(readFileSync(resolve(MOCK_WORLD_DIR, "tenants.json"), "utf8")).toBe(json(w.tenants));
    expect(readFileSync(resolve(MOCK_WORLD_DIR, "fx.json"), "utf8")).toBe(json(w.fx));
    expect(readFileSync(resolve(MOCK_WORLD_DIR, "fuel.json"), "utf8")).toBe(json(w.fuel));
    for (const [id, t] of Object.entries(w.tariffs)) {
      expect(readFileSync(resolve(MOCK_WORLD_DIR, "tariffs", `${id}.json`), "utf8")).toBe(json(t));
    }
  });
  const world = readMockWorld();
  const source = mockWorldSource(world);
  it("has six tenants and every tariff snapshot validates", async () => {
    expect(world.tenants.map((t) => t.id).sort()).toEqual(["elbkai", "kopjeveld", "linkport", "lumenstrait", "prairiegate", "ventoleste"]);
    for (const t of world.tenants) expect((await source.snapshot(t.id)).length).toBe(1);
  });
  it("every tenant prices every FCL lane (mixed equipment) and its LCL lane in its own currency", async () => {
    for (const t of world.tenants) {
      const rt = tenantRuntime(world, t.id);
      const tariffs = await source.snapshot(t.id);
      const lines = tariffs.flatMap((x) => x.lines).filter((l) => l.mode === "FCL" || l.mode === "LCL"); // air and road: the sweeps below
      const lanes = [...new Set(lines.map((l) => `${l.mode}|${"unlocode" in l.origin ? l.origin.unlocode : ""}|${"unlocode" in l.destination ? l.destination.unlocode : ""}`))];
      for (const lane of lanes) {
        const [mode, origin, destination] = lane.split("|") as ["FCL" | "LCL", string, string];
        const cg = mode === "FCL"
          ? cargo({ containers: [{ type_raw: "40HC", qty: 2 }, { type_raw: "20GP", qty: 1 }] })
          : cargo({ stated_total_weight: { value: "1800", unit: "kg" }, stated_total_volume: { value: "6.2", unit: "cbm" } });
        const inp = { mode, origin, destination, cargo: normalizeCargo(cg), ready_date: null };
        const r = price(inp, tariffs, rt.context("2026-10-21"));
        expect(r.kind, `${t.id} ${lane}: ${r.kind === "unpriceable" ? r.reason + " " + r.detail : ""}`).toBe("priced");
        if (r.kind === "priced") expect(r.candidates[0]!.totals.quote.currency).toBe(t.quote_currency);
        // independent invariants hold on every real result (sums, FX, provenance, margins, validity)
        expect(checkInvariants(inp, tariffs, rt.context("2026-10-21"), r), `${t.id} ${lane}`).toEqual([]);
      }
    }
  });
  it("contains a realistic expired-rate case: after 2026-11-15 one carrier drops out of the first lane", async () => {
    const tariffs = await source.snapshot("linkport");
    const rt = tenantRuntime(world, "linkport");
    const req = { mode: "FCL" as const, origin: "CNSHA", destination: "NLRTM", cargo: normalizeCargo(cargo({ containers: [{ type_raw: "40HC", qty: 1 }] })) };
    const before = price({ ...req, ready_date: null }, tariffs, rt.context("2026-10-21"));
    const after = price({ ...req, ready_date: "2026-11-20" }, tariffs, rt.context("2026-10-21"));
    if (before.kind !== "priced" || after.kind !== "priced") throw new Error("expected priced");
    expect(after.candidates.length).toBe(before.candidates.length - 1);
  });
});

describe("mock world — air (P1b air T6)", () => {
  const world = readMockWorld();
  const source = mockWorldSource(world);
  const AIR_LANES: Record<string, string[]> = {
    linkport: ["AMS-JFK", "AMS-SIN"],
    kopjeveld: ["JNB-LHR", "JNB-AMS"],
    prairiegate: ["ORD-FRA", "LAX-NRT"],
  };
  const airLines = (id: string) => world.tariffs[id]![0]!.lines.filter((l) => l.mode === "AIR");
  const iata = (end: unknown) => (end as { iata: string }).iata;

  it("the sea and air tariffs are unchanged: untouched tenants keep their whole tariff hash, and every tenant's sea and air lines hash as before", async () => {
    // Pinned from the committed world: lumenstrait/ventoleste at 1b6260c (before air), prairiegate/kopjeveld
    // at a54b15e (before road) — the four tenants without road lines. Linkport and Elbkai got road lines
    // (P1b road R8), so their whole-tariff hash moves; their sea and air lines must not.
    const TARIFF_HASH: Record<string, string> = {
      prairiegate: "0e6e63b091db139974934efd9993352f8a28343e15c86cbcb30dc586cf7cbcbd",
      lumenstrait: "cd005a04c06e723f8d53243009250a5a053cd54f5287f03d7ee98958ae082a0f",
      kopjeveld: "1f1ef0f4535e65f052549a4bbff692dfe0eee540db5457be0662fa3553a53b3f",
      ventoleste: "7671b0f1fd40c1a1849e0e0ccedcabe4384fed179017079c9d29602a5b522bf1",
    };
    const AIR_LINES_HASH: Record<string, string> = {
      linkport: "ec8770307b0f79ec104685480ce83c030478232d347f66bb4556f8c592aff018",
      prairiegate: "7eaecb808d600927980a8e6ca5d9e30e0aff0cff3b6c960ad0c4f077a0129092",
      kopjeveld: "049c2e396f339ece62d5fd2d433bd9975c914464ba65da146d46f5cf6858c3ad",
    };
    // One version step per added mode: v1 sea, +1 air, +1 road.
    const VERSION: Record<string, string> = {
      linkport: "2026-Q4-v3", elbkai: "2026-Q4-v2", prairiegate: "2026-Q4-v2", lumenstrait: "2026-Q4-v1", kopjeveld: "2026-Q4-v2", ventoleste: "2026-Q4-v1",
    };
    const SEA_LINES_HASH: Record<string, string> = {
      linkport: "0cc073e6f1d518cf998a092cbab5279a10614f1093dad885cb0aec4da26a3f00",
      elbkai: "34b05337b3d4334b4b89b34e4f4279f9d0160e7f385b94bdd68140101013bc68",
      prairiegate: "542e04e5ad247bc12b872efa42b66c6580dcd51508e591ac9ffca2f705f3f9a4",
      lumenstrait: "d52376059cdbffea263fcc8b235ddb0dfb02e34efb1f5181ec7ce697690d0eb6",
      kopjeveld: "a921ecde35d86b2fcea2d678eda47cbd9e53307bf40e14cf037acabffd794812",
      ventoleste: "44c9c18782e85cc6d9066a1754e1106760aff09471c07b4505d39a2f8fa8f4fb",
    };
    const hash = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");
    for (const t of world.tenants) {
      const wire = world.tariffs[t.id]![0]!;
      expect(hash(wire.lines.filter((l) => l.mode === "FCL" || l.mode === "LCL")), t.id).toBe(SEA_LINES_HASH[t.id]);
      const air = wire.lines.filter((l) => l.mode === "AIR");
      if (AIR_LINES_HASH[t.id]) expect(hash(air), t.id).toBe(AIR_LINES_HASH[t.id]);
      else expect(air, t.id).toEqual([]);
      expect(wire.version, t.id).toBe(VERSION[t.id]);
      const [loaded] = await source.snapshot(t.id);
      if (TARIFF_HASH[t.id]) expect(loaded!.content_hash, t.id).toBe(TARIFF_HASH[t.id]);
    }
    expect(Object.keys(TARIFF_HASH).sort()).toEqual(world.tenants.filter((t) => !world.tariffs[t.id]![0]!.lines.some((l) => l.mode === "LTL" || l.mode === "FTL")).map((t) => t.id).sort());
  });

  it("air lanes: Linkport AMS→JFK/SIN, Kopjeveld JNB→LHR/AMS, Prairiegate ORD→FRA and LAX→NRT — two airlines each", () => {
    for (const t of world.tenants) {
      const lines = airLines(t.id);
      const lanes = [...new Set(lines.map((l) => `${iata(l.origin)}-${iata(l.destination)}`))];
      expect(lanes, t.id).toEqual(AIR_LANES[t.id] ?? []);
      for (const lane of lanes) expect(lines.filter((l) => `${iata(l.origin)}-${iata(l.destination)}` === lane).map((l) => l.carrier).length, `${t.id} ${lane}`).toBe(2);
    }
  });

  it("each air line: M/N/Q45/Q100/Q300/Q500/Q1000 freight with non-increasing rates, fuel and security per chargeable kg, screening per gross kg with a minimum, an AWB fee per shipment", () => {
    for (const id of Object.keys(AIR_LANES)) {
      for (const l of airLines(id)) {
        const byCode = Object.fromEntries(l.charges.map((c) => [c.code, c]));
        expect(Object.keys(byCode).sort(), l.id).toEqual(["AF", "AWC", "MYC", "SCC", "XRC"]);
        const af = byCode.AF!;
        expect([af.category, af.basis, af.min !== undefined]).toEqual(["FREIGHT", "PER_KG_CHARGEABLE", true]);
        expect(af.breaks!.map((b) => b.min_kg)).toEqual(["45", "100", "300", "500", "1000"]);
        const rates = [af.rate, ...af.breaks!.map((b) => b.rate)].map(Number);
        for (let i = 1; i < rates.length; i++) expect(rates[i]!, l.id).toBeLessThanOrEqual(rates[i - 1]!);
        expect([byCode.MYC!.basis, byCode.SCC!.basis]).toEqual(["PER_KG_CHARGEABLE", "PER_KG_CHARGEABLE"]);
        expect([byCode.XRC!.basis, byCode.XRC!.min !== undefined]).toEqual(["PER_KG_GROSS", true]);
        expect(byCode.AWC!.basis).toBe("PER_SHIPMENT");
        expect(l.price_kind).toBe("BUY");
      }
    }
  });

  it("every tenant has an AIR margin rule", () => {
    for (const t of world.tenants) {
      expect(t.margin_rules.filter((r) => JSON.stringify(r.match) === JSON.stringify({ mode: "AIR" })), t.id).toHaveLength(1);
    }
  });

  it("sweep: every air lane prices a small, a mid (bumped) and a heavy shipment in the tenant's currency, with guard []", async () => {
    const piece = (qty: number, l: string, w: string, h: string, kg: string) =>
      ({ qty, length: { value: l, unit: "cm" }, width: { value: w, unit: "cm" }, height: { value: h, unit: "cm" }, weight_each: { value: kg, unit: "kg" }, stackable: null }) as const;
    const shipments = [
      cargo({ pieces: [piece(1, "40", "30", "30", "8")] }), // 8 kg: freight at M
      cargo({ pieces: [piece(1, "120", "100", "140", "190")] }), // CW 280.0 → rated at 300 kg
      cargo({ pieces: [piece(6, "120", "100", "160", "260")] }), // CW 1,920.0 kg
    ];
    let bumped = 0;
    let minimum = 0;
    for (const [id, lanes] of Object.entries(AIR_LANES)) {
      const rt = tenantRuntime(world, id);
      const tariffs = await source.snapshot(id);
      for (const lane of lanes) {
        const [origin, destination] = lane.split("-") as [string, string];
        for (const cg of shipments) {
          const inp = { mode: "AIR" as const, origin, destination, cargo: normalizeCargo(cg), ready_date: null };
          const ctx = rt.context("2026-10-21");
          const r = price(inp, tariffs, ctx);
          if (r.kind !== "priced") throw new Error(`${id} ${lane}: ${r.reason} ${r.detail}`);
          expect(r.candidates, `${id} ${lane}`).toHaveLength(2);
          expect(r.candidates[0]!.totals.quote.currency).toBe(rt.tenant.quote_currency);
          expect(r.trace.margin_rule_ids).toEqual([`${id}-air-default`]);
          expect(guardPricing(inp, tariffs, ctx, r), `${id} ${lane}`).toEqual([]);
          for (const c of r.candidates) {
            const wb = c.legs[0]!.lines.find((l) => l.code === "AF")!.receipt.air!.weight_break!;
            if (wb.rated_kg.cmp(c.legs[0]!.quantities.air!.chargeable_kg) > 0) bumped++;
            if (wb.minimum_applied) minimum++;
          }
        }
      }
    }
    expect(bumped).toBe(12); // the 280 kg shipment on every lane and airline
    expect(minimum).toBe(12); // the 8 kg shipment on every lane and airline
  });
});

describe("guard invariants catch a deterministic-but-wrong result (architecture review #5)", () => {
  const world = readMockWorld();
  const rt = tenantRuntime(world, "linkport");
  const ctx = rt.context("2026-10-21");
  const input = { mode: "FCL" as const, origin: "CNSHA", destination: "NLRTM", cargo: normalizeCargo(cargo({ containers: [{ type_raw: "40HC", qty: 2 }] })), ready_date: null };
  const priced = async () => {
    const tariffs = await mockWorldSource(world).snapshot("linkport");
    const r = price(input, tariffs, ctx);
    if (r.kind !== "priced") throw new Error("expected priced");
    return { r, tariffs };
  };
  /** Deep copy that keeps Dec values as Dec (immutable, so shared) — structuredClone would turn them
   *  into plain objects and every line would then fail the recompute for the wrong reason. */
  const clone = <T,>(v: T): T => {
    if (v === null || typeof v !== "object" || v instanceof Dec) return v;
    if (Array.isArray(v)) return v.map(clone) as T;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) as T;
  };
  const mutate = async (f: (r: Awaited<ReturnType<typeof priced>>["r"]) => void) => {
    const { r, tariffs } = await priced();
    expect(checkInvariants(input, tariffs, ctx, clone(r))).toEqual([]); // the clone itself is clean
    const copy = clone(r);
    f(copy);
    return checkInvariants(input, tariffs, ctx, copy).sort();
  };

  it("a currency subtotal that is not the sum of its lines (its FX receipt moved with it)", async () => {
    expect(
      await mutate((r) => {
        const o = r.candidates[0]!;
        const m = o.totals.by_currency.find((x) => x.currency !== r.quote_currency)!;
        o.totals.by_currency = o.totals.by_currency.map((x) => (x === m ? { ...m, minor: m.minor + 1n } : x));
        const fx = o.fx_conversions.find((x) => x.kind === "SELL" && x.from === m.currency)!;
        fx.input_minor = String(BigInt(fx.input_minor) + 1n);
      }),
    ).toEqual(["fx_total_mismatch", "subtotal_mismatch"]); // the moved receipt no longer recomputes from the snapshot either (review R1)
  });
  it("a quote total that is not subtotal + converted subtotals", async () => {
    expect(await mutate((r) => { const t = r.candidates[0]!.totals; t.quote = { ...t.quote, minor: t.quote.minor + 100n }; })).toEqual(["fx_total_mismatch"]);
  });
  it("a receipt that points at a tariff not in this snapshot", async () => {
    expect(await mutate((r) => { r.candidates[0]!.legs[0]!.lines[0]!.receipt.content_hash = "0".repeat(64); })).toEqual(["unknown_tariff_receipt"]);
  });
  it("a line sold below its buy (its buy no longer recomputes either)", async () => {
    expect(
      await mutate((r) => {
        const l = r.candidates[0]!.legs[0]!.lines.find((x) => x.buy)!;
        l.buy = { ...l.buy!, minor: l.sell.minor + 1n };
      }),
    ).toEqual(["line_recompute", "sell_below_buy"]);
  });
  it("a presented option that is not a candidate", async () => {
    expect(await mutate((r) => { r.presented = ["nope"]; })).toEqual(["presented_not_candidate"]);
  });
  it("validity before as-of", async () => {
    expect(await mutate((r) => { r.candidates[0]!.valid_until = "2026-01-01"; })).toEqual(["expired_validity"]);
  });
});

describe("tenant margin rules load strictly (P1a close-out A3)", () => {
  const world = readMockWorld();
  const withRules = (rules: unknown[]): MockWorld => ({
    ...world,
    tenants: world.tenants.map((t) => (t.id === "prairiegate" ? { ...t, margin_rules: rules as MockTenant["margin_rules"] } : t)),
  });
  const lane = { id: "lane", match: { mode: "FCL", origin: { country: "CN" } }, kind: "MARKUP_ON_BUY", value: "0.1", applies_to: ["FREIGHT"], priority: 0, min_margin: { amount: "50", currency: "USD" } };
  it("keeps lane matches and the minimum margin (was: cast, lane ends and min_margin dropped)", () => {
    const ctx = tenantRuntime(withRules([lane]), "prairiegate").context("2026-10-21");
    expect(ctx.margin_rules[0]).toMatchObject({ match: { mode: "FCL", origin: { country: "CN" } }, applies_to: ["FREIGHT"], min_margin: money(5000n, "USD") });
    expect(ctx.port_groups).toEqual({});
  });
  it("an invalid rule surfaces as a TariffConfigError when pricing is configured, never a silent cast", () => {
    for (const bad of [{ ...lane, applies_to: ["FRIEGHT"] }, { ...lane, min_margin: { amount: "50", currency: "XYZ" } }]) {
      const rt = tenantRuntime(withRules([bad]), "prairiegate");
      expect(() => rt.context("2026-10-21")).toThrow(TariffConfigError);
    }
  });
});

describe("P1a close-out D4 — fresh mock world for live CLI demos only", () => {
  const TODAY = "2026-11-27";

  it("re-dates the FX snapshot to the run's date and moves every tariff date by the same days", () => {
    const pinned = readMockWorld();
    const { world, shift_days } = redateMockWorld(pinned, TODAY);
    expect(shift_days).toBe(37);
    expect(world.fx.as_of).toBe(TODAY);
    expect(world.fx.rates).toEqual(pinned.fx.rates); // same rates, re-dated — never invented ones
    expect(world.fx.source.startsWith("ECB")).toBe(false); // the email never says "ECB rates of <today>"
    for (const [id, tariffs] of Object.entries(world.tariffs)) {
      const t = tariffs[0]!;
      expect(t.valid_from, id).toBe("2026-11-07");
      expect(t.valid_to, id).toBe("2027-02-06");
      expect(t.version).toBe(`${pinned.tariffs[id]![0]!.version}+redated-${TODAY}`); // a different snapshot, versioned
      expect(t.lines.filter((l) => l.valid_to).map((l) => l.valid_to)).toEqual(pinned.tariffs[id]![0]!.lines.filter((l) => l.valid_to).map(() => "2026-12-22")); // early expiry kept (11-15 + 37)
    }
    // the fuel index moves with the world: same value, re-dated, its week following its date (P1b road R8)
    expect(world.fuel.indices).toEqual(pinned.fuel.indices.map((x) => ({ ...x, as_of: TODAY, period: "2026-W48" })));
    expect(world.fuel.source).toContain(`re-dated to ${TODAY}`);
    // pure: the committed world is untouched
    expect(pinned.fx.as_of).toBe(MOCK_WORLD_AS_OF);
    expect(readMockWorld().fx.as_of).toBe(MOCK_WORLD_AS_OF);
    expect(readMockWorld().fuel.indices[0]!.as_of).toBe(MOCK_WORLD_AS_OF);
  });

  it("a road quote today escalates tariff_config_error on the pinned world (its fuel index is stale) and prices on the fresh one", async () => {
    const quote = async (setup: ReturnType<typeof offlineTenant>) => {
      const req = { mode: "LTL" as const, origin: "NL-5928", destination: "DE-60311" };
      const tariffs = await setup.tariffs.snapshot(setup.tenant.id, req);
      const c = normalizeCargo(cargo({ stated_total_weight: { value: "400", unit: "kg" }, stated_total_volume: { value: "1.2", unit: "cbm" }, dangerous_goods: false, temperature_controlled: false }));
      return price({ ...req, cargo: c, ready_date: null }, tariffs, setup.tenant.pricing(TODAY));
    };
    const pinned = await quote(offlineTenant("linkport"));
    expect(pinned.kind === "unpriceable" && [pinned.reason, pinned.detail]).toEqual(["tariff_config_error", `fuel index 'WOB-DE-DIESEL' of ${MOCK_WORLD_AS_OF} is stale relative to ${TODAY} (max 7 days)`]);
    expect((await quote(offlineTenant("linkport", { freshMockWorldAsOf: TODAY }))).kind).toBe("priced");
  });

  it("a live run today escalates fx_invalid on the pinned world and prices on the fresh one", async () => {
    const quote = async (setup: ReturnType<typeof offlineTenant>) => {
      const tariffs = await setup.tariffs.snapshot(setup.tenant.id, { mode: "FCL", origin: "CNSHA", destination: "NLRTM" });
      const c = normalizeCargo(cargo({ containers: [{ type_raw: "40HC", qty: 1 }], dangerous_goods: false, temperature_controlled: false }));
      return price({ mode: "FCL", origin: "CNSHA", destination: "NLRTM", cargo: c, ready_date: null }, tariffs, setup.tenant.pricing(TODAY));
    };
    const pinned = await quote(offlineTenant("linkport"));
    expect(pinned.kind === "unpriceable" && pinned.reason).toBe("fx_invalid");
    expect((await quote(offlineTenant("linkport", { freshMockWorldAsOf: TODAY }))).kind).toBe("priced");
  });

  it("the legacy demo card is not part of the mock world: the option changes nothing there", () => {
    const legacy = offlineTenant("legacy", { freshMockWorldAsOf: TODAY });
    expect(legacy.tenant.pricing(TODAY).fx).toBeNull();
    expect(legacy.fresh).toBeNull();
    expect(offlineTenant("linkport", { freshMockWorldAsOf: TODAY }).fresh).toEqual({ from: MOCK_WORLD_AS_OF, to: TODAY, shift_days: 37 });
    expect(offlineTenant("linkport").fresh).toBeNull();
  });
});

describe("mock world — road (P1b road R8)", () => {
  const world = readMockWorld();
  const source = mockWorldSource(world);
  const roadLines = (id: string) => world.tariffs[id]![0]!.lines.filter((l) => l.mode === "LTL" || l.mode === "FTL");
  const zoneOf = (end: unknown) => (end as { zone: string }).zone;
  const lanes = (id: string, mode: "LTL" | "FTL") =>
    [...new Set(roadLines(id).filter((l) => l.mode === mode).map((l) => `${zoneOf(l.origin)}>${zoneOf(l.destination)}`))];
  /** A real postcode in each zone a road lane uses (a lane without one fails the sweep). */
  const SAMPLE_DOOR: Record<string, string> = {
    "LP-NL": "NL-5928", "LP-DE-1": "DE-50667", "LP-DE-2": "DE-60311", "LP-DE-3": "DE-80331",
    "EK-HH": "DE-20457", "EK-DE-1": "DE-28195", "EK-DE-2": "DE-10115", "EK-DE-3": "DE-50667", "EK-DE-4": "DE-80331",
    "EK-NL": "NL-3011AB", "EK-AT-1": "AT-1010", "EK-AT-2": "AT-5020",
  };

  it("Linkport: groupage NL → three DE zones (two carriers) and FTL on the same lanes; Elbkai: groupage DE → DE, NL and AT; nobody else has road", () => {
    expect(lanes("linkport", "LTL")).toEqual(["LP-NL>LP-DE-1", "LP-NL>LP-DE-2", "LP-NL>LP-DE-3"]);
    for (const lane of lanes("linkport", "LTL")) {
      expect(roadLines("linkport").filter((l) => l.mode === "LTL" && `${zoneOf(l.origin)}>${zoneOf(l.destination)}` === lane).map((l) => l.carrier)).toEqual(["Heidewind Transport", "Kievitroad Logistics"]);
    }
    expect(lanes("linkport", "FTL")).toEqual(["LP-NL>LP-DE-1", "LP-NL>LP-DE-2", "LP-NL>LP-DE-3"]);
    expect(lanes("elbkai", "LTL")).toEqual(["EK-HH>EK-DE-1", "EK-HH>EK-DE-2", "EK-HH>EK-DE-3", "EK-HH>EK-DE-4", "EK-HH>EK-NL", "EK-HH>EK-AT-1", "EK-HH>EK-AT-2"]);
    expect(lanes("elbkai", "FTL")).toEqual([]);
    for (const t of world.tenants.filter((x) => !["linkport", "elbkai"].includes(x.id))) expect(roadLines(t.id), t.id).toEqual([]);
  });

  it("zones are real postcode prefixes: DE by its 2-digit PLZ regions, NL and AT by their first digit; Linkport leaves DE 01–19 unserved", async () => {
    const [lp] = await source.snapshot("linkport");
    const [ek] = await source.snapshot("elbkai");
    const ranges = (t: typeof lp, zone: string) => t!.zones[zone]!.ranges.map((r) => (r.from === r.to ? r.from : `${r.from}-${r.to}`));
    expect(["LP-DE-1", "LP-DE-2", "LP-DE-3"].map((z) => ranges(lp, z))).toEqual([["40-59"], ["20-39", "60-69"], ["70-99"]]);
    expect([ranges(lp, "LP-NL"), ranges(ek, "EK-NL"), ranges(ek, "EK-AT-1"), ranges(ek, "EK-AT-2")]).toEqual([["1-9"], ["1-9"], ["1-4"], ["5-9"]]);
    expect(["EK-HH", "EK-DE-1", "EK-DE-2", "EK-DE-3", "EK-DE-4"].map((z) => ranges(ek, z))).toEqual([["20-29"], ["20-29"], ["01-19", "30-39"], ["40-69"], ["70-99"]]);
    // Linkport's DE Maut pass-on zones partition the regions it serves (20–99) and nothing else, so DE 01–19
    // is in no zone of its tariff; zone 2 is DHL-BE's verified list (research R14).
    expect(ranges(lp, "MAUT-2").sort()).toEqual(["26-31", "34", "36-38", "60", "61", "63", "64", "66-69", "74-77", "97"].sort());
    for (let p = 1; p <= 99; p++) {
      const pre = String(p).padStart(2, "0");
      const holding = Object.values(lp!.zones).filter((z) => z.country === "DE" && z.ranges.some((r) => r.from <= pre && pre <= r.to)).map((z) => z.id);
      expect(holding.filter((z) => z.startsWith("MAUT-")).length, pre).toBe(p < 20 ? 0 : 1);
      expect(holding.length, pre).toBe(p < 20 ? 0 : 2); // one freight zone, one Maut zone
    }
  });

  it("every road line is a BUY line in EUR: banded freight whose band tops rise, the DSV-DE-style floater, and DE Maut (cap 79.00) on lanes into DE", () => {
    for (const id of ["linkport", "elbkai"]) {
      for (const l of roadLines(id)) {
        const byCode = Object.fromEntries(l.charges.map((c) => [c.code, c]));
        expect(l.price_kind, l.id).toBe("BUY");
        expect(l.charges.every((c) => c.currency === "EUR"), l.id).toBe(true);
        expect(byCode.FSC!.fuel!.series, l.id).toBe("WOB-DE-DIESEL");
        const intoDe = SAMPLE_DOOR[zoneOf(l.destination)]!.startsWith("DE-");
        if (l.mode === "FTL") {
          expect(Object.keys(byCode).sort(), l.id).toEqual(["FSC", "TRK"]);
          continue;
        }
        expect(Object.keys(byCode).sort(), l.id).toEqual(intoDe ? ["FRT", "FSC", "MAUT"] : ["FRT", "FSC"]);
        if (intoDe) expect([byCode.MAUT!.basis, byCode.MAUT!.max]).toEqual(["PER_100KG_ZONE", "79.00"]);
        // Each band's amount at its top weight is above the one below, so the band floor (R12) is the
        // previous band's top, however the floor is chained.
        const tops = byCode.FRT!.bands!.filter((b) => b.to_kg).map((b) => (Number(b.rate) * Number(b.to_kg!)) / 100);
        for (let i = 1; i < tops.length; i++) expect(tops[i]!, l.id).toBeGreaterThan(tops[i - 1]!);
        expect(byCode.FRT!.bands!.at(-1)!.to_kg, l.id).toBe(l.groupage_limits!.max_cw_kg);
      }
    }
  });

  it("the floater table is gapless and keeps DSV-DE's published rows: 116.18 | 116.19 → 4.0 | 4.5 % groupage (4.0 | 5.0 % direct), 210.04–214.50 → 15.0 % / 26.0 %", async () => {
    const [lp] = await source.snapshot("linkport"); // overlaps fail the load; a gap would surface as kind "no_row" (fuel.ts)
    const rule = (mode: string) => lp!.lines.find((l) => l.mode === mode)!.charges.find((c) => c.code === "FSC")!.fuel!;
    const pct = (mode: string, v: string) => {
      const r = fuelRate(rule(mode), Dec.parse(v));
      if (r.kind !== "rate") throw new Error(`no fuel row for ${v} (${mode})`);
      return r.pct.toFixedString(1);
    };
    expect(["116.18", "116.19", "210.03", "210.04", "212.50", "214.50", "214.51"].map((v) => pct("LTL", v))).toEqual(["4.0", "4.5", "14.5", "15.0", "15.0", "15.0", "15.5"]);
    expect(["116.18", "116.19", "210.04", "214.50"].map((v) => pct("FTL", v))).toEqual(["4.0", "5.0", "26.0", "26.0"]);
  });

  it("the fuel index is the real WOB value (212.50 €/100 l) dated with the world, its period that date's ISO week; every tenant's context carries it", () => {
    expect(world.fuel.indices).toEqual([{ series: "WOB-DE-DIESEL", value: "212.50", unit: "EUR/100l", period: isoWeek(MOCK_WORLD_AS_OF), as_of: MOCK_WORLD_AS_OF }]);
    expect(world.fuel.source).toMatch(/Weekly Oil Bulletin.*23 Nov 2026.*2,125/);
    for (const t of world.tenants) {
      const ctx = tenantRuntime(world, t.id).context(MOCK_WORLD_AS_OF);
      expect(ctx.fuel_indices!.map((x) => [x.series, x.value.toFixedString(2), x.period, x.as_of]), t.id).toEqual([["WOB-DE-DIESEL", "212.50", "2026-W43", MOCK_WORLD_AS_OF]]);
    }
  });

  it("the road tenants' margin rules match on mode alone, so they select for door keys (a country end never matches a door)", () => {
    for (const [id, modes] of [["linkport", ["LTL", "FTL"]], ["elbkai", ["LTL"]]] as const) {
      const ctx = tenantRuntime(world, id).context(MOCK_WORLD_AS_OF);
      for (const mode of modes) {
        const sel = selectMarginRule(ctx.margin_rules, { mode, origin: SAMPLE_DOOR[id === "linkport" ? "LP-NL" : "EK-HH"]!, destination: "DE-80331", groups: {} });
        expect(sel.kind === "rule" && sel.rule.id, `${id} ${mode}`).toBe(`${id}-${mode.toLowerCase()}-default`);
      }
    }
    const lane = { id: "x", match: { mode: "LTL" as const, origin: { country: "NL" } }, kind: "MARKUP_ON_BUY" as const, value: Dec.parse("0.1"), applies_to: "ALL" as const, priority: 0 };
    expect(selectMarginRule([lane], { mode: "LTL", origin: "NL-5928", destination: "DE-60311", groups: {} }).kind).toBe("none");
  });

  it("sweep: every road lane prices a light, a mid and a heavy groupage shipment (FTL: one truck) in EUR, with guard []", async () => {
    const pallets = (qty: number, h: string, kg: string, stackable: boolean) =>
      ({ qty, length: { value: "120", unit: "cm" }, width: { value: "80", unit: "cm" }, height: { value: h, unit: "cm" }, weight_each: { value: kg, unit: "kg" }, stackable }) as const;
    const shipments = [
      cargo({ stated_total_weight: { value: "120", unit: "kg" }, stated_total_volume: { value: "0.3", unit: "cbm" } }), // freight at the minimum
      cargo({ pieces: [pallets(3, "120", "250", true)] }),
      cargo({ pieces: [pallets(4, "100", "500", false)] }), // 2,000 kg, 1.6 ldm: above Heidewind's 2,500 kg limit (2,960 kg CW)
    ];
    let minimum = 0;
    let priced = 0;
    for (const id of ["linkport", "elbkai"]) {
      const rt = tenantRuntime(world, id);
      const tariffs = await source.snapshot(id);
      const ctx = rt.context(MOCK_WORLD_AS_OF);
      for (const mode of ["LTL", "FTL"] as const) {
        for (const lane of lanes(id, mode)) {
          const [o, d] = lane.split(">").map((z) => SAMPLE_DOOR[z]) as [string, string];
          expect([o, d], lane).not.toContain(undefined);
          const loads = mode === "FTL" ? [cargo({ stated_total_weight: { value: "18000", unit: "kg" } })] : shipments;
          for (const cg of loads) {
            const inp = { mode, origin: o, destination: d, cargo: normalizeCargo(cg), ready_date: null };
            const r = price(inp, tariffs, ctx);
            if (r.kind !== "priced") throw new Error(`${id} ${lane}: ${r.reason} ${r.detail}`);
            priced++;
            expect(r.candidates[0]!.totals.quote.currency).toBe("EUR");
            expect(r.trace.margin_rule_ids).toEqual([`${id}-${mode.toLowerCase()}-default`]);
            expect(guardPricing(inp, tariffs, ctx, r), `${id} ${lane}`).toEqual([]);
            for (const c of r.candidates) if (c.legs[0]!.lines.find((l) => l.code === "FRT")?.receipt.road?.band?.minimum_applied) minimum++;
          }
        }
      }
    }
    expect(priced).toBe(3 * 3 + 3 + 7 * 3); // Linkport LTL + FTL, Elbkai LTL
    expect(minimum).toBe(3 * 2 + 7); // the light shipment on every groupage offer
  });
});

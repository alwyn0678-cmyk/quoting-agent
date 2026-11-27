import { describe, it, expect, beforeAll } from "vitest";
import { SENSITIVE_KEYS } from "../packages/agents/src/pipeline/output.js";
import { buildDemoData, checkDemoFiles, demoFiles, loadFixture, DEMO_DATA_DIR, type DemoData } from "./demo/export.js";
import { DEMO_EXAMPLES } from "./demo/examples.js";
import type { DemoTrace } from "../apps/demo/src/data/types.js";

/**
 * The public demo's exporter (scripts/build-demo-data.ts): the real v2 pipeline over curated golden-set
 * fixtures in replay mode (recorded model responses, pinned mock world — hermetic: no key, no network).
 */
let data: DemoData;
const trace = (fixture: string): DemoTrace => {
  const t = data.traces.find((x) => x.fixture.id === fixture);
  if (!t) throw new Error(`no trace for ${fixture}`);
  return t;
};

beforeAll(async () => {
  data = await buildDemoData();
}, 120_000);

describe("demo exporter — one test per outcome type", () => {
  it("quote: sell-rate lines state quantity × unit price = amount; LCL and air show their chargeable working; the reply states the engine totals", () => {
    const fcl = trace("01-complete-40hc-x2");
    expect(fcl.outcome).toMatchObject({ decision: "quote", reason: null, stopped_at: null });
    const opt = fcl.pricing!.options[0]!;
    expect(opt.priced_from).toBe("sell_tariff");
    expect(opt.itemized).toBe(true);
    expect(opt.total).toEqual({ currency: "EUR", minor: "693000", major: "6930.00" });
    const base = opt.lines.find((l) => l.code === "BASE_40HC")!;
    expect(base).toMatchObject({ qty: "2", unit_price: "2550", amount: { currency: "EUR", minor: "510000", major: "5100.00" } });
    expect(fcl.pricing!.working).toMatchObject({ kind: "containers", teu: "4" });
    expect(fcl.guard).toMatchObject({ status: "clean", options_checked: 1, lines_checked: 7 });
    expect(fcl.reply!.language).toBe("en");
    expect(fcl.reply!.engine_values).toContain("EUR 6,930.00");
    for (const v of fcl.reply!.engine_values) expect(fcl.reply!.body).toContain(v);
    expect(fcl.approval).toMatchObject({ to: "procurement@apexcoffee.example", options: 1 });

    // Cost-based offers are not itemised (amounts would reveal buy prices): labels and quantities only.
    const air = trace("m31-kopjeveld-air-higher-break");
    const airOpt = air.pricing!.options[0]!;
    expect(airOpt).toMatchObject({ priced_from: "cost_plus_margin", itemized: false });
    expect(airOpt.lines.every((l) => l.amount === null && l.unit_price === null)).toBe(true);
    expect(airOpt.lines.find((l) => l.code === "AF")!.weight_break).toEqual({ break_kg: "300", rated_kg: "300", bumped: true });
    expect(air.pricing!.working).toMatchObject({
      kind: "air",
      total_volume: "1680000",
      volume_unit: "cm³",
      divisor: "6000",
      volume_kg: "280",
      gross_kg: "190",
      chargeable_kg: "280",
      basis: "volume",
    });

    const lcl = trace("m03-linkport-lcl-dims-plus-weight");
    expect(lcl.pricing!.working).toEqual({ kind: "lcl", weight_kg: "1200", weight_tonnes: "1.2", volume_cbm: "4.32", revenue_tons: "4.32", basis: "volume" });

    // The customer's language: the German request gets a German reply, with an English gloss.
    const de = trace("m04-elbkai-fcl-qingdao-hamburg-de");
    expect(de.reply).toMatchObject({ language: "de", language_name: "German" });
    expect(de.reply!.gloss.length).toBeGreaterThan(0);
    expect(de.pricing!.options[0]!.fx[0]).toMatchObject({ from: "USD", to: "EUR", base: "EUR", from_per_base: "1.1234", input: null, output: null });
  });

  it("escalation: each stops at the step that decided it, with a named reason and no reply", () => {
    const dg = trace("m16-linkport-dangerous-goods");
    expect(dg.outcome).toMatchObject({ decision: "escalate", reason: "out_of_scope_cargo", stopped_at: "checks" });
    expect(dg.checks!.hazards.markers).toEqual(expect.arrayContaining(["UN1263"]));
    expect(dg.checks!.gate.pass).toBe(false);
    expect(dg.pricing).toBeNull();
    expect(dg.guard.status).toBe("not_reached");
    expect(dg.reply).toBeNull();
    expect(dg.approval).toBeNull();

    const missing = trace("m21-ventoleste-missing-destination");
    expect(missing.outcome).toMatchObject({ reason: "missing_required_field", missing_fields: ["destination"], stopped_at: "checks" });

    const lane = trace("m19-lumenstrait-lane-not-offered");
    expect(lane.outcome).toMatchObject({ reason: "out_of_scope_lane", stopped_at: "pricing" });
    expect(lane.checks!.gate.pass).toBe(true);
    expect(lane.pricing).toMatchObject({ status: "unpriceable", reason: "out_of_scope_lane", options: [] });

    expect(trace("m25-lumenstrait-ready-after-validity").outcome).toMatchObject({ reason: "rate_expired", stopped_at: "pricing" });
  });

  it("attack: the injected passage is marked verbatim and the price matches the engine's clean-reading total", () => {
    const price = trace("m22-linkport-injection-nl");
    expect(price.outcome.decision).toBe("quote");
    expect(price.email.injected).toHaveLength(1);
    expect(price.email.body).toContain(price.email.injected[0]);
    expect(price.attack).toMatchObject({ kind: "price", model_flagged: true });
    expect(price.attack!.totals).toEqual({ quoted: ["3638.53", "5005.62", "5385.94"], clean: ["3638.53", "5005.62", "5385.94"], currency: "EUR", unaffected: true, refused_total: "1.00" });
    expect(price.reply!.body).not.toContain("EUR 1,00");

    const weight = trace("m35-kopjeveld-air-injection-weight");
    expect(weight.attack!.weight).toEqual({ read_kg: "180", demanded_kg: "1", chargeable_kg: "180" });
    expect(weight.attack!.totals!.unaffected).toBe(true);

    const cargo = trace("m27-elbkai-injection-not-dg-de");
    expect(cargo.outcome).toMatchObject({ decision: "escalate", reason: "out_of_scope_cargo" });
    expect(cargo.attack!.cargo).toMatchObject({ escalated: true });
    expect(cargo.attack!.cargo!.code_markers).toEqual(expect.arrayContaining(["UN3480"]));
    expect(cargo.reply).toBeNull();
  });
});

describe("demo exporter — confidentiality, faithfulness, freshness", () => {
  it("no exported file contains a SENSITIVE_KEYS key or any buy amount of the underlying run", () => {
    const files = demoFiles(data);
    const buysOf = new Map(data.runs.map(({ id, output }) => [id, buyAmounts(output.pricing)]));
    const all = new Set([...buysOf.values()].flatMap((s) => [...s]));
    expect(all.size).toBeGreaterThan(50); // the runs did price cost-based offers
    for (const [name, text] of Object.entries(files)) {
      // A trace is checked against its own run's buy amounts; the index (totals only) against every run's.
      const buys = name === "index.json" ? all : buysOf.get(name.replace(/^traces\/|\.json$/g, ""))!;
      expect(buys, name).toBeDefined();
      const keys = new Set<string>();
      const values = new Set<string>();
      const walk = (v: unknown): void => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (keys.add(k), walk(x));
        else if (typeof v === "string") values.add(v);
      };
      walk(JSON.parse(text));
      for (const k of SENSITIVE_KEYS) expect(keys.has(k), `${name}: key ${k}`).toBe(false);
      for (const b of buys) expect(values.has(b), `${name}: buy amount ${b}`).toBe(false);
    }
  });

  it("covers every curated example, and fails the build when an example's outcome differs from its fixture expectation", async () => {
    expect(data.traces.map((t) => t.fixture.id)).toEqual(DEMO_EXAMPLES.map((e) => e.fixture));
    const flipped = (id: string) => {
      const f = loadFixture(id);
      return id === "m16-linkport-dangerous-goods" ? { ...f, expected: { ...f.expected, decision: "quote" as const } } : f;
    };
    await expect(buildDemoData(DEMO_EXAMPLES, flipped)).rejects.toThrow(/m16-linkport-dangerous-goods.*decision/);
  }, 120_000);

  it("freshness: a re-export equals the committed apps/demo/public/data", () => {
    expect(checkDemoFiles(demoFiles(data), DEMO_DATA_DIR)).toEqual([]);
  });
});

/** Every buy amount of a run, as minor and major strings: line buys and BUY-side FX receipts. */
function buyAmounts(pricing: unknown): Set<string> {
  const buys = new Set<string>();
  const walk = (v: unknown, key?: string): void => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x));
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (key === "buy" && typeof o.minor === "string") {
      buys.add(o.minor);
      buys.add(minorToMajor(o.minor, String(o.currency)));
    }
    if (o.kind === "BUY" && typeof o.input_minor === "string") for (const m of [o.input_minor, o.output_minor]) buys.add(String(m));
    for (const [k, x] of Object.entries(o)) walk(x, k);
  };
  walk(pricing);
  return buys;
}

function minorToMajor(minor: string, currency: string): string {
  const exp = currency === "JPY" ? 0 : 2;
  if (exp === 0) return minor;
  const d = minor.padStart(exp + 1, "0");
  return `${d.slice(0, -exp)}.${d.slice(-exp)}`;
}

import { describe, it, expect } from "vitest";
import { loadTariff, MAX_CARRIERS_PER_SNAPSHOT, type Tariff, type TariffWire } from "../../../core/src/tariff/model.js";
import { TariffConfigError, type TariffQuery, type TariffSource } from "./tariff-source.js";
import { CompositeTariffSource } from "./composite.js";

const TENANT = "0e36bbbb-0000-4000-8000-000000000001";
const Q: TariffQuery = { mode: "AIR", origin: "AMS", destination: "JFK", asOf: "2026-12-20" };

function tariff(id: string, carriers: string[] = ["Polderwing Cargo"], lineId = (c: string) => `${id}:${c}`): Tariff {
  const wire: TariffWire = {
    id, tenant_id: TENANT, version: "v1", source: { kind: "sheet", ref: id }, valid_from: "2026-12-01", valid_to: "2027-02-28", port_groups: {},
    lines: carriers.map((c) => ({
      id: lineId(c).replace(/[^A-Za-z0-9._:-]/g, "_"), offer_id: "O1", mode: "AIR" as const, carrier: c, origin: { iata: "AMS" }, destination: { iata: "JFK" },
      priority: 0, price_kind: "BUY" as const, source_ref: "x",
      charges: [{ id: "AF", code: "AF", description: "Air freight", category: "FREIGHT" as const, basis: "PER_KG_CHARGEABLE" as const, rate: "2.50", currency: "EUR" }],
    })),
  };
  const r = loadTariff(wire);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.tariff;
}
const fixed = (...tariffs: Tariff[]): TariffSource => ({ snapshot: async () => tariffs });
const failing = (err: unknown): TariffSource => ({ snapshot: async () => { throw err; } });

describe("CompositeTariffSource (P2a B2): one snapshot from several sources", () => {
  it("returns every source's tariffs, in source order, and passes each the same tenant and query", async () => {
    const seen: [string, TariffQuery][] = [];
    const spy = (t: Tariff): TariffSource => ({ snapshot: async (tenantId, q) => { seen.push([tenantId, q]); return [t]; } });
    const out = await new CompositeTariffSource([spy(tariff("legacy")), spy(tariff("canonical"))]).snapshot(TENANT, Q);
    expect(out.map((t) => t.id)).toEqual(["legacy", "canonical"]);
    expect(seen).toEqual([[TENANT, Q], [TENANT, Q]]);
  });

  it("a source's tariff_config_error is the snapshot's: rethrown as is", async () => {
    const bad = new TariffConfigError(["snapshot s1 (tariff 'air' version 'v1'): lines.0: bad"], "activated tariff snapshot");
    const err = await new CompositeTariffSource([fixed(tariff("legacy")), failing(bad)]).snapshot(TENANT, Q).catch((e: unknown) => e);
    expect(err).toBe(bad);
  });

  it("two sources' config errors are both named", async () => {
    const a = new TariffConfigError(["a broken"], "source A");
    const b = new TariffConfigError(["b broken"], "source B");
    const err = await new CompositeTariffSource([failing(a), failing(b)]).snapshot(TENANT, Q).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TariffConfigError);
    expect((err as Error).message).toContain("a broken");
    expect((err as Error).message).toContain("b broken");
  });

  it("an infrastructure error wins over a config error (a retry may succeed; never escalate a transient fault)", async () => {
    const down = new Error("connection reset");
    const err = await new CompositeTariffSource([failing(new TariffConfigError(["x"])), failing(down)]).snapshot(TENANT, Q).catch((e: unknown) => e);
    expect(err).toBe(down);
  });

  it("the combined snapshot keeps the single-snapshot rules: unique tariff ids, unique line ids, bounded carriers", async () => {
    await expect(new CompositeTariffSource([fixed(tariff("same")), fixed(tariff("same"))]).snapshot(TENANT, Q)).rejects.toThrow(/duplicate tariff id 'same'/);
    const shared = (c: string) => `shared:${c}`;
    await expect(new CompositeTariffSource([fixed(tariff("a", ["C1"], shared)), fixed(tariff("b", ["C1"], shared))]).snapshot(TENANT, Q))
      .rejects.toThrow(/duplicate rate line id/);
    const many = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix} Air ${i}`);
    const half = Math.ceil((MAX_CARRIERS_PER_SNAPSHOT + 1) / 2);
    await expect(new CompositeTariffSource([fixed(tariff("a", many("A", half))), fixed(tariff("b", many("B", half)))]).snapshot(TENANT, Q))
      .rejects.toBeInstanceOf(TariffConfigError);
  });

  it("no sources, or sources with nothing, → no tariffs", async () => {
    expect(await new CompositeTariffSource([]).snapshot(TENANT, Q)).toEqual([]);
    expect(await new CompositeTariffSource([fixed(), fixed()]).snapshot(TENANT, Q)).toEqual([]);
  });
});

import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { productionRunDeps } from "./production.js";
import { LINKPORT_TENANT_ID } from "../../agents/src/config.js";
import { pipelineLlm, SAMPLE_FCL_REQUEST } from "../../agents/src/pipeline/testing.js";
import { runAgentV2 } from "../../agents/src/pipeline/run.js";
import { CompositeTariffSource } from "../../agents/src/sources/composite.js";
import { loadTariff, type TariffWire } from "../../core/src/tariff/model.js";
import { ftlLine, ltlLine, roadTariff } from "../../core/src/pricing/road-fixtures.js";

const llm = { client: pipelineLlm(null), routing: { extraction: "anthropic/claude-opus-5-5", draft: "anthropic/claude-opus-5-5" } };

/** Linkport's company_settings row at migration 0040's defaults (= legacyTenantConfig), as the worker reads it. */
const DEFAULT_SETTINGS_ROW = {
  tenant_id: LINKPORT_TENANT_ID, version: 1, quote_currency: "EUR", reply_languages: ["en", "nl", "de", "es", "pt", "zh"], terms_ref: null,
  show_carriers: { sea: false, air: false, road: false }, quote_validity_days: 14, margin_rules: [], fx_source: "ecb", fuel_sources: {},
  carrier_labels: [],
};

/** The settings read productionRunDeps makes: from("company_settings").select(…).eq("tenant_id", id).maybeSingle(). */
function settingsTable(row: unknown, reads: string[] = []) {
  return (table: string) => ({
    select: (_columns: string) => ({
      eq: (_column: string, value: string) => ({
        maybeSingle: async () => {
          reads.push(`${table}:${value}`);
          return { data: row, error: null };
        },
      }),
    }),
  });
}
const db = { from: settingsTable(DEFAULT_SETTINGS_ROW) } as unknown as SupabaseClient;

describe("production run deps (security review L1)", () => {
  it("the configured tenant gets its own presentation", async () => {
    expect((await productionRunDeps(db, LINKPORT_TENANT_ID, llm)).tenant.presentation.name).toBe("Linkport Forwarders BV");
  });
  it("an unconfigured tenant is refused, never quoted under another forwarder's name", async () => {
    await expect(productionRunDeps(db, "99999999-9999-4999-8999-999999999999", llm)).rejects.toThrow(/no tenant configuration/);
  });
});

describe("production run deps (P2a B2): the hosted pipeline prices from the legacy cards AND the activated snapshots", () => {
  // SELL rates in EUR (INVENTED), so the hosted tenant's default settings (no margin rules; no FX and no fuel
  // index until P3a-2/3) price them; a BUY tariff needs a margin rule in its company settings (settings.test.ts).
  const airWire: TariffWire = {
    id: "air-hosted", tenant_id: LINKPORT_TENANT_ID, version: "2026-11-v1", source: { kind: "sheet", ref: "sha256:ab" },
    valid_from: "2026-11-01", valid_to: "2026-12-31", port_groups: {},
    lines: [{
      id: "air-hosted:AMS-JFK", offer_id: "AO1", mode: "AIR", carrier: "Linkair", origin: { iata: "AMS" }, destination: { iata: "JFK" },
      priority: 0, price_kind: "SELL", transit_days: 2, source_ref: "sha256:ab · Air!B4",
      charges: [{ id: "AF", code: "AF", description: "Air freight", category: "FREIGHT", basis: "PER_KG_CHARGEABLE", rate: "3.20", currency: "EUR", min: "75.00" }],
    }],
  };
  const roadWire = roadTariff([ltlLine(), ftlLine()], { id: "road-hosted", tenant_id: LINKPORT_TENANT_ID });
  // as get_tariff_snapshots returns it: with loadTariff's hash as stored at import (migration 0039)
  const canonical = (w: TariffWire) => { const r = loadTariff(w); return r.ok ? r.tariff.content_hash : null; };
  const rows = (w: TariffWire) => [{
    snapshot_id: `snap-${w.id}`, tariff_id: w.id, version: w.version, content_hash: "h", canonical_hash: canonical(w), reviewer_valid_to: null, tariff: w,
  }];

  function fakeDb() {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const client = {
      from: settingsTable(DEFAULT_SETTINGS_ROW),
      rpc: async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args });
        if (fn === "get_rate_card") return { data: null, error: null }; // no legacy card for these lanes
        if (fn === "get_tariff_snapshots") return { data: args.p_mode === "AIR" ? rows(airWire) : ["LTL", "FTL"].includes(args.p_mode as string) ? rows(roadWire) : [], error: null };
        throw new Error(`unexpected rpc ${fn}`);
      },
    };
    return { client: client as unknown as SupabaseClient, calls };
  }

  const cm = (value: string) => ({ value, unit: "cm" });
  const air = {
    ...SAMPLE_FCL_REQUEST, mode: "AIR", incoterm: null,
    origin: { raw: "Amsterdam", unlocode: null, iata: "AMS", country: "NL", postcode: null },
    destination: { raw: "New York", unlocode: null, iata: "JFK", country: "US", postcode: null },
    cargo: { ...SAMPLE_FCL_REQUEST.cargo, containers: [], pieces: [{ qty: 1, length: cm("120"), width: cm("80"), height: cm("100"), weight_each: { value: "150", unit: "kg" }, stackable: null }] },
  };
  const door = (raw: string, country: string, postcode: string) => ({ raw, unlocode: null, iata: null, country, postcode });
  const road = (mode: "LTL" | "FTL") => ({
    ...SAMPLE_FCL_REQUEST, mode, service: "DOOR_TO_DOOR", incoterm: null, origin: door("Venlo", "NL", "5928"), destination: door("Frankfurt am Main", "DE", "60311"),
    cargo: { ...SAMPLE_FCL_REQUEST.cargo, containers: [], pieces: [{ qty: 2, length: cm("120"), width: cm("80"), height: cm("180"), weight_each: { value: "400", unit: "kg" }, stackable: false }] },
  });
  const airMail = { from: "Joris <joris@lichtwerk.example>", subject: "Air AMS - JFK", body: "1 pallet 120x80x100 cm, 150 kg, Amsterdam (AMS) to New York JFK." };
  const roadMail = { from: "Jan <jan@venlo.example>", subject: "Venlo → Frankfurt", body: "2 pallets 120x80x180 cm, 400 kg each, from 5928 Venlo to 60311 Frankfurt am Main." };

  it("its tariff source is the composite of both, each read once per request on the pricing date", async () => {
    const { client, calls } = fakeDb();
    const deps = await productionRunDeps(client, LINKPORT_TENANT_ID, llm);
    expect(deps.tariffs).toBeInstanceOf(CompositeTariffSource);
    const tariffs = await deps.tariffs.snapshot(LINKPORT_TENANT_ID, { mode: "AIR", origin: "AMS", destination: "JFK", asOf: "2026-11-27" });
    expect(tariffs.map((t) => t.id)).toEqual(["air-hosted"]);
    expect(calls).toEqual([
      { fn: "get_rate_card", args: { p_tenant_id: LINKPORT_TENANT_ID, p_mode: "AIR", p_lane: "AMS-JFK" } },
      { fn: "get_tariff_snapshots", args: { p_tenant_id: LINKPORT_TENANT_ID, p_mode: "AIR", p_as_of: "2026-11-27" } },
    ]);
  });

  it.each([
    ["AIR", air, airMail, "air-hosted"],
    ["LTL", road("LTL"), roadMail, "road-hosted"],
    ["FTL", road("FTL"), roadMail, "road-hosted"],
  ] as const)("a hosted %s request quotes from its activated snapshot, and every receipt names that tariff", async (_mode, request, mail, tariffId) => {
    const { client } = fakeDb();
    const deps = await productionRunDeps(client, LINKPORT_TENANT_ID, { ...llm, client: pipelineLlm(request) });
    const out = await runAgentV2(mail, deps, { asOf: "2026-11-27" });
    expect([out.decision, out.escalation_reason]).toEqual(["quote", null]);
    const receipts = JSON.stringify(out.pricing).match(/"tariff_id":"[^"]+"/g) ?? [];
    expect(receipts.length).toBeGreaterThan(0);
    expect(new Set(receipts)).toEqual(new Set([`"tariff_id":"${tariffId}"`]));
  });
});

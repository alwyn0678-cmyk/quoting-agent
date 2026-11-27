import { describe, expect, it } from "vitest";
import { matchOffers } from "../../../core/src/tariff/matcher.js";
import { loadTariff } from "../../../core/src/tariff/model.js";
import { codesOf, importSheets } from "../testing/import.js";
import { scoreLines } from "../testing/score.js";
import { G07_SHEETS, G07_MAPPING, G07_CATALOG, G07_EXPECTED, G07_FUEL, g07Line } from "../testing/golden/g07.js";

/**
 * Golden sheet G07 (research golden set, WGR shape): `elbkai-groupage-de.xlsx`, carrier Moorlinde
 * Stückgut. Sheet "Tarif": a "bis kg" × Zone 1–4 matrix with upper bounds only and decimal commas (the
 * first three bands equal, a de facto minimum). Sheet "Zonen": PLZ-2 lists and ranges ("20-25; 27; 29").
 * Sheet "Bedingungen": the chargeable-weight rule, "zzgl. Dieselzuschlag gemäß Floater" and the pallet
 * rule. Rates are invented. It must map to the zone table EK-DE (4 zones, prefix_len 2) plus the origin
 * zone EK-HH and 4 LTL lines EK-HH → EK-DE-n, each with one WEIGHT_BAND PER_SHIPMENT charge of 14 bands
 * [0–30] … [2501–3000], max_cw_kg 3000 and a FUEL_INDEX charge on the tenant's fuel rule; it must raise
 * INGEST_NOTE_IGNORED for the pallet rule, and INGEST_SUBJECT_TO_UNRESOLVED when the tenant has no rule.
 */

describe("G07 elbkai-groupage-de.xlsx — the German groupage tariff with its zones sheet", () => {
  it("maps to 4 LTL lines EK-HH → EK-DE-n with 14 contiguous bands each, precision = recall = 100 %", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: G07_CATALOG, fileName: "elbkai-groupage-de.xlsx" });
    expect(r.tariffs).toHaveLength(1);
    expect(scoreLines(G07_EXPECTED, r.tariffs)).toEqual({ precision: 1, recall: 1, missing: [], unexpected: [] });
    const l = r.tariffs[0]!.lines[0]!;
    expect([l.chargeable_weight, l.groupage_limits]).toEqual([{ kg_per_m3: "150" }, { max_cw_kg: "3000" }]);
    expect(l.charges.find((c) => c.code === "FSC")!.fuel).toEqual(G07_FUEL);
  });

  it("builds the zone table EK-DE from the Zonen sheet (4 zones, prefix_len 2) and the origin zone EK-HH", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: G07_CATALOG });
    expect(r.tariffs[0]!.zone_tables).toEqual({
      "EK-ORIGIN": [{ id: "EK-HH", country: "DE", prefix_len: 2, ranges: [{ from: "20", to: "29" }] }],
      "EK-DE": [
        { id: "EK-DE-1", country: "DE", prefix_len: 2, prefixes: ["27", "29"], ranges: [{ from: "20", to: "25" }] },
        { id: "EK-DE-2", country: "DE", prefix_len: 2, prefixes: ["26", "28"], ranges: [{ from: "30", to: "39" }] },
        { id: "EK-DE-3", country: "DE", prefix_len: 2, ranges: [{ from: "40", to: "59" }] },
        { id: "EK-DE-4", country: "DE", prefix_len: 2, ranges: [{ from: "01", to: "19" }, { from: "60", to: "99" }] },
      ],
    });
  });

  it("raises exactly the planted code: the pallet rule is a note nothing uses", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: G07_CATALOG });
    expect(codesOf(r)).toEqual(["INGEST_NOTE_IGNORED @Bedingungen!A3"]);
  });

  it("with no fuel rule in the tenant's catalogue, the floater note is subject to, unresolved (blocking)", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: { charge_codes: ["FRT", "FSC"] } });
    expect(codesOf(r)).toEqual(["INGEST_NOTE_IGNORED @Bedingungen!A3", "INGEST_SUBJECT_TO_UNRESOLVED @Bedingungen!A2"]);
    expect(r.issues.find((i) => i.code === "INGEST_SUBJECT_TO_UNRESOLVED")!.severity).toBe("block");
    expect(scoreLines(["EK-DE-1", "EK-DE-2", "EK-DE-3", "EK-DE-4"].map((z) => g07Line(z, false)), r.tariffs).recall).toBe(1);
  });

  it("reconciles: 14 band rows, each mapped to the 4 zone lines", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: G07_CATALOG });
    expect(r.reconciliation).toEqual([{
      sheet: "Tarif", table: 1, data_rows: 14, mapped: 14, skipped: 0, rejected: 0, lines: 4,
      skipped_by_reason: {}, rejected_by_code: {}, balanced: true,
    }]);
    expect(r.rows.every((o) => o.status === "MAPPED" && o.lines.length === 4)).toBe(true);
  });

  it("the imported tariff prices: a Hamburg → Munich door matches the EK-HH → EK-DE-4 line", async () => {
    const r = await importSheets(G07_SHEETS, G07_MAPPING, { catalog: G07_CATALOG });
    const loaded = loadTariff(r.tariffs[0]);
    if (!loaded.ok) throw new Error(loaded.errors.join("; "));
    const m = matchOffers([loaded.tariff], { mode: "LTL", origin: "DE-20095", destination: "DE-80331", equipment: [], as_of: "2026-12-02", pricing_date: "2026-12-02" });
    expect(m.kind === "matched" && m.offers.map((o) => o.lines[0]!.line.destination)).toEqual([{ zone: "EK-DE-4" }]);
    expect(r.lines.find((p) => p.line_id === loaded.tariff.lines[3]!.id)!.cell).toBe("Tarif!E4");
  });
});

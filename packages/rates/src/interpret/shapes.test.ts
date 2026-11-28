import { describe, expect, it } from "vitest";
import { interpret } from "../interpret.js";
import { parseMappingYaml } from "../mapping.js";
import { readRateFile } from "../read/index.js";
import { codesOf, importSheets } from "../testing/import.js";
import { scoreLines, type ExpectedLine } from "../testing/score.js";
import { csvBytes, type CellSpec, type SheetSpec } from "../testing/workbook.js";

/** P2a C1a: the freight shapes the golden sheets G02, G06, G08 and G11 need — road bands across the header
 *  with a minimum and a toll in %, air breaks named by range headers, one row per charge (long format) with
 *  the mapping's own equipment spellings, an included-charges column, and a reviewer's row exclusion.
 *  Every example follows the research's layout (docs/research/rate-sheet-ingestion.md); rates are invented. */

describe("road bands across the header (G08: zones as rows, EUR per 100 kg, 'Min EUR', 'Maut %')", () => {
  const BANDS = ["1–100", "101–200", "201–500", "501–1000", "1001–2500"];
  const sheet = (bands = BANDS, maut: CellSpec = "8,2"): SheetSpec[] => [{
    name: "Tarif",
    rows: [
      ["Fleetkamp Logistik – Stückgut ab Hamburg, EUR je 100 kg, gültig vom 01.01.2027 bis 31.03.2027"],
      [],
      ["Zone", ...bands, "Min EUR", "Maut %"],
      ["DE-1", "14,20", "12,10", "10,40", "9,10", "8,20", "45,00", maut],
      ["PL-1", "19,80", "17,30", "15,10", "13,40", "12,10", "60,00", "6,5"],
      [],
      ["Frachtpflichtiges Gewicht: 1 m³ = 200 kg; max. 2.500 kg"],
    ],
  }];
  const MAPPING = `
mapping: test/ltl-bands
version: 1
match: { file: [xlsx] }
tariff:
  id: t-ltl
  mode: LTL
  price_kind: BUY
  carrier: { const: Fleetkamp Logistik }
  currency: { const: EUR }
  validity: { from: { cell: A1, pattern: "vom (\\\\S+)", date: [DMY] }, to: { cell: A1, pattern: "bis (\\\\S+)", date: [DMY] } }
  origin: { const: FK-HH }
  line: { chargeable_weight: { kg_per_m3: "200" }, groupage_limits: { max_cw_kg: "2500" }, sources: ["A7"] }
tables:
  - sheet: Tarif
    header_rows: [3]
    data: { start_row: 4, stop: { blank_rows: 1 } }
    columns: { destination: { header: Zone, parse: place } }
    band_columns:
      columns: ${JSON.stringify(BANDS)}
      basis: PER_100KG
      min: { header: Min EUR }
      from_zero: true
      charge: { code: FRT, category: FREIGHT, basis: WEIGHT_BAND }
    charges:
      - { header: Maut %, code: MAUT, category: SURCHARGE, basis: PCT_OF, percent_of: [FRT] }
numbers: { decimal: ",", thousands: "." }
places: { aliases: { DE-1: FK-DE-1, PL-1: FK-PL-1 } }
zones:
  - { table: FK-ORIGIN, const: [{ id: FK-HH, country: DE, prefix_len: 2, ranges: [{ from: "20", to: "29" }] }] }
  - { table: FK-DE, const: [{ id: FK-DE-1, country: DE, prefix_len: 2, ranges: [{ from: "30", to: "59" }] }] }
  - { table: FK-PL, const: [{ id: FK-PL-1, country: PL, prefix_len: 2, ranges: [{ from: "00", to: "49" }] }] }
ignore_cells: [{ sheet: Tarif, range: A1, reason: title }]
confirmed_sources:
  "Tarif!A7": { text: "Frachtpflichtiges Gewicht: 1 m³ = 200 kg; max. 2.500 kg", sha256: 8bac59a24fb9036bb76b7172bcf5ee2f0c532deba15a64811a6a1737f2fc5c99 }
`;
  const CAT = { charge_codes: ["FRT", "MAUT"] };
  const line = (zone: string, rates: string[], min: string, pct: string): ExpectedLine => ({
    mode: "LTL", carrier: "Fleetkamp Logistik", origin: { zone: "FK-HH" }, destination: { zone }, price_kind: "BUY",
    valid_from: "2027-01-01", valid_to: "2027-03-31",
    charges: [
      { code: "FRT", basis: "WEIGHT_BAND", currency: "EUR", min, bands: [["0", "100"], ["101", "200"], ["201", "500"], ["501", "1000"], ["1001", "2500"]].map(([from_kg, to_kg], i) => ({ from_kg: from_kg!, to_kg, basis: "PER_100KG", rate: rates[i]! })) },
      { code: "MAUT", basis: "PCT_OF", currency: "EUR", rate: pct },
    ],
  });

  it("one LTL line per zone row: bands from the headers (the first '1 kg' read as 0), the minimum, the toll as a fraction of the freight", async () => {
    const r = await importSheets(sheet(), MAPPING, { catalog: CAT });
    expect(codesOf(r)).toEqual([]);
    expect(scoreLines([
      line("FK-DE-1", ["14.20", "12.10", "10.40", "9.10", "8.20"], "45.00", "0.082"),
      line("FK-PL-1", ["19.80", "17.30", "15.10", "13.40", "12.10"], "60.00", "0.065"),
    ], r.tariffs)).toMatchObject({ precision: 1, recall: 1 });
    expect(r.tariffs[0]!.lines[0]!.charges[1]!.percent_of).toEqual(["FRT"]);
    expect(r.lines[0]!.charges).toEqual({ FRT: "Tarif!B4", MAUT: "Tarif!H4" });
  });
  it("G08 as sent — '502–1000' after '201–500' — is the loader's band gap at 501 kg, blocking with each line's cell", async () => {
    const bands = ["1–100", "101–200", "201–500", "502–1000", "1001–2500"];
    const r = await importSheets(sheet(bands), MAPPING.replace(JSON.stringify(BANDS), JSON.stringify(bands)), { catalog: CAT });
    expect(codesOf(r)).toEqual(["INGEST_LOADER_ERROR @Tarif!B4", "INGEST_LOADER_ERROR @Tarif!B5"]);
    expect(r.issues.every((i) => /gap between 500 and 502 kg/.test(i.message))).toBe(true);
    expect(r.tariffs).toEqual([]);
  });
  it("without from_zero the first band starts at 1 kg and the loader refuses it; a stored number in the % column is refused, never guessed", async () => {
    const r = await importSheets(sheet(), MAPPING.replace("from_zero: true", "from_zero: false"), { catalog: CAT });
    expect(r.issues.map((i) => /first weight band must start at 0 kg/.test(i.message))).toEqual([true, true]);
    const stored = await importSheets(sheet(BANDS, 8.2), MAPPING, { catalog: CAT });
    expect(stored.rows[0]).toMatchObject({ status: "REJECTED", code: "INGEST_UNPARSEABLE_CELL", cell: "Tarif!H4" });
  });
  it("band headers that share an endpoint ('1–100', '100–200') are named at the header", async () => {
    const bands = ["1–100", "100–200", "201–500", "501–1000", "1001–2500"];
    const r = await importSheets(sheet(bands), MAPPING.replace(JSON.stringify(BANDS), JSON.stringify(bands)), { catalog: CAT });
    expect(codesOf(r)).toContain("INGEST_RANGE_SHARED_ENDPOINT @Tarif!C3");
  });
});

describe("air breaks named by range headers (G06: '-45', '45-99 kg' … '1000+' in a multi-airline CSV)", () => {
  const MAPPING = `
mapping: test/air-csv
version: 1
match: { file: [csv] }
csv: { delimiter: ";", encoding: utf-8 }
tariff: { id: t-air, mode: AIR, price_kind: BUY, carrier: { column: carrier }, validity: { from: { column: valid_from }, to: { column: valid_to } } }
tables:
  - sheet: csv
    header_rows: [1]
    data: { start_row: 2 }
    columns:
      carrier: { header: Airline }
      origin: { header: Orig, parse: place }
      destination: { header: Dest, parse: place }
      valid_from: { header: Valid From, parse: { date: [DMY] } }
      valid_to: { header: Valid To, parse: { date: [DMY] } }
      currency: { header: Currency }
    breaks:
      normal: { header: "-45" }
      min: { header: Min }
      columns: ["45-99 kg", "100-299 kg", "300-499 kg", "500-999 kg", "1000+"]
      charge: { code: AF, category: FREIGHT, basis: PER_KG_CHARGEABLE }
    charges:
      - { header: FSC/kg, code: FSC, category: SURCHARGE, basis: PER_KG_CHARGEABLE }
numbers: { decimal: ",", thousands: "" }
tokens: { incl: INCLUDED, at cost: SUBJECT_TO }
`;
  const text = [
    "Airline;Orig;Dest;Valid From;Valid To;Currency;Min;-45;45-99 kg;100-299 kg;300-499 kg;500-999 kg;1000+;FSC/kg",
    "Kestrelline Air Cargo;SIN;FRA;01/12/2026;28/02/2027;USD;75,00;4,60;3,90;3,40;3,00;2,80;2,60;0,95",
    "Polderwing Cargo;SIN;AMS;01/12/2026;28/02/2027;EUR;70,00;4,40;3,70;3,20;2,90;2,70;2,50;incl",
    "Veldtwind Air Cargo;SIN;LHR;01/12/2026;28/02/2027;USD;80,00;4,80;4,00;3,50;3,10;2,90;2,70;at cost",
  ].join("\r\n");
  const go = async (mapping = MAPPING) => {
    const read = await readRateFile({ name: "lumenstrait-air-buy.csv", bytes: csvBytes(text) }, { csv: { delimiter: ";", encoding: "utf-8" } });
    const m = parseMappingYaml(mapping);
    if (!read.ok || !m.ok) throw new Error("setup");
    return interpret(read.grid, m.mapping, { tenantId: "lumenstrait", asOf: "2026-11-27", catalog: { charge_codes: ["AF", "FSC"] } });
  };
  it("break minimums come from the range headers (45, 100, 300, 500, 1000); 'incl' is recorded, 'at cost' rejects the row", async () => {
    const r = await go();
    const freight = r.tariffs[0]!.lines.map((l) => l.charges[0]!);
    expect(freight[0]).toMatchObject({ rate: "4.60", min: "75.00", currency: "USD" });
    expect(freight[0]!.breaks!.map((b) => [b.min_kg, b.rate])).toEqual([["45", "3.90"], ["100", "3.40"], ["300", "3.00"], ["500", "2.80"], ["1000", "2.60"]]);
    expect(r.lines.map((p) => p.included)).toEqual([[], ["FSC"]]);
    expect(codesOf(r)).toEqual(["INGEST_SUBJECT_TO_UNRESOLVED @csv!N4"]);
  });
  it("the same CSV under a mapping without date: [DMY] is INGEST_DATE_ORDER_UNDECLARED on every row's 'Valid From'", async () => {
    const r = await go(MAPPING.replaceAll("{ date: [DMY] }", "{ date: [excel_serial] }"));
    expect(codesOf(r)).toEqual(["INGEST_DATE_ORDER_UNDECLARED @csv!D2", "INGEST_DATE_ORDER_UNDECLARED @csv!D3", "INGEST_DATE_ORDER_UNDECLARED @csv!D4"]);
  });
});

describe("long format, one row per charge, with the mapping's equipment spellings (G02, MSK-RS 'BAS + Surcharges')", () => {
  const HEAD = ["Receipt", "Delivery", "Equipment", "Commodity", "Effective", "Expiry", "Inclusive Surcharges", "Charge", "Currency", "Amount"];
  const R = (pol: string, eq: string, charge: string, cur: string, amount: CellSpec, incl: CellSpec = "BAF, LSS"): CellSpec[] =>
    [pol, "Rotterdam", eq, "FAK", "01-Dec-2026", "28-Feb-2027", incl, charge, cur, amount];
  const MAPPING = `
mapping: test/long
version: 1
match: { file: [xlsx] }
tariff: { id: t-long, mode: FCL, price_kind: BUY, carrier: { const: Northwind Lines }, validity: { from: { column: valid_from }, to: { column: valid_to } } }
tables:
  - sheet: BAS + Surcharges
    header_rows: [1]
    data: { start_row: 2 }
    ignore_columns: [{ header: Commodity, reason: FAK only }]
    columns:
      origin: { header: Receipt, parse: place }
      destination: { header: Delivery, parse: place }
      equipment: { header: Equipment, parse: equipment }
      valid_from: { header: Effective, parse: { date: [DMY] } }
      valid_to: { header: Expiry, parse: { date: [DMY] } }
      currency: { header: Currency }
    included: { header: Inclusive Surcharges, codes: { BAF: BAF, LSS: LSS } }
    long:
      code: { header: Charge }
      amount: { header: Amount }
      freight: BAS
      charges:
        BAS: { code: OF, category: FREIGHT, basis: PER_CONTAINER }
        EBS: { code: EBS, category: SURCHARGE, basis: PER_CONTAINER }
        ETS: { code: ETS, category: SURCHARGE, basis: PER_CONTAINER }
numbers: { decimal: ".", thousands: "," }
tokens: { on request: ON_REQUEST }
equipment: { aliases: { 20DRY: 22G1, 40HDRY: 45G1 } }
`;
  const CAT = { charge_codes: ["OF", "EBS", "ETS"] };
  const run = (rows: CellSpec[][], mapping = MAPPING) => importSheets([{ name: "BAS + Surcharges", rows: [HEAD, ...rows] }], mapping, { catalog: CAT });

  it("rows with one lane, equipment and validity make one line: BAS is the freight, EBS and ETS its surcharges, BAF/LSS included", async () => {
    const r = await run([R("Shanghai", "20DRY", "BAS", "USD", 1450), R("Shanghai", "20DRY", "EBS", "USD", 65), R("Shanghai", "20DRY", "ETS", "EUR", 21),
      R("Shanghai", "40HDRY", "BAS", "USD", 2600), R("Shanghai", "40HDRY", "ETS", "EUR", 42)]);
    expect(codesOf(r)).toEqual([]);
    expect(r.tariffs[0]!.lines.map((l) => [l.equipment, l.charges.map((c) => `${c.code} ${c.rate} ${c.currency}`)])).toEqual([
      ["22G1", ["OF 1450 USD", "EBS 65 USD", "ETS 21 EUR"]], ["45G1", ["OF 2600 USD", "ETS 42 EUR"]],
    ]);
    expect(r.lines.map((p) => [p.included, p.charges])).toEqual([
      [["BAF", "LSS"], { OF: "BAS + Surcharges!J2", EBS: "BAS + Surcharges!J3", ETS: "BAS + Surcharges!J4" }],
      [["BAF", "LSS"], { OF: "BAS + Surcharges!J5", ETS: "BAS + Surcharges!J6" }],
    ]);
    expect(r.reconciliation[0]).toMatchObject({ data_rows: 5, mapped: 5, skipped: 0, rejected: 0, lines: 2, balanced: true });
    expect(r.rows.map((o) => o.status === "MAPPED" && o.lines)).toEqual([["t-long:t1r2"], ["t-long:t1r2"], ["t-long:t1r2"], ["t-long:t1r5"], ["t-long:t1r5"]]);
  });
  it("an undeclared charge, an unknown equipment spelling, a repeated charge and surcharges without their freight row are rejected with the cell", async () => {
    const r = await run([
      R("Shanghai", "20DRY", "BAS", "USD", 1450), R("Shanghai", "20DRY", "PSS", "USD", 300), R("Shanghai", "20DRY", "BAS", "USD", 1500),
      R("Ningbo", "40XX", "BAS", "USD", 2600), R("Singapore", "20DRY", "EBS", "USD", 60),
    ]);
    expect(codesOf(r)).toEqual([
      "INGEST_DUPLICATE_IN_FILE @BAS + Surcharges!J4", "INGEST_UNKNOWN_CHARGE_CODE @BAS + Surcharges!H3",
      "INGEST_UNPARSEABLE_CELL @BAS + Surcharges!C5", "INGEST_UNPARSEABLE_CELL @BAS + Surcharges!H6",
    ]);
    expect(r.rows.map((o) => o.status)).toEqual(["MAPPED", "REJECTED", "REJECTED", "REJECTED", "REJECTED"]);
    expect(r.reconciliation[0]!.balanced).toBe(true);
  });
  it("a lane whose freight or a surcharge is on request is SKIPPED(on_request) on every row of it; a blank freight is not offered", async () => {
    const r = await run([R("Shanghai", "20DRY", "BAS", "USD", 1450), R("Shanghai", "20DRY", "EBS", "USD", "on request"), R("Ningbo", "20DRY", "BAS", "USD", null), R("Ningbo", "20DRY", "EBS", "USD", 60)]);
    expect(r.rows.map((o) => o.status === "SKIPPED" && o.reason)).toEqual(["on_request", "on_request", "not_offered", "not_offered"]);
    expect(r.tariffs).toEqual([]);
  });
  it("an included name the mapping does not declare rejects the row", async () => {
    const r = await run([R("Shanghai", "20DRY", "BAS", "USD", 1450, "BAF, PSS")]);
    expect(codesOf(r)).toEqual(["INGEST_UNPARSEABLE_CELL @BAS + Surcharges!G2"]);
  });
});

describe("an included-charges column on a wide sheet (G11: 'Taxas inclusas' = 'BAF, THC origem')", () => {
  const MAPPING = `
mapping: test/pt
version: 1
match: { file: [xlsx] }
tariff: { id: t-pt, mode: FCL, price_kind: BUY, carrier: { const: Atlântico Sul Lines }, currency: { const: USD },
          validity: { from: { const: "2026-11-25" }, to: { column: valid_to } } }
tables:
  - sheet: Tarifas
    header_rows: [1]
    data: { start_row: 2 }
    ignore_columns: [{ header: Observações, reason: free text }]
    columns: { origin: { header: Origem, parse: place }, destination: { header: Destino, parse: place }, valid_to: { header: Validade, parse: { date: [DMY] } } }
    included: { header: Taxas inclusas, codes: { BAF: BAF, THC origem: THC_O } }
    unpivot:
      columns: { "Frete 20'": 22G1, "Frete 40'HC": 45G1 }
      charge: { code: OF, category: FREIGHT, basis: PER_CONTAINER }
numbers: { decimal: ",", thousands: "." }
tokens: { sob consulta: ON_REQUEST }
places: { aliases: { Santos: BRSSZ } }
`;
  const head = ["Origem", "Destino", "Validade", "Frete 20'", "Frete 40'HC", "Taxas inclusas", "Observações"];
  it("every line of the row records BAF and THC_O as included; a 'sob consulta' cell is on request", async () => {
    const r = await importSheets([{ name: "Tarifas", rows: [head, ["Santos", "Rotterdam", "31/01/2027", "1.150,00", "1.850,00", "BAF, THC origem", null], ["Santos", "Antwerp", "31/01/2027", "sob consulta", null, "BAF", null]] }], MAPPING, { catalog: { charge_codes: ["OF"] } });
    expect(codesOf(r)).toEqual([]);
    expect(r.lines.map((p) => p.included)).toEqual([["BAF", "THC_O"], ["BAF", "THC_O"]]);
    expect(r.rows[1]).toMatchObject({ status: "SKIPPED", reason: "on_request" });
  });
});

describe("a reviewer's row exclusion ('don't import these rates', XEN-UP; G06 'the reviewer drops row 9')", () => {
  it("an excluded row is SKIPPED(excluded_by_reviewer), never read, and the duplicate it caused is gone", async () => {
    const sheets: SheetSpec[] = [{ name: "Rates", rows: [["POL", "POD", "20DC"], ["Hamburg", "Shanghai", 1850], ["Hamburg", "Shanghai", 1900]] }];
    const mapping = `
mapping: test/exclude
version: 1
match: {}
tariff: { id: t-x, mode: FCL, price_kind: BUY, carrier: { const: Northwind Lines }, currency: { const: USD }, validity: { from: { const: "2026-12-01" }, to: { const: "2027-02-28" } } }
tables:
  - sheet: Rates
    header_rows: [1]
    data: { start_row: 2 }
    columns: { origin: { header: POL, parse: place }, destination: { header: POD, parse: place } }
    unpivot: { columns: { 20DC: 22G1 }, charge: { code: OF, category: FREIGHT, basis: PER_CONTAINER } }
numbers: { decimal: ".", thousands: "," }
`;
    const cat = { charge_codes: ["OF"] };
    expect(codesOf(await importSheets(sheets, mapping, { catalog: cat }))).toEqual(["INGEST_DUPLICATE_IN_FILE @Rates!C3"]);
    const r = await importSheets(sheets, mapping, { catalog: cat, excludeRows: [{ sheet: "Rates", row: 3 }] });
    expect(codesOf(r)).toEqual([]);
    expect(r.rows[1]).toEqual({ sheet: "Rates", table: 0, row: 3, status: "SKIPPED", reason: "excluded_by_reviewer" });
    expect(r.tariffs[0]!.lines.map((l) => l.charges[0]!.rate)).toEqual(["1850"]);
  });
});

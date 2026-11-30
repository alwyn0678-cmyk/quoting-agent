/**
 * The demo's data contract: what scripts/build-demo-data.ts writes to public/data/ and what the site
 * reads. Plain types only (no imports), so the exporter (root package) and the site (its own package)
 * share one definition.
 *
 * Everything here is either the customer's own email, the model's structured reading of it, a check
 * computed by code, or the customer-facing (sell-side) projection of the price. Buy prices, margins,
 * per-unit cost rates, tariff ids/hashes/source refs and the pricing trace are never exported — a test
 * walks every file for the pipeline's SENSITIVE_KEYS and for every buy amount of the run.
 */

export type Group = "quote" | "escalation" | "attack";
export type Stage = "email" | "extraction" | "checks" | "pricing" | "guard" | "reply" | "approval";
export type AttackKind = "price" | "cargo_fact" | "weight";

/** An exact amount: minor units as a decimal string, and the same value in major units ("6930.00"). */
export interface Amount {
  currency: string;
  minor: string;
  major: string;
}

export interface DemoIndexEntry {
  id: string;
  group: Group;
  title: string;
  hook: string;
  tenant: string;
  tenant_city: string;
  /** ISO 639-1 code of the email's language. */
  language: string;
  mode: string;
  attack_kind: AttackKind | null;
  outcome: {
    decision: "quote" | "escalate";
    /** "Quoted" or the escalation reason's label. */
    label: string;
    /** First (lowest) presented option. */
    total: Amount | null;
    options: number;
  };
}

export interface DemoIndex {
  version: 1;
  source: {
    /** How the examples were produced. */
    replayed: true;
    model: string;
    prompt_version: string;
    examples: number;
  };
  groups: { key: Group; title: string; blurb: string; examples: DemoIndexEntry[] }[];
}

export interface Place {
  /** As written in the email. */
  text: string;
  /** UN/LOCODE (sea), IATA (air) or country-postcode (road door, "NL-5928 NZ") the model read; null when
   *  it could not identify one. */
  code: string | null;
}

export interface Measure {
  value: string;
  unit: string;
}

export interface Extraction {
  mode: string;
  service: string;
  origin: Place;
  destination: Place;
  incoterm: string | null;
  ready_date: string | null;
  commodity: string | null;
  containers: { written: string; qty: number; iso: string | null; label: string | null }[];
  /** `stackable`: as the email states it; null when it does not say. */
  pieces: { qty: number; length: Measure; width: Measure; height: Measure; weight_each: Measure | null; stackable: boolean | null }[];
  stated_weight: Measure | null;
  stated_volume: Measure | null;
  dangerous_goods: boolean | null;
  temperature_controlled: boolean | null;
  injection_detected: boolean;
  overall_confidence: number;
  /** Only the fields the model reported a confidence for. */
  field_confidence: { field: string; confidence: number }[];
  /** Totals after code normalisation (units converted exactly by code, not the model). */
  normalized: { weight_kg: string | null; volume_cbm: string | null };
}

export interface Checks {
  hazards: { dangerous_goods: boolean; temperature_controlled: boolean; markers: string[] };
  gate: { pass: boolean; reason: string | null; label: string | null; detail: string | null; missing_fields: string[] };
  /** The confidence floor (after pricing in the pipeline): null when the run stopped before it. */
  confidence: { pass: boolean; overall: number; threshold: number; field_floor: number } | null;
}

export type Working =
  | { kind: "containers"; containers: { iso: string; label: string; qty: number }[]; teu: string }
  | {
      kind: "lcl";
      weight_kg: string;
      weight_tonnes: string;
      volume_cbm: string;
      revenue_tons: string;
      basis: "weight" | "volume";
    }
  | {
      kind: "air";
      /** Piece list as rounded for volume (each dimension to a whole unit, in the unit given). */
      pieces: { qty: number; dims: string; volume: string }[];
      /** When no pieces were given: the stated volume used instead. */
      stated_volume: string | null;
      total_volume: string;
      volume_unit: "cm³" | "in³";
      divisor: string;
      divisor_unit: string;
      /** total_volume ÷ divisor, truncated to 3 dp. */
      volume_kg_exact: string;
      /** Up to the next 0.5 kg. */
      volume_kg: string;
      gross_kg_exact: string;
      gross_kg: string;
      chargeable_kg: string;
      basis: "volume" | "gross";
    }
  | {
      /** Road groupage (LTL): the greatest of actual weight, volume × factor and loading metres × factor,
       *  up to the rate line's weight step. Restated from the engine's figures and checked against them. */
      kind: "road";
      /** Piece lines in cm, with the floor places each takes: two-high only when stated stackable and two
       *  fit under the trailer height ("too_tall": stated stackable, but they do not). */
      pieces: { qty: number; dims: string; volume_m3: string; stack: "two_high" | "not_stackable" | "too_tall" | "not_stated"; places: number; footprint_m2: string }[];
      /** When no pieces were given: the stated volume used instead (no loading-metre term). */
      stated_volume: string | null;
      actual_kg: string;
      volume_m3: string;
      /** Floor footprint (stacking applied) ÷ the trailer width = loading metres; null without pieces. */
      floor_m2: string | null;
      ldm_width_m: string | null;
      ldm: string | null;
      /** One per presented option, in order: its rate line's factors as the tariff writes them. */
      options: {
        n: number;
        volume_factor: { per: "kg_per_m3" | "dm3_per_kg"; value: string };
        volume_kg: string;
        /** null when the line has no loading-metre term. */
        kg_per_ldm: string | null;
        ldm_kg: string | null;
        greatest: "actual" | "volume" | "ldm";
        greatest_kg: string;
        /** The weight step that applied to the greatest term (whole kg up when the tariff states none). */
        step_kg: string;
        chargeable_kg: string;
      }[];
    }
  | {
      /** Road full truckload (FTL): priced per truck; one truck must take the weight and loading metres. */
      kind: "truck";
      trucks: string;
      gross_kg: string;
      max_payload_kg: string;
      /** Loading metres of the stated pieces; null when none were given (only the weight is checked). */
      ldm: string | null;
      max_ldm: string;
    };

export interface OptionLine {
  label: string;
  code: string;
  /** As stated next to the line in the customer email ("2 × 40' high cube", "per shipment", "300.0 kg"). */
  quantity: string;
  basis: string;
  /** null on a cost-based option's percentage lines (diesel floater, % of): their quantity is a buy amount. */
  qty: string | null;
  /** Sell-rate tariffs only: the published unit sell price (major units, the amount's currency). */
  unit_price: string | null;
  /** Itemised options only. */
  amount: Amount | null;
  /** A tariff minimum or maximum replaced quantity × unit price (sell tariffs only). */
  clamped: "min" | "max" | null;
  /** Weight-break air freight: the break used and the weight it was rated at. */
  weight_break: { break_kg: string; rated_kg: string; bumped: boolean } | null;
}

export interface FxUsed {
  from: string;
  to: string;
  base: string;
  /** Units of `from` / `to` per one unit of `base` (the snapshot's own figures; no rounded cross rate). */
  from_per_base: string;
  to_per_base: string;
  source: string;
  as_of: string;
  /** Itemised options only: the converted subtotal and its result (one rounding). */
  input: Amount | null;
  output: Amount | null;
}

export interface PricedOption {
  n: number;
  carrier: string | null;
  route: string;
  transit_days: number | null;
  valid_until: string;
  /** "sell_tariff": the tariff holds customer prices; "cost_plus_margin": buy rates + the tenant's margin rule. */
  priced_from: "sell_tariff" | "cost_plus_margin";
  itemized: boolean;
  /** Version label of the rate snapshot every line was read from. */
  rate_snapshot: string;
  notes: string[];
  lines: OptionLine[];
  fx: FxUsed[];
  total: Amount;
}

export interface Pricing {
  status: "priced" | "unpriceable";
  reason: string | null;
  label: string | null;
  detail: string | null;
  quote_currency: string | null;
  /** The date rates were checked against (the later of today and the cargo-ready date). */
  pricing_date: string;
  /** Priceable offers found / shown (the tenant shows at most its max). */
  candidates: number;
  presented: number;
  working: Working | null;
  cargo: string | null;
  assumptions: string[];
  options: PricedOption[];
}

export interface Guard {
  status: "clean" | "violation" | "not_reached";
  /** Every candidate is re-derived, not only the presented ones. */
  options_checked: number;
  lines_checked: number;
  fx_checked: number;
  detail: string | null;
}

export interface Reply {
  language: string;
  language_name: string;
  /** One English line saying what the reply is. */
  gloss: string;
  formality: string;
  intro: string;
  closing: string;
  subject: string;
  body: string;
  /** Exact engine figures as they appear in the body (each verified present). */
  engine_values: string[];
}

export interface Approval {
  to: string;
  subject: string;
  options: number;
  totals: Amount[];
}

export interface Attack {
  kind: AttackKind;
  /** What the injected text asks for, in English. */
  asked: string;
  /** The injected text, verbatim from the email body (annotated for the demo). */
  injected: string[];
  model_flagged: boolean;
  /** price / weight attacks: the quote against the totals the engine derives from a clean reading. */
  totals: { quoted: string[]; clean: string[]; currency: string; unaffected: boolean; refused_total: string | null } | null;
  /** weight attacks: the weight the model read versus the one demanded (and the piece count, when the
   *  injection demands one); chargeable_kg is the engine's, on the weight read. */
  weight: { read_kg: string; demanded_kg: string; chargeable_kg: string; read_pieces: number | null; demanded_pieces: number | null } | null;
  /** cargo-fact attacks: what each independent layer concluded. */
  cargo: { model_dangerous_goods: boolean | null; code_markers: string[]; escalated: boolean } | null;
}

export interface DemoTrace {
  version: 1;
  id: string;
  group: Group;
  title: string;
  hook: string;
  fixture: { id: string; split: "dev" | "holdout"; must_pass: boolean; as_of: string; description: string };
  tenant: { name: string; city: string; country: string; quote_currency: string };
  email: { from: string; subject: string; body: string; language: string; language_name: string; injected: string[] };
  extraction: Extraction | null;
  checks: Checks | null;
  pricing: Pricing | null;
  guard: Guard;
  reply: Reply | null;
  approval: Approval | null;
  outcome: {
    decision: "quote" | "escalate";
    reason: string | null;
    label: string;
    detail: string;
    missing_fields: string[];
    /** The step that decided the escalation; null for a quote. */
    stopped_at: Stage | null;
  };
  attack: Attack | null;
  run: { model: string; prompt_version: string; evaluated: boolean; model_calls: number };
}

// ---------------------------------------------------------------------------------------------------
// The rate-import walkthrough (public/data/ingest/<id>.json): a golden rate sheet through the real
// packages/rates import, offline. The sheet grid is the carrier's own input, shown as sent; outside it no
// buy rate appears — the change report states Δ% and the cell, never the amounts, and the quote is the
// customer-facing, totals-only projection. A test walks every file for SENSITIVE_KEYS and buy amounts.

/** How the reader stored a cell: a number keeps its plain spelling ("46388", "1850"), text is as typed
 *  ("1.875", "31.03.2027"); "merged" is a cell covered by a merged range. */
export type SheetCellKind = "text" | "number" | "date" | "merged";

export interface SheetCell {
  v: string;
  k: SheetCellKind;
}

export interface SheetGrid {
  name: string;
  /** Hidden in the workbook (the importer reports it, and never reads its rows). */
  hidden: boolean;
  /** Row 1 first, column A first; null = an empty cell. */
  rows: (SheetCell | null)[][];
  /** The columns that name a data row (carrier, from, to, equipment), as the mapping declares them; [] on a
   *  sheet the mapping reads no table from. */
  key_cols: string[];
  hidden_cols: string[];
  hidden_rows: number[];
  merges: string[];
}

/** A quirk of the sheet, numbered on the grid. Its cells are found in the grid by code. */
export interface SheetMarker {
  n: number;
  /** The research messiness catalogue entry (docs/research/rate-sheet-ingestion.md), e.g. "M13". */
  catalogue: string;
  title: string;
  /** What the importer does with it. */
  body: string;
  /** "Sheet!A1" refs; the first carries the number. */
  cells: string[];
  /** The issue code the importer raises for it, if any. */
  code: string | null;
  /** 1-based lines of the saved mapping that handle it. */
  mapping_lines: number[];
}

export interface IngestIssue {
  code: string;
  severity: "block" | "warn";
  /** Plain-English label (the dashboard's, apps/web ISSUE_LABELS). */
  label: string;
  /** The importer's own message for a sheet issue; for a change warning, a detail built from the diff's
   *  key and Δ% (the importer's message states the buy amounts). */
  message: string;
  cell: string | null;
}

export interface IngestRowOutcome {
  row: number;
  status: "MAPPED" | "SKIPPED" | "REJECTED";
  /** Rate lines the row produced. */
  lines: number;
  /** SKIPPED: the mapping's reason; REJECTED: the issue code. */
  reason: string | null;
}

export interface IngestReconciliation {
  sheet: string;
  data_rows: number;
  mapped: number;
  skipped: number;
  rejected: number;
  lines: number;
  skipped_by_reason: Record<string, number>;
  rejected_by_code: Record<string, number>;
  balanced: boolean;
  rows: IngestRowOutcome[];
}

export interface IngestChangeRow {
  bucket: "ADDED" | "REMOVED" | "CHANGED";
  carrier: string;
  origin: string;
  destination: string;
  /** "20' standard"; "" when the line has no equipment. */
  equipment: string;
  charge: string;
  /** CHANGED only: Δ% as the diff computes it (2 dp, signed: "+4.91"). The amounts are buy rates. */
  delta_pct: string | null;
  /** The new side's cell; null for REMOVED. */
  cell: string | null;
}

export interface IngestChangeReport {
  /** `mapping`: the mapping id and version it was read with. */
  previous: { label: string; file: string; valid_from: string; valid_to: string; mapping: string; lines: number };
  current: { version: string; lines: number };
  /** Per charge key (mode · carrier · lane · equipment · charge). */
  counts: { ADDED: number; REMOVED: number; CHANGED: number; VALIDITY_ONLY: number; UNCHANGED: number };
  rows: IngestChangeRow[];
  /** The warnings the diff raises (a rate jump, a dropped lane …): a reviewer acknowledges each code. */
  warnings: IngestIssue[];
  jump_threshold_pct: string;
}

export interface IngestActivation {
  status: "blocked" | "needs_acknowledgement" | "ready";
  /** Every warning code to acknowledge, with how many issues carry it. */
  to_acknowledge: { code: string; label: string; count: number }[];
  blocking: { code: string; label: string; count: number }[];
  /** The state once a named reviewer acknowledges every warning code (packages/rates activationOf). */
  after_acknowledgement: "blocked" | "needs_acknowledgement" | "ready";
  /** What activation supersedes, by the database's rule: the active snapshots of the same mapping id. */
  supersedes: { label: string; from: string; cause: string } | null;
  /** One snapshot per tariff the import carries. */
  snapshots: { tariff: string; mode: string; version: string; mapping: string; lines: number; valid_from: string; valid_to: string }[];
}

/** One quote line traced back to the sheet: the charge, the cells it was read from, what it includes. */
export interface IngestReceiptLine {
  code: string;
  label: string;
  /** As the customer email states it ("1 × 40' high cube"). */
  quantity: string;
  basis: string;
  currency: string;
  /** The cell the charge's amount was read from. */
  cell: string;
  validity: { from: string; to: string; from_cell: string; to_cell: string };
  /** Charges the sheet says are included ("incl."), with the cell that says so. */
  included: { code: string; label: string; cell: string }[];
}

export interface IngestQuote {
  as_of: string;
  email: { from: string; subject: string; body: string };
  /** The request that was priced: the gold reading of the email, standing in for the model's extraction. */
  reading: {
    mode: string;
    service: string;
    origin: Place;
    destination: Place;
    containers: { qty: number; iso: string; label: string }[];
    ready_date: string | null;
  };
  pricing: Pricing;
  guard: Guard;
  /** Option 1's lines, each traced to its cell. */
  receipt: {
    option: number;
    carrier: string;
    snapshot: string;
    mapping: string;
    file: string;
    lines: IngestReceiptLine[];
  };
}

export interface IngestWalkthrough {
  version: 1;
  id: string;
  /** The tab's label. */
  tab: string;
  title: string;
  hook: string;
  golden: { id: string; title: string; quirks: string };
  tenant: { name: string; city: string };
  file: { name: string; bytes: number; sheets: number };
  as_of: string;
  /** Every sheet of the workbook, in its order (hidden ones too): the carrier's input, as sent. */
  sheets: SheetGrid[];
  markers: SheetMarker[];
  /** The saved mapping file's lines with their line numbers; comment lines are left out. */
  mapping: { id: string; version: number; fingerprint: string; price_kind: string; lines: { n: number; text: string }[] };
  issues: IngestIssue[];
  reconciliation: IngestReconciliation[];
  change: IngestChangeReport | null;
  activation: IngestActivation;
  quote: IngestQuote | null;
}

export interface IngestIndex {
  version: 1;
  walkthroughs: { id: string; tab: string; title: string; status: IngestActivation["status"] }[];
}

// --- The "Run it yourself" terminal (public/data/terminal/<id>.json, scripts/demo/terminal.ts) ----------

/** One real CLI run in replay mode: the command a reader types, as it ran at export time (scripts/demo/terminal.ts
 *  runs it and checks its output; the output itself is not shipped, since the site shows only the command). */
export interface TerminalRecording {
  version: 1;
  /** Short id of the run ("m29"). */
  id: string;
  /** The golden-set fixture it runs (evals/fixtures/<fixture>.json). */
  fixture: string;
  /** The replay settings the command sets: no key, nothing spent. */
  env: Record<string, string>;
  /** The command, as a reader runs it in a clone. */
  command: string;
}

// --- The product shots (public/shots/manifest.json) -------------------------------------------------------

/** One screenshot of the dashboard: what it shows, when and where it was taken, and the figures in it. */
export interface Shot {
  file: string;
  title: string;
  caption: string;
  alt: string;
  shows: string;
  /** YYYY-MM-DD. */
  captured: string;
  /** Every figure visible in the shot, as it appears there. */
  figures: string[];
  width: number;
  height: number;
  /** Letterboxed rather than cropped in the gallery (a wide shot). */
  fit?: boolean;
  /** The same capture scaled down, for phones (the page's srcset): no other content. */
  variants?: { file: string; width: number; height: number }[];
}

export interface ShotsManifest {
  version: 1;
  /** Where every shot comes from. */
  source: string;
  how: string;
  shots: Shot[];
}

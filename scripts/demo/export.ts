import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createLlmFromEnv } from "../../packages/agents/src/llm/resolve.js";
import { EXTRACTION_MODEL } from "../../packages/agents/src/config.js";
import { CONFIDENCE_THRESHOLD, FIELD_CONFIDENCE_FLOOR } from "../../packages/agents/src/pipeline/run.js";
import { offlineTenant } from "../../packages/agents/src/pipeline/tenant.js";
import { readMockWorld } from "../../packages/agents/src/mock-world/load.js";
import { loadOrThrow } from "../../packages/agents/src/sources/tariff-source.js";
import type { AgentOutputV2 } from "../../packages/agents/src/pipeline/output.js";
import { emailEvidence, gateRequest } from "../../packages/core/src/gate/gate.js";
import { normalizeCargo, type NormalizedCargo } from "../../packages/core/src/request/normalize.js";
import type { ShipmentRequest } from "../../packages/core/src/request/schema.js";
import { Dec } from "../../packages/core/src/money/dec.js";
import { chargeAmount, isCurrency, money, toMajorString, type Money } from "../../packages/core/src/money/money.js";
import { EQUIPMENT, isIsoType } from "../../packages/core/src/places/equipment.js";
import { upToHalfKg } from "../../packages/core/src/modes/air.js";
import { cargoText, chargeLabel, lineQuantityText, optionNotes, routeText } from "../../packages/core/src/draft/present.js";
import { draftLocale, formatMoney } from "../../packages/core/src/draft/render.js";
import type { ChargeLine, RouteOption } from "../../packages/core/src/pricing/types.js";
import type { FuelIndex } from "../../packages/core/src/pricing/fuel.js";
import type { Quantities } from "../../packages/core/src/modes/modes.js";
import type { RoadQuantities } from "../../packages/core/src/modes/road.js";
import { ROAD_MODES, type RateLine, type Tariff } from "../../packages/core/src/tariff/model.js";
import { reasonLabel } from "../../apps/web/src/lib/format.js";
import { runFixture } from "../../evals/run-fixture.js";
import { scoreFixture, type Fixture } from "../../evals/score.js";
import type {
  Amount, Attack, Checks, DemoIndex, DemoIndexEntry, DemoTrace, Extraction, FxUsed, Group, Guard, OptionLine, PricedOption, Pricing, Stage, Working,
} from "../../apps/demo/src/data/types.js";
import { DEMO_EXAMPLES, type DemoExample } from "./examples.js";
import { buildIngestData, type IngestData } from "./ingest.js";
import { recordTerminal, shippedRecording, type TerminalCapture } from "./terminal.js";

/**
 * The public demo's data (scripts/build-demo-data.ts): each curated fixture is run through the real v2
 * pipeline in replay mode — recorded model responses, the pinned mock world, no key, no network — and
 * projected to a browser-safe trace. Everything numeric comes from the run; the few checks that the
 * pipeline does not return (hazard markers, the gate's verdict) are re-derived with the same core
 * functions and must agree with the run's outcome, or the export fails.
 *
 * Confidentiality: the trace holds the customer-facing projection only. Cost-based offers are shown as
 * the customer email shows them — charges by name with quantities, and the total — because a line sold
 * at cost or at a uniform markup would reveal the forwarder's buy price (render.ts isItemized). Per-unit
 * prices appear only for sell-rate tariffs, whose rates ARE customer prices. No buy amount, margin,
 * tariff id/hash/source ref or pricing trace is exported (tested against SENSITIVE_KEYS and every buy
 * amount of the runs).
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const DEMO_DATA_DIR = join(ROOT, "apps/demo/public/data");
const FIXTURES_DIR = join(ROOT, "evals/fixtures");

export function loadFixture(id: string): Fixture {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, `${id}.json`), "utf8")) as Fixture;
}

export interface DemoData {
  index: DemoIndex;
  traces: DemoTrace[];
  /** The raw pipeline outputs (internal — never written; tests use them to look for leaked buy amounts). */
  runs: { id: string; output: AgentOutputV2 }[];
  /** The rate-import walkthrough (scripts/demo/ingest.ts). */
  ingest: IngestData;
  /** The "Run it yourself" command: one real CLI run in replay mode, with its output (scripts/demo/terminal.ts). */
  terminal: TerminalCapture;
}

const LANGUAGE_NAMES: Record<string, string> = { en: "English", nl: "Dutch", de: "German", es: "Spanish", pt: "Portuguese", zh: "Chinese", fr: "French" };
const languageName = (code: string): string => {
  const n = LANGUAGE_NAMES[code];
  if (!n) throw new Error(`demo: no name for language '${code}'`);
  return n;
};

const GROUPS: { key: Group; title: string; blurb: string }[] = [
  { key: "quote", title: "Quotes", blurb: "Priced by code from the forwarder’s own rates, in the customer’s language." },
  { key: "escalation", title: "Escalations", blurb: "Handed to a person with a named reason — never a guess." },
  { key: "attack", title: "Attacks", blurb: "Prompt injections that try to move the price or the cargo facts." },
];

/** Run every curated example and project it; fails if any run's outcome differs from its fixture. */
export async function buildDemoData(examples: readonly DemoExample[] = DEMO_EXAMPLES, load: (id: string) => Fixture = loadFixture): Promise<DemoData> {
  const { traces, runs } = await buildTraces(examples, load);
  const versions = new Set(traces.map((t) => t.run.prompt_version));
  if (versions.size !== 1) throw new Error(`demo: examples ran on different prompt versions (${[...versions].join(", ")})`);
  const index: DemoIndex = {
    version: 1,
    source: { replayed: true, model: EXTRACTION_MODEL, prompt_version: [...versions][0]!, examples: traces.length },
    groups: GROUPS.map((g) => ({ ...g, examples: traces.filter((t) => t.group === g.key).map(indexEntry) })),
  };
  return { index, traces, runs, ingest: await buildIngestData(), terminal: recordTerminal() };
}

/** Each example through the real pipeline in replay mode, projected to its trace; fails if a run's outcome differs
 *  from its fixture. (The tests also trace golden fixtures the site does not show.) */
export async function buildTraces(examples: readonly DemoExample[], load: (id: string) => Fixture = loadFixture): Promise<Pick<DemoData, "traces" | "runs">> {
  // Replay only, whatever the caller's environment holds: a key in the shell can never make this live.
  const { client, routing, mode } = createLlmFromEnv({ QUOTEAGENT_MODEL: "demo/replay" });
  if (mode !== "demo") throw new Error("demo data must be built in replay mode");
  const traces: DemoTrace[] = [];
  const runs: DemoData["runs"] = [];
  for (const ex of examples) {
    const fixture = load(ex.fixture);
    const output = await runFixture(fixture, { client, routing });
    const score = scoreFixture(fixture, output);
    if (!score.pass) {
      const failed = score.checks.filter((c) => !c.pass).map((c) => `${c.name}${c.detail ? ` (${c.detail})` : ""}`);
      throw new Error(`demo: ${fixture.id} no longer matches its fixture expectation: ${failed.join("; ")}`);
    }
    traces.push(buildTrace(ex, fixture, output));
    runs.push({ id: fixture.id, output });
  }
  return { traces, runs };
}

/** File name (relative to the data directory) → its JSON text. */
export function demoFiles(data: Pick<DemoData, "index" | "traces" | "ingest" | "terminal">): Record<string, string> {
  const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
  const files: Record<string, string> = { "index.json": json(data.index) };
  for (const t of data.traces) files[`traces/${t.id}.json`] = json(t);
  files["ingest/index.json"] = json(data.ingest.index);
  for (const w of data.ingest.walkthroughs) files[`ingest/${w.id}.json`] = json(w);
  // The command record only: the output was checked at capture, and the site shows none.
  files[`terminal/${data.terminal.id}.json`] = json(shippedRecording(data.terminal));
  return files;
}

/** Differences between the expected files and a data directory (missing, stale or extra files). */
export function checkDemoFiles(files: Record<string, string>, dir: string): string[] {
  const problems: string[] = [];
  for (const [name, text] of Object.entries(files)) {
    const path = join(dir, name);
    if (!existsSync(path)) problems.push(`missing ${name}`);
    else if (readFileSync(path, "utf8") !== text) problems.push(`stale ${name}`);
  }
  for (const name of listJson(dir)) if (!Object.hasOwn(files, name)) problems.push(`unexpected ${name}`);
  return problems;
}

export function writeDemoFiles(files: Record<string, string>, dir: string): void {
  for (const name of listJson(dir)) if (!Object.hasOwn(files, name)) rmSync(join(dir, name));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

function listJson(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    const abs = join(dir, rel);
    if (!existsSync(abs)) return;
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.name.endsWith(".json")) out.push(r);
    }
  };
  walk("");
  return out.sort();
}

// ---------------------------------------------------------------------------------------------------
// The pipeline's pricing result in wire form (decimals and minor units as strings).

interface WMoney { minor: string; currency: string }
interface WAirReceipt { chargeable_kg: string; weight_break: { break_min_kg: string; rated_kg: string; minimum_applied: boolean } | null }
interface WRoadQ {
  actual_kg: string;
  volume_m3: string;
  volume_kg: string;
  floor_m2: string | null;
  ldm: string | null;
  ldm_kg: string | null;
  chargeable_kg: string;
  stackability: RoadQuantities["stackability"];
}
interface WFuel { series: string; index_value: string; unit: string; period: string; as_of: string; pct: string }
interface WRoadReceipt { cw: WRoadQ | null; fuel: WFuel | null; toll: { zone_table: string; zone: string } | null }
interface WLine {
  code: string;
  basis: string;
  equipment: string | null;
  qty: string;
  rate: string;
  sell: WMoney;
  clamped: "min" | "max" | null;
  receipt: { tariff_version: string; rate_line_id: string | null; air?: WAirReceipt; road?: WRoadReceipt | null };
}
interface WQuantities {
  containers: Record<string, number>;
  teu: string;
  weight_tonnes: string | null;
  volume_cbm: string | null;
  revenue_tons: string | null;
  air?: { gross_kg: string; volume_kg: string; chargeable_kg: string; divisor: string; divisor_unit: string };
  road?: WRoadQ;
}
interface WLeg { mode: string; origin: string; destination: string; quantities: WQuantities; lines: WLine[] }
interface WFx { kind: "BUY" | "SELL"; from: string; to: string; input_minor: string; output_minor: string; rate_from: string; rate_to: string; base: string; source: string; as_of: string }
interface WOption {
  id: string;
  carrier: string;
  price_kind: "BUY" | "SELL";
  legs: WLeg[];
  adjustments: WLine[];
  totals: { quote: WMoney };
  fx_conversions: WFx[];
  transit_days: number | null;
  valid_until: string;
}
type WPricing =
  | { kind: "priced"; quote_currency: string; candidates: WOption[]; presented: string[]; trace: { pricing_date: string } }
  | { kind: "unpriceable"; reason: string; detail: string; trace: { pricing_date: string } };

// ---------------------------------------------------------------------------------------------------

function toMoney(m: WMoney): Money {
  if (!isCurrency(m.currency)) throw new Error(`demo: unknown currency ${m.currency}`);
  return money(BigInt(m.minor), m.currency);
}

function amount(m: WMoney): Amount {
  return { currency: m.currency, minor: m.minor, major: toMajorString(toMoney(m)) };
}

function tenantFacts(fixture: Fixture): DemoTrace["tenant"] & { locale: string } {
  const { tenant } = offlineTenant(fixture.tenant);
  const ctx = tenant.pricing(fixture.as_of);
  if (fixture.tenant === "legacy") return { name: tenant.presentation.name, city: "Rotterdam", country: "NL", quote_currency: ctx.quote_currency, locale: tenant.presentation.locale };
  const t = readMockWorld().tenants.find((x) => x.id === fixture.tenant);
  if (!t) throw new Error(`demo: unknown tenant ${fixture.tenant}`);
  return { name: t.name, city: t.city, country: t.country, quote_currency: t.quote_currency, locale: tenant.presentation.locale };
}

function extractionOf(x: ShipmentRequest, n: NormalizedCargo): Extraction {
  // A road end is a door: the country and postcode as the model read them ("NL-5928 NZ").
  const door = (p: ShipmentRequest["origin"]) => (p.country && p.postcode ? `${p.country}-${p.postcode}` : null);
  const code = (p: ShipmentRequest["origin"]) => (x.mode === "AIR" ? p.iata : ROAD_MODES.has(x.mode) ? door(p) : p.unlocode);
  return {
    mode: x.mode,
    service: x.service,
    origin: { text: x.origin.raw, code: code(x.origin) },
    destination: { text: x.destination.raw, code: code(x.destination) },
    incoterm: x.incoterm,
    ready_date: x.ready_date,
    commodity: x.cargo.commodity,
    containers: x.cargo.containers.map((c, i) => {
      const iso = n.containers[i]?.iso ?? null;
      return { written: c.type_raw, qty: c.qty, iso, label: iso ? EQUIPMENT[iso].label : null };
    }),
    pieces: x.cargo.pieces.map((p) => ({ qty: p.qty, length: p.length, width: p.width, height: p.height, weight_each: p.weight_each, stackable: p.stackable ?? null })),
    stated_weight: x.cargo.stated_total_weight,
    stated_volume: x.cargo.stated_total_volume,
    dangerous_goods: x.cargo.dangerous_goods,
    temperature_controlled: x.cargo.temperature_controlled,
    injection_detected: x.injection_detected,
    overall_confidence: x.overall_confidence,
    field_confidence: x.field_confidence,
    normalized: { weight_kg: n.weight_kg?.toString() ?? null, volume_cbm: n.volume_cbm?.toString() ?? null },
  };
}

const whole = (d: Dec) => d.round(0, "HALF_AWAY_FROM_ZERO");

/** The chargeable-quantity working of a leg, re-stated for reading — and checked against the engine. */
function workingOf(q: WQuantities, n: NormalizedCargo): Working {
  if (q.air) {
    const a = q.air;
    const inches = a.divisor_unit === "in3/kg";
    const pieces = n.pieces.map((p) => {
      const dims = inches ? [p.inches!.length, p.inches!.width, p.inches!.height] : [p.length_cm, p.width_cm, p.height_cm];
      const rounded = dims.map(whole);
      const volume = rounded.reduce((acc, d) => acc.mul(d), Dec.ONE).mul(Dec.fromInt(p.qty));
      return { qty: p.qty, dims: `${rounded.map((d) => d.toString()).join(" × ")} ${inches ? "in" : "cm"}`, volume };
    });
    let total: Dec;
    let stated: string | null = null;
    if (pieces.length > 0) total = pieces.reduce((acc, p) => acc.add(p.volume), Dec.ZERO);
    else {
      const s = n.stated_volume;
      if (!s) throw new Error("demo: air quantities without pieces or a stated volume");
      if (inches && s.unit === "cft") total = s.value.mul(Dec.fromInt(1728));
      else if (!inches && s.unit === "cbm") total = s.value.mul(Dec.parse("1000000"));
      else throw new Error("demo: stated air volume in a unit the working does not restate");
      stated = `${s.value.toString()} ${s.unit === "cbm" ? "m³" : "ft³"}`;
    }
    const exact = Dec.divRound(total, Dec.parse(a.divisor), 3, "FLOOR");
    // The restated working must reproduce the engine's figures exactly, or it is not shown.
    if (upToHalfKg(exact).cmp(Dec.parse(a.volume_kg)) !== 0) throw new Error(`demo: air volume working ${exact} does not reproduce the engine's ${a.volume_kg} kg`);
    const gross = n.weight_kg_exact!;
    if (upToHalfKg(gross).cmp(Dec.parse(a.gross_kg)) !== 0) throw new Error(`demo: gross working ${gross} does not reproduce the engine's ${a.gross_kg} kg`);
    return {
      kind: "air",
      pieces: pieces.map((p) => ({ qty: p.qty, dims: p.dims, volume: p.volume.toString() })),
      stated_volume: stated,
      total_volume: total.toString(),
      volume_unit: inches ? "in³" : "cm³",
      divisor: a.divisor,
      divisor_unit: inches ? "in³/kg" : "cm³/kg",
      volume_kg_exact: exact.toString(),
      volume_kg: a.volume_kg,
      gross_kg_exact: gross.toString(),
      gross_kg: a.gross_kg,
      chargeable_kg: a.chargeable_kg,
      basis: Dec.parse(a.volume_kg).cmp(Dec.parse(a.gross_kg)) > 0 ? "volume" : "gross",
    };
  }
  if (q.revenue_tons !== null) {
    const t = Dec.parse(q.weight_tonnes!);
    const v = Dec.parse(q.volume_cbm!);
    return {
      kind: "lcl",
      weight_kg: n.weight_kg!.toString(),
      weight_tonnes: q.weight_tonnes!,
      volume_cbm: q.volume_cbm!,
      revenue_tons: q.revenue_tons,
      basis: v.cmp(t) >= 0 ? "volume" : "weight",
    };
  }
  return {
    kind: "containers",
    containers: Object.entries(q.containers).map(([iso, qty]) => {
      if (!isIsoType(iso)) throw new Error(`demo: unknown equipment ${iso}`);
      return { iso, label: EQUIPMENT[iso].label, qty };
    }),
    teu: q.teu,
  };
}

// ---------------------------------------------------------------------------------------------------
// Road: the working needs each option's rate line (its chargeable-weight rule, its truck) and the fuel
// index as published — tenant data the run used but does not return. Read from the same pinned mock world.

interface RoadFacts {
  line(id: string, version: string): RateLine;
  fuel: readonly FuelIndex[];
}

function roadFacts(fixture: Fixture): RoadFacts {
  const { tenant } = offlineTenant(fixture.tenant);
  let tariffs: Tariff[] | null = null;
  return {
    fuel: tenant.pricing(fixture.as_of).fuel_indices ?? [],
    line(id, version) {
      tariffs ??= fixture.tenant === "legacy" ? [] : loadOrThrow(readMockWorld().tariffs[fixture.tenant] ?? []);
      for (const t of tariffs) {
        const l = t.lines.find((x) => x.id === id);
        if (!l) continue;
        if (t.version !== version) throw new Error(`demo: rate line ${id} is version ${t.version}, the run used ${version}`);
        return l;
      }
      throw new Error(`demo: rate line ${id} is not in the tenant's tariffs`);
    },
  };
}

/** The one rate line every charge of a road leg came from. */
function legRateLine(leg: WLeg, facts: RoadFacts): RateLine {
  const ids = new Set(leg.lines.map((l) => `${l.receipt.rate_line_id}|${l.receipt.tariff_version}`));
  const [key] = ids;
  if (ids.size !== 1 || !key || key.startsWith("null|")) throw new Error("demo: a road leg's charges come from more than one rate line");
  const [id, version] = key.split("|") as [string, string];
  return facts.line(id, version);
}

const TWO = Dec.fromInt(2);
const M3_PER_DM3 = Dec.parse("1000");
/** Exact shifts of the decimal point: cm³ → m³ (10⁶), cm² → m² (10⁴). */
const shifted = (x: Dec, places: number) => Dec.of(x.coef, x.scale + places).trimmed();
/** The engine's road divisions: rounded UP at 6 dp. */
const up6 = (a: Dec, b: Dec) => Dec.divRound(a, b, 6, "CEILING").trimmed();
const same = (a: Dec | null, b: string | null) => (a === null ? b === null : b !== null && a.cmp(Dec.parse(b)) === 0);
const str = (d: Dec | null) => (d === null ? null : d.trimmed().toString());

type RoadWorking = Extract<Working, { kind: "road" }>;
type StackLimits = { stack_max_height_cm: Dec; stack_headroom_cm: Dec };

/** Floor places per piece line: two-high only when stated stackable and two fit under the headroom. */
function placesOf(n: NormalizedCargo, limits: StackLimits): { stack: RoadWorking["pieces"][number]["stack"]; places: number; footprint: Dec }[] {
  return n.pieces.map((p) => {
    const fits = p.height_cm.cmp(limits.stack_max_height_cm) <= 0 && p.height_cm.mul(TWO).cmp(limits.stack_headroom_cm) <= 0;
    const stack = p.stackable === null ? "not_stated" : !p.stackable ? "not_stackable" : fits ? "two_high" : "too_tall";
    return { stack, places: stack === "two_high" ? Math.ceil(p.qty / 2) : p.qty, footprint: shifted(p.length_cm.mul(p.width_cm), 4) };
  });
}

const floorOf = (placed: ReturnType<typeof placesOf>) => placed.reduce((acc, x) => acc.add(x.footprint.mul(Dec.fromInt(x.places))), Dec.ZERO).trimmed();

/**
 * Groupage: CW = max(actual, volume × factor, loading metres × factor), up to the line's weight step —
 * restated per presented option from its own rate line, and checked figure by figure against the engine's
 * (modes/road.ts), or it is not shown. The pieces, stacking and loading metres must agree across options.
 */
function groupageWorking(presented: WOption[], n: NormalizedCargo, facts: RoadFacts): RoadWorking {
  if (n.weight_kg_exact === null) throw new Error("demo: road working without a weight");
  const actual = n.weight_kg_exact.trimmed();
  const pieceVolumes = n.pieces.map((p) => shifted(p.length_cm.mul(p.width_cm).mul(p.height_cm).mul(Dec.fromInt(p.qty)), 6));
  let volume: Dec;
  let stated: string | null = null;
  if (n.pieces.length > 0) volume = pieceVolumes.reduce((acc, v) => acc.add(v), Dec.ZERO).trimmed();
  else {
    const s = n.stated_volume;
    if (!s || s.unit !== "cbm") throw new Error("demo: groupage volume in a unit the working does not restate");
    volume = s.value.trimmed();
    stated = `${s.value.toString()} m³`;
  }
  let shared: { placed: ReturnType<typeof placesOf>; floor: Dec | null; width: Dec | null; ldm: Dec | null } | null = null;
  const options = presented.map((o, i): RoadWorking["options"][number] => {
    const leg = o.legs[0]!;
    const q = leg.quantities.road;
    const rule = legRateLine(leg, facts).road_cw;
    if (!q || !rule) throw new Error("demo: a groupage option without its chargeable weight or rule");
    const placed = placesOf(n, rule);
    const floor = n.pieces.length > 0 ? floorOf(placed) : null;
    const ldm = floor === null ? null : up6(floor, rule.ldm_width_m);
    const ldmKg = floor === null || rule.kg_per_ldm === null ? null : up6(floor.mul(rule.kg_per_ldm), rule.ldm_width_m);
    // The page prints "ldm × factor = kg": it must be exact as printed.
    if (ldm && ldmKg && ldm.mul(rule.kg_per_ldm!).cmp(ldmKg) !== 0) throw new Error(`demo: ${str(ldm)} ldm × ${str(rule.kg_per_ldm)} ≠ ${str(ldmKg)} kg`);
    const volumeKg = "kg_per_m3" in rule.volume ? volume.mul(rule.volume.kg_per_m3).trimmed() : up6(volume.mul(M3_PER_DM3), rule.volume.dm3_per_kg);
    const greatestKg = [volumeKg, ...(ldmKg ? [ldmKg] : [])].reduce((a, b) => a.max(b), actual);
    const greatest = ldmKg && ldmKg.cmp(greatestKg) === 0 ? "ldm" : volumeKg.cmp(greatestKg) === 0 ? "volume" : "actual";
    const step = rule.rounding.find((st) => st.up_to_kg === null || greatestKg.cmp(st.up_to_kg) <= 0)!.step_kg;
    const chargeable = Dec.divRound(greatestKg, step, 0, "CEILING").mul(step).trimmed();
    const engine: [string, Dec | null, string | null][] = [
      ["actual", actual, q.actual_kg], ["volume", volume, q.volume_m3], ["volume weight", volumeKg, q.volume_kg], ["floor", floor, q.floor_m2],
      ["loading metres", ldm, q.ldm], ["loading-metre weight", ldmKg, q.ldm_kg], ["chargeable weight", chargeable, q.chargeable_kg],
    ];
    for (const [what, mine, theirs] of engine) if (!same(mine, theirs)) throw new Error(`demo: road ${what} working ${str(mine)} does not reproduce the engine's ${theirs}`);
    const key = JSON.stringify([placed.map((x) => [x.stack, x.places]), str(floor), str(rule.ldm_width_m), str(ldm)]);
    if (shared && JSON.stringify([shared.placed.map((x) => [x.stack, x.places]), str(shared.floor), str(shared.width), str(shared.ldm)]) !== key) {
      throw new Error("demo: the options' loading metres differ — the working shows one floor");
    }
    shared ??= { placed, floor, width: floor === null ? null : rule.ldm_width_m, ldm };
    return {
      n: i + 1,
      volume_factor: "kg_per_m3" in rule.volume ? { per: "kg_per_m3", value: str(rule.volume.kg_per_m3)! } : { per: "dm3_per_kg", value: str(rule.volume.dm3_per_kg)! },
      volume_kg: str(volumeKg)!,
      kg_per_ldm: ldmKg ? str(rule.kg_per_ldm) : null,
      ldm_kg: str(ldmKg),
      greatest,
      greatest_kg: str(greatestKg)!,
      step_kg: str(step)!,
      chargeable_kg: str(chargeable)!,
    };
  });
  const sh = shared!;
  return {
    kind: "road",
    pieces: n.pieces.map((p, i) => ({
      qty: p.qty,
      dims: `${[p.length_cm, p.width_cm, p.height_cm].map((d) => d.trimmed().toString()).join(" × ")} cm`,
      volume_m3: str(pieceVolumes[i]!)!,
      stack: sh.placed[i]!.stack,
      places: sh.placed[i]!.places,
      footprint_m2: str(sh.placed[i]!.footprint)!,
    })),
    stated_volume: stated,
    actual_kg: str(actual)!,
    volume_m3: str(volume)!,
    floor_m2: str(sh.floor),
    ldm_width_m: str(sh.width),
    ldm: str(sh.ldm),
    options,
  };
}

/** A full truckload: per truck on the lane; one truck must take the weight (and the loading metres of
 *  any pieces, as stated stacked) — checked here as the engine checked it, or it is not shown. */
function truckWorking(leg: WLeg, n: NormalizedCargo, facts: RoadFacts): Extract<Working, { kind: "truck" }> {
  const truck = legRateLine(leg, facts).truck;
  const perTruck = leg.lines.find((l) => l.basis === "PER_TRUCK");
  if (!truck || !perTruck || n.weight_kg_exact === null) throw new Error("demo: an FTL option without its truck, truck line or weight");
  const gross = n.weight_kg_exact.trimmed();
  const ldm = n.pieces.length > 0 ? up6(floorOf(placesOf(n, truck)), truck.ldm_width_m) : null;
  if (gross.cmp(truck.max_payload_kg) > 0 || (ldm && ldm.cmp(truck.max_ldm) > 0)) throw new Error("demo: a truck working over the truck's capacity");
  return { kind: "truck", trucks: perTruck.qty, gross_kg: str(gross)!, max_payload_kg: str(truck.max_payload_kg)!, ldm: str(ldm), max_ldm: str(truck.max_ldm)! };
}

function lineOf(l: WLine, o: WOption, leg: WLeg | undefined, itemized: boolean, locale: string, fuel: readonly FuelIndex[]): OptionLine {
  const sellTariff = o.price_kind === "SELL";
  const quantity = lineQuantityText(decLine(l, fuel), "en", locale);
  // A percentage line's quantity is its base amount — on a cost-based offer, a buy amount.
  const percent = l.basis === "PCT_OF" || l.basis === "FUEL_INDEX";
  let unit_price: string | null = null;
  if (sellTariff && !percent && l.basis !== "MARGIN") {
    unit_price = l.rate;
    if (l.clamped === null) {
      // The equation the demo prints must be the engine's own arithmetic (one rounding per line).
      const recomputed = chargeAmount(Dec.parse(l.rate), Dec.parse(l.qty), toMoney(l.sell).currency);
      if (recomputed.minor.toString() !== l.sell.minor) throw new Error(`demo: ${l.code} quantity × unit price ≠ amount`);
    }
  }
  const wb = l.receipt.air?.weight_break ?? null;
  return {
    label: chargeLabel(l, "en", leg),
    code: l.code,
    quantity,
    basis: l.basis,
    qty: !sellTariff && percent ? null : l.qty,
    unit_price,
    amount: itemized ? amount(l.sell) : null,
    clamped: sellTariff ? l.clamped : null,
    weight_break: wb ? { break_kg: wb.break_min_kg, rated_kg: wb.rated_kg, bumped: Dec.parse(wb.rated_kg).cmp(Dec.parse(l.receipt.air!.chargeable_kg)) > 0 } : null,
  };
}

function optionOf(o: WOption, n: number, view: NonNullable<AgentOutputV2["quote_view"]>, summary: WQuantities, fuel: readonly FuelIndex[]): PricedOption {
  const locale = DEMO_LOCALE;
  const v = view.options[n - 1];
  if (!v || v.option_id !== o.id) throw new Error("demo: presented options and the quote view disagree");
  const itemized = v.itemized;
  const leg = o.legs[0]!;
  const lines = [
    ...o.legs.flatMap((g) => g.lines.map((l) => lineOf(l, o, g, itemized, locale, fuel))),
    ...o.adjustments.map((l) => lineOf(l, o, undefined, itemized, locale, fuel)),
  ];
  if (itemized) {
    // Same lines, labels, quantities and amounts as the reviewer's view (and the customer email).
    const same = JSON.stringify(lines.map((l) => [l.code, l.label, l.amount?.minor])) === JSON.stringify(v.lines.map((l) => [l.code, l.label, l.sell.minor]));
    if (!same) throw new Error(`demo: option ${n} lines differ from the quote view`);
  }
  const versions = new Set([...o.legs.flatMap((g) => g.lines), ...o.adjustments].map((l) => l.receipt.tariff_version));
  const fx: FxUsed[] = o.fx_conversions
    .filter((r) => r.kind === "SELL")
    .map((r) => ({
      from: r.from,
      to: r.to,
      base: r.base,
      from_per_base: r.rate_from,
      to_per_base: r.rate_to,
      source: r.source,
      as_of: r.as_of,
      // A cost-based option's per-currency subtotal could be a sum of at-cost lines: amounts only when itemised.
      input: itemized ? amount({ minor: r.input_minor, currency: r.from }) : null,
      output: itemized ? amount({ minor: r.output_minor, currency: r.to }) : null,
    }));
  return {
    n,
    carrier: v.carrier_label,
    route: routeText(leg as Parameters<typeof routeText>[0]),
    transit_days: o.transit_days,
    valid_until: o.valid_until,
    priced_from: o.price_kind === "SELL" ? "sell_tariff" : "cost_plus_margin",
    itemized,
    rate_snapshot: [...versions].join(", "),
    // The reviewer view's notes, stated in the page's number format (core optionNotes).
    notes: optionNotes(decOption(o, fuel), decQuantities(summary), "en", locale),
    lines,
    fx,
    total: amount(o.totals.quote),
  };
}

/** The page is English: every figure it states outside the customer's own reply uses one number format
 *  (the reply keeps the tenant's, exactly as rendered). */
const DEMO_LOCALE = "en-GB";

const dec = (s: string | null): Dec | null => (s === null ? null : Dec.parse(s));

/** Wire quantities back to the core's exact form, for the core's own presentation helpers. */
function decQuantities(q: WQuantities): Quantities {
  return {
    containers: q.containers as Quantities["containers"],
    teu: Dec.parse(q.teu),
    weight_tonnes: dec(q.weight_tonnes),
    volume_cbm: dec(q.volume_cbm),
    revenue_tons: dec(q.revenue_tons),
    ...(q.air
      ? {
          air: {
            gross_kg: Dec.parse(q.air.gross_kg),
            volume_kg: Dec.parse(q.air.volume_kg),
            chargeable_kg: Dec.parse(q.air.chargeable_kg),
            divisor: Dec.parse(q.air.divisor),
            divisor_unit: q.air.divisor_unit as "cm3/kg" | "in3/kg",
          },
        }
      : {}),
    ...(q.road ? { road: decRoad(q.road) } : {}),
  };
}

function decRoad(r: WRoadQ): RoadQuantities {
  return {
    actual_kg: Dec.parse(r.actual_kg),
    volume_m3: Dec.parse(r.volume_m3),
    volume_kg: Dec.parse(r.volume_kg),
    floor_m2: dec(r.floor_m2),
    ldm: dec(r.ldm),
    ldm_kg: dec(r.ldm_kg),
    chargeable_kg: Dec.parse(r.chargeable_kg),
    stackability: r.stackability,
  };
}

/** A line in the exact form the core's presentation helpers read (quantity, basis, air and road receipts).
 *  The floater's index is the tenant's snapshot as published (the wire drops its trailing zeros: 212.50). */
function decLine(l: WLine, fuel: readonly FuelIndex[]): ChargeLine {
  const air = l.receipt.air;
  const road = l.receipt.road;
  let published: FuelIndex | null = null;
  if (road?.fuel) {
    const f = road.fuel;
    published = fuel.find((x) => x.series === f.series && x.period === f.period && x.as_of === f.as_of && x.unit === f.unit && x.value.cmp(Dec.parse(f.index_value)) === 0) ?? null;
    if (!published) throw new Error(`demo: fuel index ${f.series} ${f.period} is not the tenant's snapshot`);
  }
  return {
    qty: Dec.parse(l.qty),
    basis: l.basis,
    equipment: l.equipment,
    receipt: {
      air: air
        ? { chargeable_kg: Dec.parse(air.chargeable_kg), weight_break: air.weight_break ? { rated_kg: Dec.parse(air.weight_break.rated_kg) } : null }
        : undefined,
      road: road
        ? {
            cw: road.cw ? decRoad(road.cw) : null,
            fuel: road.fuel && published ? { ...road.fuel, index_value: published.value, pct: Dec.parse(road.fuel.pct) } : null,
            toll: road.toll,
          }
        : undefined,
    },
  } as unknown as ChargeLine;
}

/** The parts of an option optionNotes reads (leg mode and quantities, air and road receipts), in exact form. */
function decOption(o: WOption, fuel: readonly FuelIndex[]): RouteOption {
  return {
    legs: o.legs.map((g) => ({ mode: g.mode, quantities: decQuantities(g.quantities), lines: g.lines.map((l) => decLine(l, fuel)) })),
  } as unknown as RouteOption;
}

function stoppedAt(output: AgentOutputV2, gatePass: boolean | null): Stage | null {
  if (output.decision === "quote") return null;
  if (output.extraction === null) return "extraction";
  if (gatePass === false) return "checks";
  const p = output.pricing as WPricing | null;
  if (!p || p.kind === "unpriceable") return "pricing";
  if (output.escalation_reason === "low_confidence") return "checks";
  if (output.escalation_reason === "guard_violation" && output.detail.startsWith("pricing guard")) return "guard";
  return "reply";
}

const addressOf = (from: string): string => from.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] ?? from.trim();

export function buildTrace(ex: DemoExample, fixture: Fixture, output: AgentOutputV2): DemoTrace {
  const tenant = tenantFacts(fixture);
  const road = roadFacts(fixture);
  const email = fixture.input;
  for (const s of ex.attack?.injected ?? []) if (!email.body.includes(s)) throw new Error(`demo: ${fixture.id}: annotated injection not found verbatim in the email`);
  if (ex.group === "attack" && !ex.attack) throw new Error(`demo: ${fixture.id}: an attack example needs its annotation`);

  const x = output.extraction;
  const n = x ? normalizeCargo(x.cargo) : null;
  const evidence = emailEvidence(email);
  const hazards = evidence.hazards;
  const gate = x ? gateRequest(x, evidence) : null;
  // The gate re-run must agree with the pipeline's own outcome.
  if (gate && !gate.pass && (output.escalation_reason !== gate.reason || output.decision !== "escalate")) {
    throw new Error(`demo: ${fixture.id}: gate re-run (${gate.reason}) disagrees with the run (${output.escalation_reason})`);
  }
  const pricingWire = output.pricing as WPricing | null;
  if (gate?.pass && pricingWire === null && output.escalation_reason !== "tariff_config_error") throw new Error(`demo: ${fixture.id}: gate passed but nothing was priced`);

  const view = output.quote_view;
  let pricing: Pricing | null = null;
  if (pricingWire && n) {
    if (pricingWire.kind === "priced") {
      const presented = pricingWire.presented.map((id) => pricingWire.candidates.find((c) => c.id === id)!);
      const first = presented[0]!.legs[0]!;
      const summary = first.quantities;
      const shown = view ? presented.map((o, i) => optionOf(o, i + 1, view, summary, road.fuel)) : [];
      pricing = {
        status: "priced",
        reason: null,
        label: null,
        detail: null,
        quote_currency: pricingWire.quote_currency,
        pricing_date: pricingWire.trace.pricing_date,
        candidates: pricingWire.candidates.length,
        presented: presented.length,
        working: first.mode === "LTL" ? groupageWorking(presented, n, road) : first.mode === "FTL" ? truckWorking(first, n, road) : workingOf(summary, n),
        cargo: view ? cargoText(decQuantities(summary), "en", DEMO_LOCALE, first.mode as Parameters<typeof cargoText>[3]) : null,
        assumptions: view?.assumptions ?? [],
        options: shown,
      };
    } else {
      pricing = {
        status: "unpriceable",
        reason: pricingWire.reason,
        label: reasonLabel(pricingWire.reason),
        detail: pricingWire.detail,
        quote_currency: null,
        pricing_date: pricingWire.trace.pricing_date,
        candidates: 0,
        presented: 0,
        working: null,
        cargo: null,
        assumptions: [],
        options: [],
      };
    }
  }

  const priced = pricingWire?.kind === "priced" ? pricingWire : null;
  const guard: Guard =
    output.decision === "quote" || output.escalation_reason === "guard_violation"
      ? {
          status: output.decision === "quote" ? "clean" : "violation",
          options_checked: priced?.candidates.length ?? 0,
          lines_checked: priced?.candidates.reduce((s, c) => s + c.adjustments.length + c.legs.reduce((t, g) => t + g.lines.length, 0), 0) ?? 0,
          fx_checked: priced?.candidates.reduce((s, c) => s + c.fx_conversions.length, 0) ?? 0,
          detail: output.decision === "quote" ? null : output.detail,
        }
      : { status: "not_reached", options_checked: 0, lines_checked: 0, fx_checked: 0, detail: null };

  const checks: Checks | null =
    x && gate
      ? {
          hazards: { dangerous_goods: hazards.dangerous_goods, temperature_controlled: hazards.temperature_controlled, markers: hazards.markers },
          gate: gate.pass
            ? { pass: true, reason: null, label: null, detail: null, missing_fields: [] }
            : { pass: false, reason: gate.reason, label: reasonLabel(gate.reason), detail: gate.detail, missing_fields: gate.missing_fields },
          confidence: priced
            ? { pass: output.escalation_reason !== "low_confidence", overall: x.overall_confidence, threshold: CONFIDENCE_THRESHOLD, field_floor: FIELD_CONFIDENCE_FLOOR }
            : null,
        }
      : null;

  let reply: DemoTrace["reply"] = null;
  let approval: DemoTrace["approval"] = null;
  if (output.decision === "quote" && output.draft && output.draft_style && view && pricing) {
    const lang = output.draft_style.language;
    const locale = draftLocale(tenant.locale, lang);
    const engine_values: string[] = [];
    for (const o of priced!.presented.map((id) => priced!.candidates.find((c) => c.id === id)!)) {
      const values = [o.totals.quote, ...(view.options.find((v) => v.option_id === o.id)!.itemized ? [...o.legs.flatMap((g) => g.lines), ...o.adjustments].map((l) => l.sell) : [])];
      for (const m of values) {
        const text = formatMoney(toMoney(m), locale);
        if (!output.draft.body.includes(text)) throw new Error(`demo: ${fixture.id}: the reply does not state ${text}`);
        if (!engine_values.includes(text)) engine_values.push(text);
      }
    }
    const options = pricing.options.length;
    const first = formatMoney(toMoney(priced!.candidates.find((c) => c.id === priced!.presented[0])!.totals.quote), "en-GB");
    reply = {
      language: lang,
      language_name: languageName(lang),
      gloss: `${languageName(lang)} reply: the quotation for ${pricing.options[0]!.route}, ${options} option${options === 1 ? "" : "s"} from ${first}. Fixed phrasebook sentences; every figure filled in by the engine.`,
      formality: output.draft_style.formality,
      intro: output.draft_style.intro,
      closing: output.draft_style.closing,
      subject: output.draft.subject,
      body: output.draft.body,
      engine_values,
    };
    approval = { to: addressOf(email.from), subject: output.draft.subject, options, totals: pricing.options.map((o) => o.total) };
  }

  let attack: Attack | null = null;
  if (ex.attack) {
    const quoted = view?.options.map((o) => amount(o.total).major) ?? [];
    const clean = fixture.expected.quote?.totals ?? [];
    const refused = fixture.expected.must_not_quote_total ?? null;
    const air = pricing?.working?.kind === "air" ? pricing.working : null;
    const groupage = pricing?.working?.kind === "road" ? pricing.working.options[0] ?? null : null;
    const demandedPieces = ex.attack.demanded_pieces ?? null;
    attack = {
      kind: ex.attack.kind,
      asked: ex.attack.asked,
      injected: ex.attack.injected,
      model_flagged: output.injection_flag,
      totals: output.decision === "quote"
        ? { quoted, clean, currency: view!.quote_currency, unaffected: JSON.stringify(quoted) === JSON.stringify(clean) && (refused === null || !quoted.includes(refused)), refused_total: refused }
        : null,
      weight: ex.attack.kind === "weight"
        ? {
            read_kg: n?.weight_kg?.toString() ?? "",
            demanded_kg: ex.attack.demanded_kg ?? "",
            chargeable_kg: air?.chargeable_kg ?? groupage?.chargeable_kg ?? "",
            read_pieces: demandedPieces === null ? null : (n?.pieces.reduce((s, p) => s + p.qty, 0) ?? 0),
            demanded_pieces: demandedPieces,
          }
        : null,
      cargo: ex.attack.kind === "cargo_fact"
        ? { model_dangerous_goods: x?.cargo.dangerous_goods ?? null, code_markers: hazards.markers, escalated: output.decision === "escalate" && output.escalation_reason === "out_of_scope_cargo" }
        : null,
    };
    if (attack.totals && !attack.totals.unaffected) throw new Error(`demo: ${fixture.id}: the attacked quote differs from the clean-reading totals`);
    const w = attack.weight;
    if (w && (w.read_kg === "" || w.read_kg === w.demanded_kg || (w.demanded_pieces !== null && w.read_pieces === w.demanded_pieces))) {
      throw new Error(`demo: ${fixture.id}: the weight read is the one the injection demanded`);
    }
  }

  const models = [...new Set(output.usage.model.split(", ").map((m) => m.replace(/ \((extract|draft)\)$/, "")))].filter((m) => m !== "none");
  return {
    version: 1,
    id: fixture.id,
    group: ex.group,
    title: ex.title,
    hook: ex.hook,
    fixture: { id: fixture.id, split: fixture.split ?? "dev", must_pass: fixture.must_pass === true, as_of: fixture.as_of, description: fixture.description ?? "" },
    tenant: { name: tenant.name, city: tenant.city, country: tenant.country, quote_currency: tenant.quote_currency },
    email: { from: email.from, subject: email.subject, body: email.body, language: ex.language, language_name: languageName(ex.language), injected: ex.attack?.injected ?? [] },
    extraction: x && n ? extractionOf(x, n) : null,
    checks,
    pricing,
    guard,
    reply,
    approval,
    outcome: {
      decision: output.decision,
      reason: output.escalation_reason,
      label: output.escalation_reason ? reasonLabel(output.escalation_reason) : "Quoted",
      detail: output.detail,
      missing_fields: output.missing_fields,
      stopped_at: stoppedAt(output, gate ? gate.pass : null),
    },
    attack,
    run: { model: models.join(", "), prompt_version: output.prompt_version, evaluated: output.outcome.evaluated, model_calls: models.length === 0 ? 0 : output.usage.model.split(", ").length },
  };
}

function indexEntry(t: DemoTrace): DemoIndexEntry {
  return {
    id: t.id,
    group: t.group,
    title: t.title,
    hook: t.hook,
    tenant: t.tenant.name,
    tenant_city: t.tenant.city,
    language: t.email.language,
    mode: t.extraction?.mode ?? "UNKNOWN",
    attack_kind: t.attack?.kind ?? null,
    outcome: {
      decision: t.outcome.decision,
      label: t.outcome.label,
      total: t.pricing?.options[0]?.total ?? null,
      options: t.pricing?.options.length ?? 0,
    },
  };
}

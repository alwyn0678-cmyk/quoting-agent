/**
 * The review screen's "Fields" column: the stored extraction (quote_requests.extraction — the model's reading,
 * untrusted jsonb) as rows, each with the as-written value the brushing links to the email, the code the model
 * resolved, and any per-field confidence it reported. Values are shown as stored; nothing is normalised here.
 */

/** The pipeline's per-field floor for price-relevant fields (packages/agents FIELD_CONFIDENCE_FLOOR; tested equal). */
export const FIELD_CONFIDENCE_FLOOR = 0.5;

export interface FieldRow {
  label: string;
  value: string;
  /** A resolved code shown beside the value (UN/LOCODE, IATA, postcode). */
  code?: string;
  /** The brushing key when the value is an as-written field ("origin", "container-0", …). */
  brush: string | null;
  fieldConfidence: { value: number; low: boolean } | null;
  warn?: boolean;
}

export interface ExtractionView {
  rows: FieldRow[];
  notStated: string[];
  confidence: number;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown): string | null => (typeof x === "string" && x.trim() ? x : null);

const SERVICE: Record<string, string> = { PORT_TO_PORT: "Port to port", DOOR_TO_PORT: "Door to port", PORT_TO_DOOR: "Port to door", DOOR_TO_DOOR: "Door to door" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-04" → "4 Nov 2026" (UTC calendar date as stored); anything else unchanged. */
export function dayMonthYear(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return iso;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** A timestamp as "29 Nov 2026, 07:41 UTC". */
export function stamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

/** "EUR 3,638.53" → currency and amount, so the amount can be set in the display serif. */
export function splitMoney(s: string): { currency: string; amount: string } {
  const m = /^([A-Z]{3}) (.+)$/.exec(s);
  return m ? { currency: m[1]!, amount: m[2]! } : { currency: "", amount: s };
}

const measure = (x: unknown): string | null => (isObj(x) && str(x.value) && str(x.unit) ? `${x.value} ${x.unit}` : null);
const placeCode = (p: Record<string, unknown>): string | undefined => str(p.unlocode) ?? str(p.iata) ?? str(p.postcode) ?? undefined;

export function extractionView(x: unknown): ExtractionView | null {
  if (!isObj(x) || !isObj(x.origin) || !isObj(x.destination) || !isObj(x.cargo) || typeof x.overall_confidence !== "number") return null;
  const cargo = x.cargo;
  const conf = new Map<string, number>();
  if (Array.isArray(x.field_confidence)) {
    for (const f of x.field_confidence) if (isObj(f) && typeof f.field === "string" && typeof f.confidence === "number") conf.set(f.field, f.confidence);
  }
  const fc = (field: string) => (conf.has(field) ? { value: conf.get(field)!, low: conf.get(field)! < FIELD_CONFIDENCE_FLOOR } : null);
  const rows: FieldRow[] = [];
  const notStated: string[] = [];

  const mode = str(x.mode);
  if (mode && mode !== "UNKNOWN") {
    const service = SERVICE[String(x.service)];
    rows.push({ label: "Mode", value: service ? `${mode} · ${service}` : mode, brush: null, fieldConfidence: fc("mode") ?? fc("service") });
  }
  for (const [label, key, p] of [["Origin", "origin", x.origin], ["Destination", "destination", x.destination]] as const) {
    const raw = str(p.raw);
    if (raw) rows.push({ label, value: raw, code: placeCode(p), brush: key, fieldConfidence: fc(key) });
    else notStated.push(label);
  }
  const containers = Array.isArray(cargo.containers) ? cargo.containers : [];
  containers.forEach((c, i) => {
    if (isObj(c) && str(c.type_raw) && typeof c.qty === "number") {
      rows.push({ label: i === 0 ? "Containers" : "", value: `${c.qty} × ${c.type_raw}`, brush: `container-${i}`, fieldConfidence: i === 0 ? fc("containers") : null });
    }
  });
  const pieces = Array.isArray(cargo.pieces) ? cargo.pieces.reduce((n: number, p) => n + (isObj(p) && typeof p.qty === "number" ? p.qty : 0), 0) : 0;
  if (pieces > 0) rows.push({ label: "Pieces", value: String(pieces), brush: null, fieldConfidence: fc("pieces") });
  const weight = measure(cargo.stated_total_weight);
  if (weight) rows.push({ label: "Weight", value: weight, brush: null, fieldConfidence: fc("weight") });
  const volume = measure(cargo.stated_total_volume);
  if (volume) rows.push({ label: "Volume", value: volume, brush: null, fieldConfidence: fc("volume") });
  const incoterm = str(x.incoterm);
  if (incoterm) rows.push({ label: "Incoterm", value: incoterm, brush: "incoterm", fieldConfidence: fc("incoterm") });
  const commodity = str(cargo.commodity);
  if (commodity) rows.push({ label: "Commodity", value: commodity, brush: "commodity", fieldConfidence: null });
  const ready = str(x.ready_date);
  if (ready) rows.push({ label: "Ready date", value: dayMonthYear(ready), brush: null, fieldConfidence: fc("ready_date") });
  if (cargo.dangerous_goods === true) rows.push({ label: "Dangerous goods", value: "Yes", brush: null, fieldConfidence: null, warn: true });
  if (cargo.temperature_controlled === true) rows.push({ label: "Temperature", value: "Controlled", brush: null, fieldConfidence: null, warn: true });

  if (!incoterm) notStated.push("Incoterm");
  if (!commodity) notStated.push("Commodity");
  if (!ready) notStated.push("Ready date");
  const pieceWeight = Array.isArray(cargo.pieces) && cargo.pieces.some((p) => isObj(p) && p.weight_each);
  if (!weight && !pieceWeight) notStated.push("Weight");

  return { rows, notStated, confidence: x.overall_confidence };
}

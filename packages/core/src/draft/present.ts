import { Dec } from "../money/dec.js";
import { EQUIPMENT } from "../places/equipment.js";
import { AIRPORTS, isKnownAirport } from "../places/airports.js";
import { portLabel } from "../places/ports.js";
import type { Quantities } from "../modes/modes.js";
import type { ShipmentRequest } from "../request/schema.js";
import type { ChargeLine, Leg, RouteOption } from "../pricing/types.js";
import { chargeKey, phrase, type Language } from "./phrasebook.js";

/**
 * The ONE source of presentation text shared by the customer email (render.ts) and the reviewer's
 * dashboard view (agents pipeline/output.ts): the route, line quantities, charge labels, the cargo
 * summary, per-option notes and the assumption lines. Both call these functions, so "as stated in the
 * customer email" cannot drift.
 * Display only: quantities are rounded for reading (ASSUMPTIONS.md H15); pricing keeps exact values.
 */

/** Locales supported for number/date formatting (Gregorian calendar, Latin digits are forced). */
export const SUPPORTED_LOCALES = ["en-GB", "en-US", "nl-NL", "de-DE", "es-ES", "pt-BR", "pt-PT", "zh-CN", "en-SG", "en-ZA"] as const;

export const intlLocale = (locale: string): string => {
  if (!(SUPPORTED_LOCALES as readonly string[]).includes(locale)) throw new Error(`unsupported locale '${locale}'`);
  return `${locale}-u-ca-gregory-nu-latn`;
};

/** A quantity rounded (half away from zero) to at most `maxScale` places, then locale-formatted exactly. */
export function formatQuantity(d: Dec, maxScale: number, locale: string): string {
  const nf = new Intl.NumberFormat(intlLocale(locale), { minimumFractionDigits: 0, maximumFractionDigits: maxScale });
  // Rounded by Dec first, so Intl only groups digits (it formats decimal STRINGS exactly).
  return nf.format(d.round(maxScale, "HALF_AWAY_FROM_ZERO").toString() as unknown as number);
}

/** Display scale: whole kg = tonnes to 3 dp; m³ and W/M to 3 dp. */
const DISPLAY_SCALE = 3;
const KG_PER_TONNE = Dec.fromInt(1000);

/** Air weights sit on the 0.5 kg grid: always one decimal ("293.0"), up to 3 dp for an off-grid break
 *  minimum, so a displayed air weight is never rounded. */
function airKg(kg: Dec, locale: string): string {
  const nf = new Intl.NumberFormat(intlLocale(locale), { minimumFractionDigits: 1, maximumFractionDigits: DISPLAY_SCALE });
  return nf.format(kg.round(DISPLAY_SCALE, "HALF_AWAY_FROM_ZERO").toString() as unknown as number);
}

/** A place in customer text: an airport by its served city and IATA code ("Johannesburg (JNB)"), a
 *  port by its label (ports.ts). Canonical codes only — never email text. */
function placeLabel(mode: Leg["mode"], code: string): string {
  if (mode !== "AIR") return portLabel(code);
  return isKnownAirport(code) ? `${AIRPORTS[code]!.city} (${code})` : code;
}

/** The route of a priced leg ("Rotterdam (NLRTM) → New York (USNYC)", "Amsterdam (AMS) → New York (JFK)"). */
export function routeText(leg: Pick<Leg, "mode" | "origin" | "destination">): string {
  return `${placeLabel(leg.mode, leg.origin)} → ${placeLabel(leg.mode, leg.destination)}`;
}

/** "approx. 2 days transit"; one day has its own phrase (air). */
export function transitText(days: number, lang: Language): string {
  return days === 1 ? phrase(lang, "transit_one") : phrase(lang, "transit", { days: String(days) });
}

/** The quantity shown next to a charge line ("2 × 40' high cube", "5.098 W/M", "293.0 kg", "per B/L", …). */
export function lineQuantityText(l: ChargeLine, lang: Language, locale: string): string {
  const q = formatQuantity(l.qty, DISPLAY_SCALE, locale);
  switch (l.basis) {
    case "PER_KG_CHARGEABLE":
    case "PER_KG_GROSS":
      // Weight-break freight: the weight it was rated at (a higher break's minimum when bumped).
      return `${airKg(l.qty, locale)} kg`;
    case "PER_CONTAINER":
      return l.equipment ? `${q} × ${EQUIPMENT[l.equipment].label}` : q;
    case "PER_TEU":
      return `${q} TEU`;
    case "PER_WM":
      return `${q} W/M`;
    case "PER_CBM":
      return `${q} m³`;
    case "PER_TON":
      return `${q} t`;
    case "PER_SHIPMENT":
      return phrase(lang, "per_shipment");
    case "PER_BL":
      return phrase(lang, "per_bl");
    default:
      return "";
  }
}

/** A charge line's customer label; `leg` (absent for shipment-level adjustments) lets legacy port-coded
 *  THC lines say origin/destination (phrasebook chargeKey). */
export function chargeLabel(l: Pick<ChargeLine, "code">, lang: Language, leg?: Pick<Leg, "origin" | "destination">): string {
  return phrase(lang, chargeKey(l.code, leg));
}

/** Whole kg; below 1 kg one decimal ("0.4 kg"), and grams (3 dp) when even that would read 0, so a light
 *  parcel never shows "0 kg" (review R3). */
function kgText(kg: Dec, locale: string): string {
  const scale = kg.cmp(Dec.ONE) >= 0 ? 0 : kg.isZero() || !kg.round(1, "HALF_AWAY_FROM_ZERO").isZero() ? 1 : DISPLAY_SCALE;
  return formatQuantity(kg, scale, locale);
}

/** The cargo summary: containers; air chargeable, gross and volume weight; or LCL weight (kg, see
 *  kgText) / volume (3 dp) and the chargeable W/M. */
export function cargoText(q: Quantities, lang: Language, locale: string): string {
  if (q.air) {
    return phrase(lang, "air_cargo", { chargeable: airKg(q.air.chargeable_kg, locale), gross: airKg(q.air.gross_kg, locale), volume: airKg(q.air.volume_kg, locale) });
  }
  if (Object.keys(q.containers).length > 0) {
    return Object.entries(q.containers)
      .map(([iso, n]) => {
        const eq = EQUIPMENT[iso as keyof typeof EQUIPMENT];
        if (!eq) throw new Error(`render: unknown equipment '${iso}'`);
        return `${n} × ${eq.label}`;
      })
      .join(", ");
  }
  if (!q.weight_tonnes || !q.volume_cbm || !q.revenue_tons) throw new Error("render: LCL quantities missing");
  const kg = kgText(q.weight_tonnes.mul(KG_PER_TONNE), locale);
  return `${kg} kg / ${formatQuantity(q.volume_cbm, DISPLAY_SCALE, locale)} m³ (${formatQuantity(q.revenue_tons, DISPLAY_SCALE, locale)} W/M)`;
}

/**
 * Lines stated under an option's heading, after the quote's cargo summary (`summary`: the first
 * presented option's quantities):
 *  - the option's own cargo line when it differs from the summary — air quantities are per rate line
 *    (each line's volume divisor), so two airlines can rate one shipment at different weights;
 *  - "Rated at 300.0 kg (higher weight break)" for each freight line rated above the chargeable weight.
 * Shown on itemised and total-only options alike: weights, never amounts.
 */
export function optionNotes(o: RouteOption, summary: Quantities, lang: Language, locale: string): string[] {
  const shown = cargoText(summary, lang, locale);
  const notes: string[] = [];
  for (const leg of o.legs) {
    const own = cargoText(leg.quantities, lang, locale);
    if (own !== shown) notes.push(`${phrase(lang, "cargo")}: ${own}`);
    for (const l of leg.lines) {
      const air = l.receipt.air;
      if (air?.weight_break && air.weight_break.rated_kg.cmp(air.chargeable_kg) > 0) notes.push(phrase(lang, "air_rated_at", { kg: airKg(air.weight_break.rated_kg, locale) }));
    }
  }
  return [...new Set(notes)];
}

/**
 * What an Incoterms 2020 rule puts on the seller that a port-to-port quote leaves out (ICC Incoterms 2020
 * summary; ASSUMPTIONS.md H17): EXW/FCA start at a named place before the port of loading; DAP/DPU end at
 * a named place after the port of discharge, DDP also with import clearance and duties; CPT/CIP carry to
 * a named place of destination, taken as beyond the port; CIF/CIP oblige the seller to insure the goods;
 * FAS/FOB/CFR are port terms.
 */
const INCOTERM_SCOPE: Readonly<Record<NonNullable<ShipmentRequest["incoterm"]>, { transport: "origin" | "delivery" | "delivery_duties" | "carriage" | null; insurance: boolean }>> = {
  EXW: { transport: "origin", insurance: false }, FCA: { transport: "origin", insurance: false },
  FAS: { transport: null, insurance: false }, FOB: { transport: null, insurance: false }, CFR: { transport: null, insurance: false },
  CIF: { transport: null, insurance: true },
  CPT: { transport: "carriage", insurance: false }, CIP: { transport: "carriage", insurance: true },
  DAP: { transport: "delivery", insurance: false }, DPU: { transport: "delivery", insurance: false }, DDP: { transport: "delivery_duties", insurance: false },
};

/** The phrase keys of the scope lines, when the incoterm implies more than the priced service. Only
 *  port-to-port (airport-to-airport for air) is priced (the gate stops door services), and every
 *  sentence says so — any other service gets none. */
export function incotermScopeKeys(incoterm: ShipmentRequest["incoterm"], service: ShipmentRequest["service"]): string[] {
  if (!incoterm || service !== "PORT_TO_PORT") return [];
  const { transport, insurance } = INCOTERM_SCOPE[incoterm];
  return [transport ? `incoterm_scope_${transport}` : null, insurance ? "incoterm_insurance" : null].filter((k): k is string => k !== null);
}

/** An air quote is airport-to-airport: the same service and scope lines, worded with airports
 *  (ASSUMPTIONS.md K31). The insurance line names no transport ends and stays as it is. */
const AIR_WORDING: Readonly<Record<string, string>> = {
  assume_port: "assume_airport",
  incoterm_scope_origin: "incoterm_scope_air_origin",
  incoterm_scope_delivery: "incoterm_scope_air_delivery",
  incoterm_scope_delivery_duties: "incoterm_scope_air_delivery_duties",
  incoterm_scope_carriage: "incoterm_scope_air_carriage",
};
const worded = (key: string, mode: Leg["mode"]): string => (mode === "AIR" ? AIR_WORDING[key] ?? key : key);

/** The assumptions a quote rests on (spec §15.3), in the draft's language — the email's bullet lines
 *  before the trading-terms line, and the dashboard view's `assumptions`. `mode` is the priced
 *  option's (its first leg's): AIR words the lines with airports, every other mode with ports. */
export function assumptionLines(lang: Language, request: Pick<ShipmentRequest, "cargo" | "incoterm" | "service">, mode: Leg["mode"]): string[] {
  const incoterm = request.incoterm;
  return [
    request.cargo.dangerous_goods === null || request.cargo.temperature_controlled === null ? phrase(lang, "assume_general") : null,
    phrase(lang, worded("assume_port", mode)),
    ...(incoterm ? incotermScopeKeys(incoterm, request.service).map((k) => phrase(lang, worded(k, mode), { incoterm })) : []),
  ].filter((a): a is string => a !== null);
}

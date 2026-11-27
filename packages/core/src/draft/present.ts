import { Dec } from "../money/dec.js";
import { EQUIPMENT } from "../places/equipment.js";
import type { Quantities } from "../modes/modes.js";
import type { ShipmentRequest } from "../request/schema.js";
import type { ChargeLine, Leg } from "../pricing/types.js";
import { chargeKey, phrase, type Language } from "./phrasebook.js";

/**
 * The ONE source of presentation text shared by the customer email (render.ts) and the reviewer's
 * dashboard view (agents pipeline/output.ts): line quantities, charge labels, the cargo summary and the
 * assumption lines. Both call these functions, so "as stated in the customer email" cannot drift.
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

/** The quantity shown next to a charge line ("2 × 40' high cube", "5.098 W/M", "per B/L", …). */
export function lineQuantityText(l: ChargeLine, lang: Language, locale: string): string {
  const q = formatQuantity(l.qty, DISPLAY_SCALE, locale);
  switch (l.basis) {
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

/** The cargo summary: containers, or LCL weight (whole kg) / volume (3 dp) and the chargeable W/M. */
export function cargoText(q: Quantities, locale: string): string {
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
  const kg = formatQuantity(q.weight_tonnes.mul(KG_PER_TONNE), 0, locale);
  return `${kg} kg / ${formatQuantity(q.volume_cbm, DISPLAY_SCALE, locale)} m³ (${formatQuantity(q.revenue_tons, DISPLAY_SCALE, locale)} W/M)`;
}

/**
 * Which part of an Incoterms 2020 rule a port-based quote leaves out (ICC Incoterms 2020 summary;
 * ASSUMPTIONS.md H17): EXW/FCA start at a named place before the port of loading; DAP/DPU end at a named
 * place after the port of discharge, DDP also with import clearance and duties; FAS/FOB/CFR/CIF are
 * port terms; CPT/CIP name a place that may or may not be the port, so nothing is asserted.
 */
const INCOTERM_SCOPE: Readonly<Record<NonNullable<ShipmentRequest["incoterm"]>, "origin" | "delivery" | "delivery_duties" | null>> = {
  EXW: "origin", FCA: "origin",
  FAS: null, FOB: null, CFR: null, CIF: null, CPT: null, CIP: null,
  DAP: "delivery", DPU: "delivery", DDP: "delivery_duties",
};

/** The phrase key of the scope line, when the incoterm implies more than the priced service: an
 *  origin-side term on a service that starts at a port, a destination-side term on one ending at a port. */
export function incotermScopeKey(incoterm: ShipmentRequest["incoterm"], service: ShipmentRequest["service"]): string | null {
  const side = incoterm ? INCOTERM_SCOPE[incoterm] : null;
  if (side === "origin") return service === "PORT_TO_PORT" || service === "PORT_TO_DOOR" ? "incoterm_scope_origin" : null;
  if (side) return service === "PORT_TO_PORT" || service === "DOOR_TO_PORT" ? `incoterm_scope_${side}` : null;
  return null;
}

/** The assumptions a quote rests on (spec §15.3), in the draft's language — the email's bullet lines
 *  before the trading-terms line, and the dashboard view's `assumptions`. */
export function assumptionLines(lang: Language, request: Pick<ShipmentRequest, "cargo" | "incoterm" | "service">): string[] {
  const scope = incotermScopeKey(request.incoterm, request.service);
  return [
    request.cargo.dangerous_goods === null || request.cargo.temperature_controlled === null ? phrase(lang, "assume_general") : null,
    phrase(lang, "assume_port"),
    scope && request.incoterm ? phrase(lang, scope, { incoterm: request.incoterm }) : null,
  ].filter((a): a is string => a !== null);
}

import { Dec } from "../money/dec.js";
import { EQUIPMENT } from "../places/equipment.js";
import { AIRPORTS, isKnownAirport } from "../places/airports.js";
import { portLabel } from "../places/ports.js";
import { placeName } from "../places/postcode-places.js";
import { parseDoorKey } from "../places/postcodes.js";
import type { Quantities } from "../modes/modes.js";
import type { RoadQuantities } from "../modes/road.js";
import type { ShipmentRequest } from "../request/schema.js";
import { ROAD_MODES } from "../tariff/model.js";
import type { ChargeLine, Leg, RoadLineReceipt, RouteOption } from "../pricing/types.js";
import { chargeKey, phrase, type Language } from "./phrasebook.js";

/**
 * The ONE source of presentation text shared by the customer email (render.ts) and the reviewer's
 * dashboard view (agents pipeline/output.ts): the route, line quantities, charge labels, the cargo
 * summary, per-option notes and the assumption lines. Both call these functions, so "as stated in the
 * customer email" cannot drift.
 * Display only: quantities are rounded for reading (ASSUMPTIONS.md H15); pricing keeps exact values.
 * Road (P1b road R7; ASSUMPTIONS.md L60–L63, L69–L70): a door is its canonical key and, when the public
 * postcode data names one, its town ("NL-5928 Venlo"); the mode is named ("Groupage (LTL)"); the cargo
 * line states the chargeable weight and the terms it was the greatest of, and the diesel floater and zone
 * toll get a note under their option — percentages and bases, never amounts.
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
 *  port by its label (ports.ts), a road door by its key and town ("DE-60311 Frankfurt am Main"). Canonical
 *  codes and code-owned names only — the email's place text never reaches customer text. */
function placeLabel(mode: Leg["mode"], code: string): string {
  if (ROAD_MODES.has(mode)) return doorLabel(code);
  if (mode !== "AIR") return portLabel(code);
  return isKnownAirport(code) ? `${AIRPORTS[code]!.city} (${code})` : code;
}

/** A door as an address line writes it, postcode before town: the canonical key, an NL postcode's letters
 *  spaced off, then the town from the public postcode data ("NL-5928 NZ Venlo", "DE-01067 Dresden") — or
 *  the key alone when the data names none ("PL-00-001"). Display only — pricing and receipts keep the key. */
function doorLabel(key: string): string {
  const door = parseDoorKey(key);
  if (!door) return key;
  const shown = door.country === "NL" && door.postcode.length === 6 ? `NL-${door.postcode.slice(0, 4)} ${door.postcode.slice(4)}` : key;
  const town = placeName(door.country, door.postcode);
  return town ? `${shown} ${town}` : shown;
}

/** The route of a priced leg ("Rotterdam (NLRTM) → New York (USNYC)", "Amsterdam (AMS) → New York (JFK)",
 *  "NL-5928 Venlo → DE-60311 Frankfurt am Main") — as the subject names it. */
export function routeText(leg: Pick<Leg, "mode" | "origin" | "destination">): string {
  return `${placeLabel(leg.mode, leg.origin)} → ${placeLabel(leg.mode, leg.destination)}`;
}

/** The route line of the email and the view: the route, and for road "door to door" (road is door to
 *  door by nature, ASSUMPTIONS.md L5). */
export function routeLine(leg: Pick<Leg, "mode" | "origin" | "destination">, lang: Language): string {
  const route = routeText(leg);
  return ROAD_MODES.has(leg.mode) ? phrase(lang, "route_door_to_door", { route }) : route;
}

/** The label of the summary's route or mode line. Road words them for a road service where a language
 *  needs it — zh 路线 (航线 is a sea or air route), de Versandart — sea and air keep their labels. */
export function summaryLabel(field: "route" | "mode", mode: Leg["mode"], lang: Language): string {
  return phrase(lang, ROAD_MODES.has(mode) ? `road_${field}_label` : field);
}

/** The mode as the customer reads it: road by its name in the draft's language ("Groupage (LTL)",
 *  "Komplettladung (FTL)"); sea and air by their code, as before ("FCL", "AIR"). */
export function modeText(mode: string, lang: Language): string {
  return ROAD_MODES.has(mode) ? phrase(lang, `mode_${mode}`) : mode;
}

/** A calendar date (YYYY-MM-DD) in the locale's medium style ("23 Nov 2026", "23.11.2026"). */
export function formatDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
}

/** A decimal exactly as given, locale-formatted, with at least `minScale` places ("15.0", "11.25"). */
function exactText(d: Dec, minScale: number, locale: string): string {
  const nf = new Intl.NumberFormat(intlLocale(locale), { minimumFractionDigits: Math.max(minScale, 0), maximumFractionDigits: Math.max(minScale, d.scale) });
  return nf.format(d.toString() as unknown as number);
}

/** A floater percentage as published: exact, at least one decimal ("15.0", "11.25"). */
const pctText = (pct: Dec, locale: string): string => exactText(pct, 1, locale);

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
    case "WEIGHT_BAND":
    case "PER_100KG_ZONE": {
      // Banded freight and a zone toll are rated on the line's chargeable weight (pro rata per 100 kg).
      const cw = l.receipt.road?.cw;
      return cw ? `${kgText(cw.chargeable_kg, locale)} kg` : "";
    }
    case "PER_TRUCK":
      return phrase(lang, "per_truck");
    case "FUEL_INDEX": {
      // The % holds on the freight shown: the engine sells the floater at pct × its sell base, once rounded.
      const fuel = l.receipt.road?.fuel;
      return fuel ? phrase(lang, "percent", { pct: pctText(fuel.pct, locale) }) : "";
    }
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

/** Loading metres for reading: up to 2 dp (0.4 per Europallet, 0.5 per block pallet). */
const LDM_SCALE = 2;

/** "Chargeable weight 1,500 kg (actual 800 kg, volume 1,140 kg, 0.8 loading metres → 1,480 kg)": the
 *  rounded chargeable weight and the terms it is the greatest of — the loading-metre term only when the
 *  rate line has one and the request has pieces (modes/road.ts). Terms in whole kg (kgText), for reading. */
function roadCargoText(r: RoadQuantities, lang: Language, locale: string): string {
  const ldm = r.ldm !== null && r.ldm_kg !== null
    ? r.ldm.cmp(Dec.ONE) === 0
      ? phrase(lang, "road_ldm_one", { kg: kgText(r.ldm_kg, locale) })
      : phrase(lang, "road_ldm", { ldm: formatQuantity(r.ldm, LDM_SCALE, locale), kg: kgText(r.ldm_kg, locale) })
    : null;
  const terms = [phrase(lang, "road_actual", { kg: kgText(r.actual_kg, locale) }), phrase(lang, "road_volume", { kg: kgText(r.volume_kg, locale) }), ldm];
  return phrase(lang, "road_cargo", { chargeable: kgText(r.chargeable_kg, locale), terms: terms.filter((t): t is string => t !== null).join(phrase(lang, "road_terms_sep")) });
}

/** The cargo summary: containers; air chargeable, gross and volume weight; road chargeable weight and its
 *  terms (LTL) or "1 truck" (FTL: `mode` says so — its quantities are empty); or LCL weight (kg, see
 *  kgText) / volume (3 dp) and the chargeable W/M. */
export function cargoText(q: Quantities, lang: Language, locale: string, mode?: Leg["mode"]): string {
  if (q.air) {
    return phrase(lang, "air_cargo", { chargeable: airKg(q.air.chargeable_kg, locale), gross: airKg(q.air.gross_kg, locale), volume: airKg(q.air.volume_kg, locale) });
  }
  if (q.road) return roadCargoText(q.road, lang, locale);
  if (mode === "FTL") return phrase(lang, "ftl_cargo");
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
 *  - "Rated at 300.0 kg (higher weight break)" for each freight line rated above the chargeable weight;
 *  - road: "Diesel surcharge 15.0 % (index 212.50 €/100 l, week 49)" for a floater line, and the basis
 *    of a zone toll line;
 *  - a forward rate (its lines start after the quote date, ASSUMPTIONS.md H4): "Rates apply to cargo
 *    ready from 1 Apr 2027", first.
 * Shown on itemised and total-only options alike: weights, percentages, bases and dates, never amounts.
 */
export function optionNotes(o: RouteOption, summary: Quantities, lang: Language, locale: string): string[] {
  const mode = o.legs[0]?.mode;
  const shown = cargoText(summary, lang, locale, mode);
  const notes: string[] = o.rates_valid_from ? [phrase(lang, "rates_from", { date: formatDate(o.rates_valid_from, locale) })] : [];
  for (const leg of o.legs) {
    const own = cargoText(leg.quantities, lang, locale, leg.mode);
    if (own !== shown) notes.push(`${phrase(lang, "cargo")}: ${own}`);
    for (const l of leg.lines) {
      const air = l.receipt.air;
      if (air?.weight_break && air.weight_break.rated_kg.cmp(air.chargeable_kg) > 0) notes.push(phrase(lang, "air_rated_at", { kg: airKg(air.weight_break.rated_kg, locale) }));
      const road = l.receipt.road;
      if (road?.fuel) notes.push(fuelNote(road.fuel, lang, locale));
      if (road?.toll) notes.push(phrase(lang, "road_toll"));
    }
  }
  return [...new Set(notes)];
}

/** Index units as a customer reads them; any other unit as the tenant wrote it, if it is plain text
 *  ("PLN/m3"), else the render fails closed. */
const FUEL_UNITS: Readonly<Record<string, string>> = { "EUR/100l": "€/100 l", "EUR/1000l": "€/1000 l" };
const PLAIN_UNIT = /^[A-Za-z0-9/. ]{1,30}$/;
function fuelUnitText(unit: string): string {
  const known = FUEL_UNITS[unit];
  if (known) return known;
  if (!PLAIN_UNIT.test(unit)) throw new Error(`render: fuel index unit '${unit.slice(0, 30)}' is not plain text`);
  return unit;
}
/** A weekly period as published: "KW49 2026" or ISO 8601 "2026-W49". */
const WEEK_PERIOD = /^(?:KW ?(\d{1,2}) \d{4}|\d{4}-W(\d{2}))$/;

/** The floater note: the % applied, the index value and unit, and its week — or, for any other period
 *  (a month, a fortnight), the index's publication date. The tenant's own data, formatted by code. */
function fuelNote(f: NonNullable<RoadLineReceipt["fuel"]>, lang: Language, locale: string): string {
  const week = WEEK_PERIOD.exec(f.period);
  const period = week ? phrase(lang, "fuel_week", { week: String(Number(week[1] ?? week[2])) }) : formatDate(f.as_of, locale);
  const index = `${exactText(f.index_value, f.index_value.scale, locale)} ${fuelUnitText(f.unit)}`;
  return phrase(lang, "road_fuel", { pct: pctText(f.pct, locale), index, period });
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
 *  option's (its first leg's): AIR words the lines with airports, road states the door-to-door service
 *  and the additional services it leaves out (no accessorial is priced in v1, design §5; its service is
 *  never port to port, so no incoterm scope line applies; groupage priced on a stated volume without
 *  piece dimensions also says that loading metres were not assessed), every other mode is worded with
 *  ports. */
export function assumptionLines(lang: Language, request: Pick<ShipmentRequest, "cargo" | "incoterm" | "service">, mode: Leg["mode"]): string[] {
  const incoterm = request.incoterm;
  const general = request.cargo.dangerous_goods === null || request.cargo.temperature_controlled === null ? phrase(lang, "assume_general") : null;
  if (ROAD_MODES.has(mode)) {
    // Groupage on a stated volume alone has no loading-metre term (modes/road.ts), so the quote says so.
    const volumeOnly = mode === "LTL" && request.cargo.pieces.length === 0 ? phrase(lang, "road_volume_only") : null;
    return [general, volumeOnly, phrase(lang, "assume_road"), phrase(lang, "road_services_excluded")].filter((a): a is string => a !== null);
  }
  return [
    general,
    phrase(lang, worded("assume_port", mode)),
    ...(incoterm ? incotermScopeKeys(incoterm, request.service).map((k) => phrase(lang, worded(k, mode), { incoterm })) : []),
  ].filter((a): a is string => a !== null);
}

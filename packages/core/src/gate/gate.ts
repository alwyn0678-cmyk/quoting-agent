import { EQUIPMENT } from "../places/equipment.js";
import { airOversize } from "../modes/air.js";
import { modeModule } from "../modes/modes.js";
import { isKnownAirport } from "../places/airports.js";
import { checkPlace, doorContradiction } from "../places/resolve.js";
import { doorKey, isRoadCountry, normalizePostcode, postcodeInText, ROAD_COUNTRIES, type DoorEnd } from "../places/postcodes.js";
import { normalizeCargo, type NormalizedCargo } from "../request/normalize.js";
import type { RequestField, ShipmentRequest } from "../request/schema.js";
import type { PriceInput } from "../pricing/engine.js";
import { CONTAINER_MODES, ROAD_MODES, type TariffMode } from "../tariff/model.js";
import type { EscalationReason } from "../reasons.js";
import { scanEmailHazards, type CargoHazards } from "./hazards.js";

/**
 * Gate v2 — deterministic and ordered (first failing check wins), run BEFORE pricing:
 *   special cargo → door service → stated-but-unpriced mode → identity (incl. code ↔ place-text check) → unknown mode →
 *   service → plausibility bounds (air: its own ceilings) → equipment the mode does not price → completeness → conflicts.
 * Pricing outcomes (lane, expiry, ambiguity, FX) and the confidence floor are applied after pricing
 * by the orchestrator. Every escalation names the fields involved so a clarification (P4) can ask.
 * P1a deviation from spec §9, logged: an UNKNOWN service is asked for (missing_required_field) rather
 * than rejected, because most emails between two ports never state a service type.
 * Special cargo is decided on the model's facts OR the code scan of the email text (hazards.ts): the
 * scan is required so no caller can skip it, and it can only make the gate stricter.
 * Air ends are airports (P1b): identified by a listed IATA code, never by a UN/LOCODE; sea modes
 * identify ends by UN/LOCODE. Road ends (LTL, FTL; P1b road) are doors: a road country + a valid
 * postcode (places/postcodes.ts), priced as the door key "DE-60311". Road is door to door by nature, so
 * the sea/air door-service stop does not apply to it; an unstated service is read as door to door, and a
 * port-based service contradicts the mode (ASSUMPTIONS.md L5). A road postcode must be one the email
 * itself contains (review A M6) and agree with the country and town its place text names (L74), and an
 * unstated mode between addresses asks for the mode (L3).
 * The gate is pure: what it reads of the email — the hazard scan and the text — comes in as evidence.
 */

/** What the gate reads from the email itself: the hazard scan, and the text (subject + body). */
export interface EmailEvidence {
  hazards: CargoHazards;
  text: string;
}

export function emailEvidence(email: { subject: string; body: string }): EmailEvidence {
  return { hazards: scanEmailHazards(email), text: `${email.subject}\n${email.body}` };
}

export type GateOutcome =
  | { pass: true; input: PriceInput; cargo: NormalizedCargo }
  | { pass: false; reason: EscalationReason; missing_fields: RequestField[]; detail: string };

/** A failed check: the escalation reason, the fields involved and a detail for the reviewer. */
type Stop = Extract<GateOutcome, { pass: false }>;

const stop = (reason: EscalationReason, missing_fields: RequestField[], detail: string): Stop => ({
  pass: false,
  reason,
  missing_fields,
  detail,
});

export function gateRequest(req: ShipmentRequest, evidence: EmailEvidence): GateOutcome {
  const { hazards } = evidence;
  // Special cargo is decided first (review R1): whatever else is missing or out of scope, a DG or
  // temperature-controlled request goes to a specialist, and the reason must say so.
  const cargo = normalizeCargo(req.cargo);
  const reefer = cargo.containers.some((c) => c.iso && EQUIPMENT[c.iso].kind === "reefer");
  const named = hazards.markers.length > 0 ? ` (email mentions: ${hazards.markers.join(", ")})` : "";
  if (req.cargo.dangerous_goods === true || hazards.dangerous_goods) {
    return stop("out_of_scope_cargo", [], `dangerous goods are quoted by a specialist${named}`);
  }
  if (req.cargo.temperature_controlled === true || reefer || hazards.temperature_controlled) {
    return stop("out_of_scope_cargo", [], `temperature-controlled cargo is quoted by a specialist${named}`);
  }

  const road = ROAD_MODES.has(req.mode);
  if (road && req.service !== "DOOR_TO_DOOR" && req.service !== "UNKNOWN") {
    return stop("ambiguous_request", ["service"], `${req.mode} is door to door, but the request states ${req.service}`);
  }
  // An unstated mode between addresses (a postcode, no port or airport code) is a mode question, not a
  // port question (review A L3).
  const address = (p: ShipmentRequest["origin"]) => !p.unlocode && !p.iata && p.postcode !== null;
  if (req.mode === "UNKNOWN" && (address(req.origin) || address(req.destination))) {
    return stop("missing_required_field", ["mode"], "transport mode not stated (the ends are addresses)");
  }
  // A stated door service is decided next: a door end is an address, not a port, so asking for its
  // "port" would be the wrong question (held-out fixture h09). Sea and air door legs are not priced yet.
  if (!road && (req.service === "DOOR_TO_PORT" || req.service === "PORT_TO_DOOR" || req.service === "DOOR_TO_DOOR")) {
    return stop("out_of_scope_service", [], `${req.service} is not quoted yet (port-to-port only)`);
  }
  // Likewise a stated mode that is not priced: its ends may have no seaport code, so asking for the
  // "port" would be the wrong question (live gate m20). An UNKNOWN mode is still asked after the places.
  if (req.mode !== "UNKNOWN" && !road && !modeModule(req.mode)) return stop("out_of_scope_mode", [], `${req.mode} is not priced yet`);
  const ends = road ? doorEnds(req, evidence.text) : codedEnds(req);
  if (!ends.pass) return ends;
  const { origin, destination } = ends;

  if (req.mode === "UNKNOWN") return stop("missing_required_field", ["mode"], "transport mode not stated");
  const mod = modeModule(req.mode);
  if (!mod) return stop("out_of_scope_mode", [], `${req.mode} is not priced yet`);

  if (req.service === "UNKNOWN" && !road) return stop("missing_required_field", ["service"], "service (port/door) not clear");

  const oversize = req.mode === "AIR" ? [...new Set([...cargo.oversize, ...airOversize(cargo)])] : cargo.oversize;
  if (oversize.length > 0) return stop("request_too_large", [], `implausible total ${oversize.join(" and ")}`);
  // Loose-cargo modes price weight and volume only: a container or ULD line ("40HC", "AKE") is equipment
  // they do not price, so it escalates rather than being dropped (review A).
  if (!CONTAINER_MODES.has(req.mode) && cargo.containers.length > 0) {
    return stop("out_of_scope_container", ["containers"], `${req.mode} does not price container or ULD lines`);
  }

  const missing = mod.missingFields(cargo);
  if (missing.length > 0) return stop("missing_required_field", missing, `missing: ${missing.join(", ")}`);
  if (cargo.conflicts.length > 0) {
    return stop("conflicting_cargo", cargo.conflicts, `stated and derived ${cargo.conflicts.join(" and ")} disagree`);
  }

  return {
    pass: true,
    cargo,
    input: {
      mode: req.mode as TariffMode,
      origin,
      destination,
      cargo,
      ready_date: req.ready_date,
    },
  };
}

/** Both ends identified, as the codes pricing uses — or the check that failed. */
type Ends = { pass: true; origin: string; destination: string } | Stop;

/** Port (UN/LOCODE) or, for air, listed-airport (IATA) ends, cross-checked against the place text. */
function codedEnds(req: ShipmentRequest): Ends {
  const air = req.mode === "AIR";
  const end = air ? "airport" : "port";
  const codeOf = (p: ShipmentRequest["origin"]): string | null => (air ? (p.iata && isKnownAirport(p.iata) ? p.iata : null) : p.unlocode);
  const origin = codeOf(req.origin);
  const destination = codeOf(req.destination);
  const missingPlaces: RequestField[] = [];
  if (!origin) missingPlaces.push("origin");
  if (!destination) missingPlaces.push("destination");
  if (!origin || !destination) return stop("missing_required_field", missingPlaces, `origin/destination ${end} not identified`);
  if (origin === destination) {
    return stop("ambiguous_request", ["origin", "destination"], "origin and destination are the same place");
  }
  // The model's codes must agree with the place text wherever code can check it (places/resolve.ts).
  const contradicted: RequestField[] = [];
  if (checkPlace(req.origin.raw, origin) === "contradicts") contradicted.push("origin");
  if (checkPlace(req.destination.raw, destination) === "contradicts") contradicted.push("destination");
  if (contradicted.length > 0) {
    return stop("ambiguous_request", contradicted, `${end} code does not match the named place (${contradicted.join(", ")})`);
  }
  return { pass: true, origin, destination };
}

/**
 * Road ends: each needs a road country and a postcode valid for it (ASSUMPTIONS.md L1–L4, L6). A country
 * outside the road countries makes the lane out of scope, decided before asking for a missing end (asking
 * would not help); a missing or malformed postcode is asked for as the end itself (origin/destination);
 * a postcode the email does not contain, or one its place text contradicts (another country or that
 * postcode's town in another country), is ambiguous_request (L44, L74).
 */
function doorEnds(req: ShipmentRequest, text: string): Ends {
  const sides = [["origin", req.origin], ["destination", req.destination]] as const;
  const foreign = sides.filter(([, p]) => p.country !== null && !isRoadCountry(p.country));
  if (foreign.length > 0) {
    const named = foreign.map(([side, p]) => `${side} ${p.country}`).join(", ");
    return stop("out_of_scope_lane", [], `road freight is quoted between ${ROAD_COUNTRIES.join(", ")} only (${named})`);
  }
  const doors: Partial<Record<"origin" | "destination", DoorEnd>> = {};
  for (const [side, p] of sides) {
    const postcode = p.country && p.postcode ? normalizePostcode(p.country, p.postcode) : null;
    if (postcode && isRoadCountry(p.country)) doors[side] = { country: p.country, postcode };
  }
  const { origin, destination } = doors;
  if (!origin || !destination) {
    const missing = sides.filter(([side]) => !doors[side]).map(([side]) => side);
    return stop("missing_required_field", missing, "origin/destination address (country and postcode) not identified");
  }
  const unwritten = sides.filter(([side]) => !postcodeInText(doors[side]!, text)).map(([side]) => side);
  if (unwritten.length > 0) {
    return stop("ambiguous_request", unwritten, `postcode not found in the email (${unwritten.join(", ")})`);
  }
  // The door must agree with the country and town its place text writes (places/resolve.ts).
  const contradicted = sides.flatMap(([side, p]) => {
    const why = doorContradiction(p.raw, doors[side]!);
    return why ? [{ side, why }] : [];
  });
  if (contradicted.length > 0) {
    const named = contradicted.map((c) => `${c.side} ${doorKey(doors[c.side]!)}: place text ${c.why}`).join("; ");
    return stop("ambiguous_request", contradicted.map((c) => c.side), `postcode does not match the named place (${named})`);
  }
  if (doorKey(origin) === doorKey(destination)) {
    return stop("ambiguous_request", ["origin", "destination"], "origin and destination are the same address");
  }
  return { pass: true, origin: doorKey(origin), destination: doorKey(destination) };
}

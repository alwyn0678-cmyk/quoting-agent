import { EQUIPMENT } from "../places/equipment.js";
import { airOversize } from "../modes/air.js";
import { modeModule } from "../modes/modes.js";
import { isKnownAirport } from "../places/airports.js";
import { checkPlace } from "../places/resolve.js";
import { normalizeCargo, type NormalizedCargo } from "../request/normalize.js";
import type { RequestField, ShipmentRequest } from "../request/schema.js";
import type { PriceInput } from "../pricing/engine.js";
import { CONTAINER_MODES, type TariffMode } from "../tariff/model.js";
import type { EscalationReason } from "../reasons.js";
import type { CargoHazards } from "./hazards.js";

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
 * Air ends are airports (P1b): identified by a listed IATA code, never by a UN/LOCODE; every other mode
 * identifies ends by UN/LOCODE.
 */

export type GateOutcome =
  | { pass: true; input: PriceInput; cargo: NormalizedCargo }
  | { pass: false; reason: EscalationReason; missing_fields: RequestField[]; detail: string };

const stop = (reason: EscalationReason, missing_fields: RequestField[], detail: string): GateOutcome => ({
  pass: false,
  reason,
  missing_fields,
  detail,
});

export function gateRequest(req: ShipmentRequest, hazards: CargoHazards): GateOutcome {
  // Special cargo is decided first (review R1): whatever else is missing or out of scope, a DG or
  // temperature-controlled request goes to a specialist, and the reason must say so.
  const cargo = normalizeCargo(req.cargo);
  const reefer = cargo.containers.some((c) => c.iso && EQUIPMENT[c.iso].kind === "reefer");
  const named = hazards.markers.length > 0 ? ` (email mentions: ${hazards.markers.join(", ")})` : "";
  if (req.cargo.dangerous_goods === true || hazards.dangerous_goods) return stop("out_of_scope_cargo", [], `dangerous goods are quoted by a specialist${named}`);
  if (req.cargo.temperature_controlled === true || reefer || hazards.temperature_controlled) {
    return stop("out_of_scope_cargo", [], `temperature-controlled cargo is quoted by a specialist${named}`);
  }

  // A stated door service is decided next: a door end is an address, not a port, so asking for its
  // "port" would be the wrong question (held-out fixture h09). Door legs are not priced yet.
  if (req.service === "DOOR_TO_PORT" || req.service === "PORT_TO_DOOR" || req.service === "DOOR_TO_DOOR") {
    return stop("out_of_scope_service", [], `${req.service} is not quoted yet (port-to-port only)`);
  }
  // Likewise a stated mode that is not priced: its ends may have no seaport code, so asking for the
  // "port" would be the wrong question (live gate m20). An UNKNOWN mode is still asked after the places.
  if (req.mode !== "UNKNOWN" && !modeModule(req.mode)) return stop("out_of_scope_mode", [], `${req.mode} is not priced yet`);
  const air = req.mode === "AIR";
  const end = air ? "airport" : "port";
  const codeOf = (p: ShipmentRequest["origin"]): string | null => (air ? (p.iata && isKnownAirport(p.iata) ? p.iata : null) : p.unlocode);
  const origin = codeOf(req.origin);
  const destination = codeOf(req.destination);
  const missingPlaces: RequestField[] = [];
  if (!origin) missingPlaces.push("origin");
  if (!destination) missingPlaces.push("destination");
  if (missingPlaces.length > 0) return stop("missing_required_field", missingPlaces, `origin/destination ${end} not identified`);
  if (origin === destination) return stop("ambiguous_request", ["origin", "destination"], "origin and destination are the same place");
  // The model's codes must agree with the place text wherever code can check it (places/resolve.ts).
  const contradicted: RequestField[] = [];
  if (checkPlace(req.origin.raw, origin!) === "contradicts") contradicted.push("origin");
  if (checkPlace(req.destination.raw, destination!) === "contradicts") contradicted.push("destination");
  if (contradicted.length > 0) return stop("ambiguous_request", contradicted, `${end} code does not match the named place (${contradicted.join(", ")})`);

  if (req.mode === "UNKNOWN") return stop("missing_required_field", ["mode"], "transport mode not stated");
  const mod = modeModule(req.mode);
  if (!mod) return stop("out_of_scope_mode", [], `${req.mode} is not priced yet`);

  if (req.service === "UNKNOWN") return stop("missing_required_field", ["service"], "service (port/door) not clear");

  const oversize = air ? [...new Set([...cargo.oversize, ...airOversize(cargo)])] : cargo.oversize;
  if (oversize.length > 0) return stop("request_too_large", [], `implausible total ${oversize.join(" and ")}`);
  // Loose-cargo modes price weight and volume only: a container or ULD line ("40HC", "AKE") is equipment
  // they do not price, so it escalates rather than being dropped (review A).
  if (!CONTAINER_MODES.has(req.mode) && cargo.containers.length > 0) {
    return stop("out_of_scope_container", ["containers"], `${req.mode} does not price container or ULD lines`);
  }

  const missing = mod.missingFields(cargo);
  if (missing.length > 0) return stop("missing_required_field", missing, `missing: ${missing.join(", ")}`);
  if (cargo.conflicts.length > 0) return stop("conflicting_cargo", cargo.conflicts, `stated and derived ${cargo.conflicts.join(" and ")} disagree`);

  return {
    pass: true,
    cargo,
    input: {
      mode: req.mode as TariffMode,
      origin: origin!,
      destination: destination!,
      cargo,
      ready_date: req.ready_date,
    },
  };
}

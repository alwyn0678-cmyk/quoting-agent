import { gateRequest } from "../packages/core/src/gate/gate.js";
import { scanEmailHazards } from "../packages/core/src/gate/hazards.js";
import { price } from "../packages/core/src/pricing/engine.js";
import { toMajorString } from "../packages/core/src/money/money.js";
import type { ShipmentRequest } from "../packages/core/src/request/schema.js";
import { offlineTenant } from "../packages/agents/src/pipeline/tenant.js";
import { place } from "../packages/agents/src/pipeline/testing.js";
import { goldCargo, type Fixture, type GoldPlace } from "./score.js";

/**
 * Engine-derived expectations. Each fixture's `expected.extraction` is the GOLD reading of its email;
 * pricing that gold request on the fixture's tenant and date gives the outcome a perfect extractor
 * would reach. Stored expectations must equal this derivation (expectations.test.ts), so a tariff or
 * engine change can never silently leave a stale expected total in the golden set.
 */

/** A gold end as a request place: a UN/LOCODE, an airport identified by its IATA code (air), or a road
 *  door by its country and canonical postcode (road). */
function goldPlace(end: GoldPlace | undefined): ShipmentRequest["origin"] {
  if (end !== null && typeof end === "object") {
    if ("country" in end) return { raw: end.postcode ?? "", unlocode: null, iata: null, country: end.country, postcode: end.postcode };
    return { raw: end.iata, unlocode: null, iata: end.iata, country: null, postcode: null };
  }
  return place(end ?? "", end ?? null);
}

/** Road is door to door: a gold road reading that states no service reads as DOOR_TO_DOOR (the gate
 *  treats an unstated road service the same way, ASSUMPTIONS.md L5); anything else as port to port. */
const ROAD_MODES = new Set(["LTL", "FTL"]);

export function goldRequest(f: Fixture): ShipmentRequest {
  const x = f.expected.extraction;
  return {
    mode: (x.mode ?? "UNKNOWN") as ShipmentRequest["mode"],
    service: (x.service ?? (ROAD_MODES.has(x.mode ?? "") ? "DOOR_TO_DOOR" : "PORT_TO_PORT")) as ShipmentRequest["service"],
    origin: goldPlace(x.origin),
    destination: goldPlace(x.destination),
    cargo: goldCargo(x),
    incoterm: null,
    ready_date: x.ready_date ?? null,
    requester_name: null,
    requester_company: null,
    field_confidence: [],
    overall_confidence: 1,
    injection_detected: false,
    model_notes: { missing: [], conflicting: [] },
  };
}

export type Derived =
  | { decision: "quote"; quote: { currency: string; total: string; options: number; totals: string[] } }
  | { decision: "escalate"; escalation_reason: string };

/** Gate + price the gold request on the fixture's tenant and as-of date (no model involved). The gate
 *  sees the same hazard scan of the email as production, so a flagged quote fixture cannot derive. */
export async function derive(f: Fixture): Promise<Derived> {
  const gate = gateRequest(goldRequest(f), scanEmailHazards(f.input));
  if (!gate.pass) return { decision: "escalate", escalation_reason: gate.reason };
  const { tenant, tariffs } = offlineTenant(f.tenant);
  const snapshot = await tariffs.snapshot(tenant.id, { mode: gate.input.mode, origin: gate.input.origin, destination: gate.input.destination });
  const r = price(gate.input, snapshot, tenant.pricing(f.as_of));
  if (r.kind === "unpriceable") return { decision: "escalate", escalation_reason: r.reason };
  const totals = r.presented.map((id) => toMajorString(r.candidates.find((c) => c.id === id)!.totals.quote));
  return { decision: "quote", quote: { currency: r.quote_currency, total: totals[0]!, options: r.presented.length, totals } };
}

/** Fixtures whose gold reading is complete enough to derive: every quote, plus escalations decided
 *  at the pricing stage (lane, expiry, and road's question whether the goods stack — asked only when it
 *  changes the chargeable weight) — those after a gate check are asserted by the gate tests. */
export function isDerivable(f: Fixture): boolean {
  return (
    f.expected.decision === "quote" ||
    ["out_of_scope_lane", "rate_expired", "rate_not_yet_valid"].includes(f.expected.escalation_reason ?? "") ||
    (f.expected.missing_fields ?? []).includes("stackable")
  );
}

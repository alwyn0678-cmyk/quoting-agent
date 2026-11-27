import { RATE_CARD, isPriceableMode, type RateCard } from "./rate-card.js";
import { RateQuoteSchema, rateContainerTypeSchema, type RateQuote } from "./schemas.js";

/**
 * The legacy (v1) whole-EUR rate-card engine. Production prices through packages/core; this engine is
 * kept only as the parity ORACLE that proves legacy cards price identically there
 * (sources/legacy-card.test.ts, rate-sheet-roundtrip.test.ts) and as the source of the v1 quote
 * snapshots the dashboard still renders (apps/web dashboard tests). Whole-EUR integer arithmetic;
 * unknown lane/mode/container is rejected, never extrapolated.
 */

export interface PriceRequest {
  origin_port_code: string | null;
  destination_port_code: string | null;
  mode: string;
  container_type: string | null;
  container_qty: number | null;
}

/** Thrown when a request cannot be priced. The engine refuses rather than fabricate (T5). */
export class UnpriceableRequestError extends Error {
  constructor(
    public readonly reason:
      | "out_of_scope_mode"
      | "out_of_scope_lane"
      | "out_of_scope_container"
      | "invalid_quantity",
    message: string,
  ) {
    super(message);
    this.name = "UnpriceableRequestError";
  }
}

export function priceQuote(req: PriceRequest, card: RateCard = RATE_CARD): RateQuote {
  if (!isPriceableMode(req.mode)) {
    throw new UnpriceableRequestError("out_of_scope_mode", `mode '${req.mode}' is not priceable`);
  }
  if (card.mode !== req.mode) {
    throw new UnpriceableRequestError(
      "out_of_scope_mode",
      `card mode '${card.mode}' does not match request mode '${req.mode}'`,
    );
  }

  const lane = `${req.origin_port_code ?? "?"}-${req.destination_port_code ?? "?"}`;
  if (lane !== card.supported_lane) {
    throw new UnpriceableRequestError("out_of_scope_lane", `lane '${lane}' is not in the rate card`);
  }

  const parsedType = rateContainerTypeSchema.safeParse(req.container_type);
  if (!parsedType.success) {
    throw new UnpriceableRequestError(
      "out_of_scope_container",
      `container_type '${req.container_type}' is not priceable`,
    );
  }

  if (req.container_qty === null || !Number.isInteger(req.container_qty) || req.container_qty < 1) {
    throw new UnpriceableRequestError("invalid_quantity", `container_qty '${req.container_qty}' is invalid`);
  }

  const containerType = parsedType.data;
  const base = card.base_per_container[containerType];
  if (base === undefined) {
    throw new UnpriceableRequestError(
      "out_of_scope_container",
      `container_type '${containerType}' is not priced on lane '${card.supported_lane}'`,
    );
  }
  const surchargeSum = card.surcharges.reduce((sum, s) => sum + s.amount_per_container, 0);
  const perShipmentSum = card.per_shipment_fees.reduce((sum, f) => sum + f.amount, 0);
  const all_in_total = req.container_qty * (base + surchargeSum) + perShipmentSum;

  // Parse through the schema so the engine's output is schema-guaranteed (ties Task 2 + 3).
  return RateQuoteSchema.parse({
    currency: "EUR",
    lane: card.supported_lane,
    rate_card_version: card.version,
    container_type: containerType,
    container_qty: req.container_qty,
    base_per_container: base,
    surcharges: card.surcharges,
    per_shipment_fees: card.per_shipment_fees,
    all_in_total,
    validity_through: card.validity_through,
  });
}

/** The in-repo demo card (RATE_CARD) behind an async `price()`; pass `card` to price another card. */
export class StaticCardRateEngine {
  constructor(private readonly card: RateCard = RATE_CARD) {}

  async price(req: PriceRequest, card?: RateCard | null): Promise<RateQuote> {
    return priceQuote(req, card ?? this.card);
  }
}

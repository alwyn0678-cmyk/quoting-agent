import { z } from "zod";
import { toMajorString, type Money } from "../../../core/src/money/money.js";
import type { Quantities } from "../../../core/src/modes/modes.js";
import { assumptionLines, cargoText, chargeLabel, lineQuantityText, optionNotes, routeLine } from "../../../core/src/draft/present.js";
import { carrierLabel, DraftChoiceSchema, draftLocale, isItemized, type TenantPresentation } from "../../../core/src/draft/render.js";
import { ESCALATION_REASONS, type EscalationReason } from "../../../core/src/reasons.js";
import { ShipmentRequestSchema, RequestFieldSchema, type ShipmentRequest } from "../../../core/src/request/schema.js";
import type { PricingResult, RouteOption } from "../../../core/src/pricing/types.js";
import type { Wire } from "../../../core/src/pricing/wire.js";

/**
 * The agent's output contract (v2) and the two browser-safe projections derived from it by ALLOWLIST:
 *  - QuoteViewV2: presented options with sell amounts per line, totals, validity, transit, FX notes.
 *  - OutcomeDetailPublic: reason, missing fields, option counts.
 * Never in a projection: BUY costs, per-unit rates, margin rule ids, tariff ids/hashes/source refs,
 * unpresented candidates, the trace. The full pricing result goes only to service-role storage
 * (quote_internals). A test asserts no sensitive key appears in either projection.
 */

const MoneyWire = z.object({ minor: z.string().regex(/^\d+$/), currency: z.string().length(3) }).strict();
const moneyWire = (m: Money) => ({ minor: m.minor.toString(), currency: m.currency });

export const QuoteLineViewSchema = z
  .object({
    code: z.string(),
    label: z.string(),
    quantity: z.string(),
    sell: MoneyWire,
  })
  .strict();

export const QuoteOptionViewSchema = z
  .object({
    option_id: z.string(),
    carrier_label: z.string().nullable(),
    mode: z.string(),
    route: z.string(),
    transit_days: z.number().int().nullable(),
    valid_until: z.string(),
    /** The email's lines under this option's heading (present.ts optionNotes): its own cargo line when
     *  it differs from the quote's, and "Rated at … kg (higher weight break)". */
    notes: z.array(z.string()),
    /** false for cost-based offers unless the tenant opted in: lines is then empty (no amounts that
     *  would reveal buy prices) and `included` names the charges. Mirrors the customer email. */
    itemized: z.boolean(),
    lines: z.array(QuoteLineViewSchema),
    included: z.array(z.string()),
    total: MoneyWire,
    fx_notes: z.array(z.object({ from: z.string(), to: z.string(), source: z.string(), as_of: z.string() }).strict()),
  })
  .strict();

export const QuoteViewV2Schema = z
  .object({
    quote_version: z.literal(2),
    quote_currency: z.string().length(3),
    /** The email's cargo summary (present.ts cargoText of the first presented option). */
    cargo: z.string(),
    options: z.array(QuoteOptionViewSchema).min(1),
    /** Code-rendered assumptions the quote rests on (spec §15.3), as stated in the customer email. */
    assumptions: z.array(z.string()),
    /** Hosted runs: the company settings version the quote was priced with (P3a-1). Absent offline. */
    settings_version: z.number().int().min(1).optional(),
  })
  .strict();
export type QuoteViewV2 = z.infer<typeof QuoteViewV2Schema>;

export const OutcomeDetailPublicSchema = z
  .object({
    reason: z.enum(ESCALATION_REASONS).nullable(),
    missing_fields: z.array(RequestFieldSchema),
    options_presented: z.number().int().nonnegative(),
    candidates: z.number().int().nonnegative(),
    /** false when the run's models or call parameters differ from the evaluated setup (the cassettes
     *  and golden set): the run still happens, but is marked as never evaluated (review R1). */
    evaluated: z.boolean(),
    /** Hosted runs: the company settings version the run used (P3a-1) — persisted on the request and its audit row. */
    settings_version: z.number().int().min(1).optional(),
  })
  .strict();
export type OutcomeDetailPublic = z.infer<typeof OutcomeDetailPublicSchema>;

/** Keys that must never appear in a browser-visible projection (checked by test). */
export const SENSITIVE_KEYS = ["buy", "rate", "margin_rule_id", "tariff_id", "content_hash", "source_ref", "rate_line_id", "trace", "candidates_detail", "offer_key"];

/** The view is English (the reviewer's language); its numbers use the tenant locale when it is English. */
const VIEW_LANGUAGE = "en";

function optionView(o: RouteOption, tenant: TenantPresentation, locale: string, summary: Quantities): z.infer<typeof QuoteOptionViewSchema> {
  const leg = o.legs[0]!;
  // Route, notes, labels and quantities from the same helpers the customer email uses (draft/present.ts).
  const all = [
    ...o.legs.flatMap((g) => g.lines.map((l) => ({ l, label: chargeLabel(l, VIEW_LANGUAGE, g) }))),
    ...o.adjustments.map((l) => ({ l, label: chargeLabel(l, VIEW_LANGUAGE) })),
  ];
  const itemized = isItemized(o, tenant);
  return {
    option_id: o.id,
    carrier_label: carrierLabel(o, tenant),
    mode: leg.mode,
    // The email's route line (road names each door's town from postcode data and adds "door to door").
    route: routeLine(leg, VIEW_LANGUAGE),
    transit_days: o.transit_days,
    valid_until: o.valid_until,
    notes: optionNotes(o, summary, VIEW_LANGUAGE, locale),
    itemized,
    lines: itemized
      ? all.map(({ l, label }) => ({ code: l.code, label, quantity: lineQuantityText(l, VIEW_LANGUAGE, locale), sell: moneyWire(l.sell) }))
      : [],
    included: [...new Set(all.map(({ label }) => label))],
    total: moneyWire(o.totals.quote),
    fx_notes: o.fx_conversions
      .filter((r) => r.kind === "SELL")
      .map((r) => ({ from: r.from, to: r.to, source: r.source.toUpperCase().startsWith("ECB") ? "ECB reference rates" : "reference rates", as_of: r.as_of })),
  };
}

export function buildQuoteView(result: Extract<PricingResult, { kind: "priced" }>, tenant: TenantPresentation, request: ShipmentRequest): QuoteViewV2 {
  const presented = result.presented.map((id) => result.candidates.find((c) => c.id === id)!);
  const locale = draftLocale(tenant.locale, VIEW_LANGUAGE);
  const leg0 = presented[0]!.legs[0]!;
  const summary = leg0.quantities;
  return QuoteViewV2Schema.parse({
    quote_version: 2,
    quote_currency: result.quote_currency,
    cargo: cargoText(summary, VIEW_LANGUAGE, locale, leg0.mode),
    options: presented.map((o) => optionView(o, tenant, locale, summary)),
    assumptions: assumptionLines(VIEW_LANGUAGE, request, presented[0]!.legs[0]!.mode),
  });
}

/** A wire amount as a major-unit decimal string ("693000" EUR → "6930.00"), exactly. */
export function majorOf(m: z.infer<typeof MoneyWire>): string {
  return toMajorString({ minor: BigInt(m.minor), currency: m.currency as Money["currency"] });
}

/** The first (lowest) presented option's total, in major units. */
export function majorTotal(view: QuoteViewV2): string {
  return majorOf(view.options[0]!.total);
}

/** The quotes-table row (v2, migration 0021): summary columns + the sell-only view as the snapshot.
 *  Totals and validity summarise the FIRST presented option (lowest total); the view holds them all. */
export interface QuoteRowV2 {
  quote_version: 2;
  mode: string;
  currency: string;
  total_minor: string;
  option_count: number;
  breakdown_snapshot: QuoteViewV2;
  validity_through: string;
}

export function quoteRowV2(view: QuoteViewV2): QuoteRowV2 {
  const first = view.options[0]!;
  return {
    quote_version: 2,
    mode: first.mode,
    currency: view.quote_currency,
    total_minor: first.total.minor,
    option_count: view.options.length,
    breakdown_snapshot: view,
    validity_through: first.valid_until,
  };
}

export const DraftOutSchema =z.object({ subject: z.string(), body: z.string() }).strict();

export const AgentOutputV2Schema = z
  .object({
    version: z.literal(2),
    decision: z.enum(["quote", "escalate"]),
    escalation_reason: z.enum(ESCALATION_REASONS).nullable(),
    missing_fields: z.array(RequestFieldSchema),
    detail: z.string(),
    /** null only when the email could not be extracted at all (e.g. request_too_large). */
    extraction: ShipmentRequestSchema.nullable(),
    injection_flag: z.boolean(),
    /** Full canonical pricing result (internal: costs, margins, candidates, trace). */
    pricing: z.custom<Wire>().nullable(),
    quote_view: QuoteViewV2Schema.nullable(),
    outcome: OutcomeDetailPublicSchema,
    draft: DraftOutSchema.nullable(),
    /** Fingerprint of the prompts + output schemas that produced this run (observability.ts). */
    prompt_version: z.string(),
    /** The model's closed style choices (language, formality, intro, closing); null if not reached. */
    draft_style: DraftChoiceSchema.nullable(),
    usage: z
      .object({
        model: z.string(),
        input_tokens: z.number().int().nonnegative(),
        output_tokens: z.number().int().nonnegative(),
        est_cost_usd: z.number().nonnegative().nullable(),
      })
      .strict(),
  })
  .strict()
  .superRefine((o, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", message });
    if (o.decision === "quote" && (!o.quote_view || !o.draft || o.escalation_reason !== null)) bad("a quote needs quote_view + draft and no reason");
    if (o.decision === "escalate" && (o.quote_view !== null || o.draft !== null || o.escalation_reason === null)) bad("an escalation has a reason and no quote_view/draft");
  });
export type AgentOutputV2 = z.infer<typeof AgentOutputV2Schema>;
export type { EscalationReason };

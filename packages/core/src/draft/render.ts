import { z } from "zod";
import { exponentOf, toMajorString, type Money } from "../money/money.js";
import type { Quantities } from "../modes/modes.js";
import type { ShipmentRequest } from "../request/schema.js";
import type { PricingResult, RouteOption } from "../pricing/types.js";
import { ROAD_MODES } from "../tariff/model.js";
import { LANGUAGES, phrase, type Language } from "./phrasebook.js";
import {
  assumptionLines, cargoText, chargeLabel, formatDate, intlLocale, lineQuantityText, modeText, optionNotes, routeLine, routeText, summaryLabel, transitText,
} from "./present.js";

export { SUPPORTED_LOCALES } from "./present.js";

/**
 * Quote drafts are written ENTIRELY by code (spec §17.6). The model's only drafting output is a closed
 * set of choices — language, formality, intro and closing — so no model free text can state a price,
 * a quantity, a discount or a commitment, by construction rather than by denylist.
 * Inserted values are: canonical (UN/LOCODE port and IATA airport labels, road door keys with their town from
 * public postcode data, phrasebook charge and mode names, engine numbers),
 * TRUSTED tenant configuration (signature, terms name, carrier label registry — admin-authored), or a
 * TRUSTED contact name supplied by the caller from customer records (never email text; P3). Customer
 * text shows sell amounts per charge line and totals — never BUY costs, raw per-unit rate fields,
 * tariff descriptions or tariff carrier strings.
 */

export const DraftChoiceSchema = z
  .object({
    language: z.enum(LANGUAGES),
    formality: z.enum(["formal", "informal"]),
    intro: z.enum(["thanks_for_request", "thanks_for_interest", "following_up"]),
    closing: z.enum(["questions_welcome", "look_forward", "book_invite"]),
  })
  .strict();
export type DraftChoice = z.infer<typeof DraftChoiceSchema>;

export interface TenantPresentation {
  name: string;
  /** Number/date formatting locale — must be one of SUPPORTED_LOCALES. */
  locale: string;
  /** Trusted, admin-authored; multi-line; sanitised line by line. */
  signature: string;
  /** Trusted, admin-authored name of the tenant's trading conditions. */
  terms_ref: string | null;
  /** Trusted, owner-authored registry: tariff carrier key → display label (hosted: company_settings.carrier_labels,
   *  validated; never the tariff's own text, which is untrusted). Carriers not listed are not named; road
   *  options name none (carrierLabel). */
  carrier_labels: Readonly<Record<string, string>>;
  /**
   * Show per-line amounts on COST-BASED (BUY) offers. Default false: a line sold at cost (e.g. a
   * pass-through local charge) or at a uniform markup reveals the forwarder's buy price, so those
   * options show the included charges by name and the option total only. SELL tariffs are always
   * itemised (their lines are already customer prices). An explicit, admin-owned commercial choice.
   */
  itemize_cost_based?: boolean;
}

/** Whether an option's lines may be shown with amounts (see TenantPresentation.itemize_cost_based). */
export function isItemized(o: Pick<RouteOption, "price_kind">, tenant: Pick<TenantPresentation, "itemize_cost_based">): boolean {
  return o.price_kind === "SELL" || tenant.itemize_cost_based === true;
}

/** Number/date locale for a draft: the tenant's when it is in the draft's language, else that
 *  language's default — an English reply never shows "USD 584,47". */
const LANGUAGE_LOCALE: Record<Language, string> = { en: "en-GB", nl: "nl-NL", de: "de-DE", es: "es-ES", pt: "pt-BR", zh: "zh-CN" };
export function draftLocale(tenantLocale: string, lang: Language): string {
  return tenantLocale.split("-")[0] === lang ? tenantLocale : LANGUAGE_LOCALE[lang];
}

/** One printable line: NFKC-normalised; every control (Cc) and format (Cf) character removed. */
export function sanitizeLine(s: string | null | undefined, max = 120): string {
  if (!s) return "";
  const clean = s
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\{\{|\}\}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // the cap counts characters (code points), so an astral character is never cut in half
  return Array.from(clean).slice(0, max).join("");
}

/** A plain personal name (letters, spaces, apostrophes, hyphens, periods; ≤ 40) — otherwise null. */
export function safeName(s: string | null | undefined): string | null {
  const t = sanitizeLine(s, 200);
  return /^[\p{L}][\p{L} .'-]{0,39}$/u.test(t) ? t : null;
}

export function formatMoney(m: Money, locale: string): string {
  const exp = exponentOf(m.currency);
  const nf = new Intl.NumberFormat(intlLocale(locale), { minimumFractionDigits: exp, maximumFractionDigits: exp });
  // Intl formats decimal STRINGS exactly (no float conversion).
  return `${m.currency} ${nf.format(toMajorString(m) as unknown as number)}`;
}

/** The carrier an option names: the tenant's own label for it (trusted registry; a carrier not listed is
 *  not named) — on sea and air options only. A road option is sold as the forwarder's own network, so the
 *  haulier it subcontracts is never named (ASSUMPTIONS.md L75). */
export function carrierLabel(o: Pick<RouteOption, "carrier" | "legs">, tenant: Pick<TenantPresentation, "carrier_labels">): string | null {
  if (o.legs.some((leg) => ROAD_MODES.has(leg.mode))) return null;
  return Object.hasOwn(tenant.carrier_labels, o.carrier) ? tenant.carrier_labels[o.carrier]! : null;
}

function optionBlock(o: RouteOption, n: number, lang: Language, tenant: TenantPresentation, locale: string, quoteCurrency: string, summary: Quantities): string {
  const label = carrierLabel(o, tenant);
  const carrier = label ? sanitizeLine(label, 40) : null;
  const head = [
    `${phrase(lang, "option")} ${n}${carrier ? ` · ${carrier}` : ""}`,
    o.transit_days !== null ? transitText(o.transit_days, lang) : null,
    phrase(lang, "valid_until", { date: formatDate(o.valid_until, locale) }),
  ]
    .filter(Boolean)
    .join(" · ");
  const all = [...o.legs.flatMap((leg) => leg.lines.map((l) => ({ l, label: chargeLabel(l, lang, leg) }))), ...o.adjustments.map((l) => ({ l, label: chargeLabel(l, lang) }))];
  const lines = isItemized(o, tenant)
    ? all.map(({ l, label }) => {
        const q = lineQuantityText(l, lang, locale);
        return `  - ${label}${q ? ` (${q})` : ""}: ${formatMoney(l.sell, locale)}`;
      })
    : [`  ${phrase(lang, "includes")}: ${[...new Set(all.map(({ label }) => label))].join(", ")}`];
  const total = `  ${phrase(lang, "total")}: ${formatMoney(o.totals.quote, locale)}`;
  const fx = o.fx_conversions
    .filter((r) => r.kind === "SELL")
    .map(
      (r) =>
        `  (${phrase(lang, "fx_note", {
          from: r.from,
          to: quoteCurrency,
          source: phrase(lang, r.source.toUpperCase().startsWith("ECB") ? "fx_source_ecb" : "fx_source_other"),
          date: formatDate(r.as_of, locale),
        })})`,
    );
  const notes = optionNotes(o, summary, lang, locale).map((t) => `  ${t}`);
  return [head, ...notes, ...lines, total, ...fx].join("\n");
}

export function renderQuoteEmail(args: {
  choice: DraftChoice;
  tenant: TenantPresentation;
  request: ShipmentRequest;
  result: Extract<PricingResult, { kind: "priced" }>;
  /** A contact name from trusted customer records — never text taken from the email. */
  trusted_name?: string | null;
}): { subject: string; body: string } {
  const choice = DraftChoiceSchema.parse(args.choice);
  const { tenant, request, result } = args;
  intlLocale(tenant.locale);
  const lang = choice.language;
  const locale = draftLocale(tenant.locale, lang);
  const presented = result.presented.map((id) => result.candidates.find((c) => c.id === id));
  if (presented.length === 0 || presented.some((o) => !o || o.legs.length === 0)) {
    throw new Error("render: presented options are missing or malformed");
  }
  const options0 = presented as RouteOption[];
  // The priced ends (the gate's codes: UN/LOCODEs, IATA codes for air, door keys for road), never the email's text.
  const leg0 = options0[0]!.legs[0]!;
  const route = routeText(leg0);
  const summaryQ = leg0.quantities;
  const cargo = cargoText(summaryQ, lang, locale, leg0.mode);

  const name = safeName(args.trusted_name ?? null);
  const greeting = phrase(lang, `greeting_${choice.formality}${name ? "_named" : ""}`, { name: name ?? "" });
  const summary = [
    `${summaryLabel("route", leg0.mode, lang)}: ${routeLine(leg0, lang)}`,
    `${summaryLabel("mode", leg0.mode, lang)}: ${modeText(request.mode, lang)} · ${phrase(lang, "cargo")}: ${cargo}`,
    [
      request.incoterm ? `${phrase(lang, "incoterm")}: ${request.incoterm}` : null,
      request.ready_date ? `${phrase(lang, "ready")}: ${formatDate(request.ready_date, locale)}` : null,
    ]
      .filter(Boolean)
      .join(" · ") || null,
  ]
    .filter(Boolean)
    .join("\n");
  const options = options0.map((o, i) => optionBlock(o, i + 1, lang, tenant, locale, result.quote_currency, summaryQ)).join("\n\n");
  const notes = [...assumptionLines(lang, request, options0[0]!.legs[0]!.mode), tenant.terms_ref ? phrase(lang, "terms", { terms: sanitizeLine(tenant.terms_ref, 80) }) : null]
    .filter(Boolean)
    .map((l) => `• ${l}`)
    .join("\n");
  const signature = tenant.signature
    .split(/\r?\n/)
    .map((l) => sanitizeLine(l, 120))
    .filter(Boolean)
    .slice(0, 8)
    .join("\n");
  const body = [
    greeting,
    phrase(lang, `intro_${choice.intro}`),
    summary,
    options,
    notes,
    phrase(lang, `closing_${choice.closing}`),
    signature,
  ].join("\n\n");
  return { subject: phrase(lang, "subject", { route }), body };
}

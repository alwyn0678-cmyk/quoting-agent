# P1b-1 Air general cargo — design (2026-11-27)

**Owner decisions (2026-11-27):** Phase 1b starts with air (option A); scope = airport-to-airport general
cargo with volumetric weight, weight-break rates + minimum, per-kg surcharges and per-AWB fees; no ULD, no
sea-air, no express (later); worked examples from published sources (research note
`docs/research/air-pricing-worked-examples.md`, rules R1–R19, examples W1–W14, defaults D1–D10). Design
section 1 (how air fits the pipeline) approved.

**Exit test (ROADMAP P1b, air part):** air golden fixtures pass (dev + fresh held-out) and every formula is
tested against the research's worked examples.

Invariants unchanged: the model only extracts (the wire already carries `iata`; no prompt or schema change,
so existing recordings stay valid); code prices; every line has a receipt; any doubt → named escalation.

## 1. Places
- `packages/core/src/places/airports.ts`: a curated list of major airports (IATA code, city, country,
  multilingual names/aliases in the six phrasebook languages), from public data (OurAirports, public domain —
  NOTICE). Only codes in the list are priceable (tariffs reference them).
- For `mode = AIR` the gate identifies ends by `iata` (not `unlocode`): missing or invalid `iata` →
  `missing_required_field` (origin/destination); the code ↔ place-text check (`checkPlace`) covers airports:
  a contradiction → `ambiguous_request`. Same-airport origin/destination → `ambiguous_request`.
- Air service is airport-to-airport = the existing `PORT_TO_PORT`; door services stay out of scope.

## 2. Air quantities (`packages/core/src/modes/air.ts`, pure)
Rules from the research (each pinned by a worked-example test):
- **Required:** total gross weight (stated, or every piece weighed), and volume — piece dimensions or a
  stated total volume. Missing → `missing_required_field` (weight / volume); conflicts follow the existing
  cargo rules (lower bound, 2 % tolerance).
- **Volume weight (D2, D3, D4):** each dimension rounded half-up to a whole unit **in the unit it was given**
  (mm/m converted exactly to cm first; inches stay inches) → piece volume × qty → Σ over the shipment →
  ÷ divisor (tariff data, default 6000 cm³/kg, 366 in³/kg) → truncate to 3 dp → ceiling to the next 0.5 kg.
  Mixed cm and inch pieces in one shipment: convert inches to cm exactly first (logged assumption). A stated
  total volume only: m³ × 10⁶ ÷ 6000 (cft: × 1728 in³ ÷ 366), same truncate + ceiling.
- **Gross weight:** Σ actual (lb converted exactly to kg) → ceiling to the next 0.5 kg.
- **Chargeable weight (R1, R7):** max(gross, volume) — sum vs sum, never per-piece.
- Quantities expose `gross_kg`, `volume_kg`, `chargeable_kg`, `divisor`; the receipt records them.

## 3. Tariff model
- `TariffModeSchema` gains `AIR`. An AIR rate line: airline (carrier), origin/destination airport (`iata`),
  transit days, `volume_divisor` (default 6000), and charges.
- **Freight charge with weight breaks:** basis `PER_KG_CHARGEABLE` with `breaks: [{ min_kg, rate }]` (the
  charge's own `rate` is N from 0 kg) and `min` = M per AWB (D6). `higher_break_rule: true` by default
  (R11; per-line switch).
- **New bases:** `PER_KG_CHARGEABLE` and `PER_KG_GROSS` (flat rate per kg, optional `min`/`max`); per-AWB fees
  use the existing `PER_SHIPMENT`; `PCT_OF` as today. Air lines refuse container/W/M bases and vice versa.
- **Loader checks (strict, fail closed → `tariff_config_error`):** break minimums strictly increasing and > 0,
  rates non-increasing across N → breaks (D5: the min() rule is only safe on monotonic tariffs), M ≥ 0,
  divisor > 0, breaks only on `PER_KG_CHARGEABLE` freight. Charge codes follow IATA 600a other-charge codes
  in the mock world (MYC fuel, SCC security, AWC AWB fee — D10; `XDC` is war risk, not security).

## 4. Pricing (engine + guard)
- **Freight (D5):** `freight = max(M, min over eligible breaks b of round(max(CW, min_b) × rate_b))`, where a
  break b is eligible when CW ≥ min_b, or (higher-break rule on) any higher break; switch to a higher break
  only when its total is **strictly** lower; a tie keeps the actual-weight break. Each product rounds once
  to the currency minor unit with the engine's existing rule. The receipt names the break used, the rated
  weight (e.g. 300.0 kg when bumped) and whether M applied.
- **Surcharges (D7, D8):** `PER_KG_CHARGEABLE` uses the physical chargeable weight (not the bumped rated
  weight — invented, research O3); `PER_KG_GROSS` uses the 0.5-kg-rounded gross (invented, O5); min/max
  clamps; per-kg surcharges still apply when M applies (invented, O4).
- **Guard:** recomputes every air line from the tariff by brute force over all breaks (independent of the
  engine's selection), the chargeable-weight quantities from the request, and the existing invariants.
- **Pricing date (D9):** unchanged — the request's ready date (else as-of) against tariff validity.
- Out of scope → escalate: lb-rated tariffs, per-piece charges, mixed commodity groups, ULD.

## 5. Draft and dashboard
- Phrasebook (6 locales): one cargo line for air — "Chargeable weight 293.0 kg (gross 259.0 kg, volume
  293.0 kg)" — plus "rated at 300.0 kg (higher weight break)" when bumped; airline name only where the tenant
  shows carriers; transit days. Charges keep the existing label/receipt projection; cost-based options keep
  the no-itemisation rule.
- Dashboard view (`output.ts`) uses the shared `present.ts` helpers, so email and dashboard say the same.

## 6. Mock world, CLI, evals
- Air tariffs (fictional airlines, INVENTED 2026 bands, logged) for: Linkport AMS→JFK and AMS→SIN; Kopjeveld
  JNB→LHR and JNB→AMS; Prairiegate ORD→FRA and LAX→NRT. Margins per tenant rules (an AIR margin rule each).
- Fixture **m20** (JNB→LHR) becomes a quote: expectation updated with the reason in the commit.
- New dev fixtures: volume wins (multi-piece), gross wins, higher-break bump, missing dimensions (ask), inch
  dimensions, air DG (lithium → specialist), an injection on an air request. New held-out fixtures (x13+),
  written before any live run. Totals engine-derived from hand-written gold readings.
- Live: record only the new fixtures, then pass^3 on them; replay exact on all.

## Assumptions to log (ASSUMPTIONS.md)
Divisors and rounding (R3–R5, D2–D3, VERIFIED/SECONDARY as in the note), break rule (R11, VERIFIED),
monotonic-rates requirement (D5, design), surcharge bases on physical CW / rounded gross and M interaction
(O3–O5, INVENTED), mixed-unit conversion (INVENTED), airport list provenance, mock air rates (INVENTED).

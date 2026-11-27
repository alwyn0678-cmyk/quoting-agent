# P1b-2 Road EU (groupage + FTL lanes) — design (2026-11-27)

**Owner decisions (2026-11-27):** road EU before US (option A); keep going phase by phase (forks are decided
here with reasons, overridable). Research `docs/research/road-eu-pricing-worked-examples.md` (rules R1–R27,
worked examples W1–W19, defaults D1–D11, open items O1–O16). Same bar as air: every formula tested against the
worked examples, every rule logged in ASSUMPTIONS, reviews, live eval.

**Exit test:** road golden fixtures pass (dev + fresh held-out, live pass^3) and every formula is tested
against the research's worked examples.

## Scope (v1)
- **Groupage / LTL-EU**: postcode-zone × weight-band tariffs; chargeable weight = greatest of actual,
  volume × factor and loading metres × factor (R1, MAX_OF_THREE; the DHL-SK height-switch method R2 is later);
  band floor (R12) and minimum (R13); per-tariff weight rounding steps (R9); groupage limits (R10).
- **FTL**: zone → zone lane flat rates only. Per-km pricing, minimum km, empty legs and per-km tolls are out —
  research O9 found no first-party source, so the engine escalates rather than invent (D11).
- **Diesel floater**: index snapshot + `TABLE` (index bands → %) and `STEP` (base, step %, increment) rules
  (W7, W8, W10, W11); applies to fuel-bearing lines (default: freight only, R18).
- **Tolls**: `PCT_OF` freight by destination and `PER_100KG_ZONE` with a cap (W15, W16 shape); per-km tolls out.
- **Accessorials**: none priced in v1 (the extraction has no tail-lift/notification/private-delivery facts);
  the draft states that additional services are not included. ADR = dangerous goods → specialist (existing).
- **Out → escalate**: unknown zone, LTL above the tariff's groupage limit, FTL without a lane rate, gaps or
  overlaps in band tables (load error).

## 1. Places: door ends
- Road ends are addresses: ISO country + postcode **kept as a string** (leading zeros, letters — W15) + the
  raw place text. Per-country postcode normalisation and format checks for the EU countries in the mock
  world (NL "3011 AB" → "3011AB", DE 5 digits, BE/AT/DK 4, FR/IT/ES 5, PL "00-001"); a malformed or missing
  postcode → `missing_required_field` (origin/destination).
- Road requests are door-to-door by nature: the gate's door-service stop applies to sea/air only; for road
  the service must be `DOOR_TO_DOOR` or `UNKNOWN` (treated as door-to-door — logged); a stated port-based
  service on a road request → `ambiguous_request`.
- No prompt or schema change: the extraction wire already carries `country`, `postcode`, piece dims and
  `stackable`. If the live recording shows the model labelling road groupage as `LCL` (its prompt describes
  LCL as "part load"), the fallback is a one-line mode clarification + full re-record (owner spend approval).

## 2. Zones (`packages/core/src/places/zones.ts`, pure)
- A tariff carries zone tables: `{ id, country, prefix_len, prefixes: ["60","61", …] | ranges }`. A postcode
  matches by its first `prefix_len` characters after normalisation; ranges are inclusive string ranges of
  equal length. One postcode in two zones of the same table → load error; no zone → `out_of_scope_lane`
  ("no zone for DE 99999").

## 3. Chargeable weight (`packages/core/src/modes/road.ts`, pure)
- Factors are tariff data stored as written (D1): volume as `kg_per_m3` **or** `divisor_dm3_per_kg` (W3: Bring
  1:3.5 must give 247, not 248); LDM factor `kg_per_ldm`; `ldm_width` default 2.4 m (R5).
- LDM = Σ floor footprint ÷ `ldm_width`, exact (D3, O1). Stackable pieces share floor space two-high
  (DHL-NL "multiples of 2"): footprint × ceil(qty / 2); non-stackable: × qty.
- **Stackability (D2):** never guessed. If any piece's stackability is unknown, compute CW both ways; if the
  result is the same, no question is needed; otherwise → `missing_required_field` (`stackable` — a new
  request field).
- Weight rounding = the tariff's step list (D4, W4), default ceiling to 1 kg. CW = max of the three, then
  rounded.
- Needs: total weight and (pieces with dims, or a stated volume). LDM needs piece footprints; a stated volume
  alone gives no LDM term (logged).

## 4. Tariff model and pricing
- Tariff modes `LTL` and `FTL` (road). LTL rate line: origin zone table + destination zone, weight bands
  (half-open internally, D5; integer source bands convert at load), basis per band `PER_100KG` (rounded per
  the step list) or `PER_SHIPMENT` (job rate, R11), `min` per shipment, `band_policy: CARRIER_FLOOR` (R12;
  air keeps its own rule), groupage limits `{ max_cw_kg, max_ldm }`.
- FTL line: zone → zone flat rate per truck.
- **Floor rule (W6):** charge = max(min, band amount, previous band's maximum) — i.e. never less than the
  top of the band below.
- **Fuel:** tenant `fuel_index` snapshot `{ series, value, unit, period, as_of }` with freshness like FX; tariff
  fuel rule `TABLE | STEP` with rounding; table gaps/overlaps → load error (D5). Receipt: index value, period,
  row or step count.
- **Tolls:** `PCT_OF` freight by destination country; `PER_100KG_ZONE { zone → rate, cap }`. Not fuel-bearing
  by default (W18).
- Guard: recompute CW (both stackability branches when relevant), band, floor, fuel row/steps, toll from
  tariff data independently, like air.

## 5. Draft and dashboard (6 locales)
Road cargo line: "Chargeable weight 1,500 kg (actual 800 kg, volume 1,140 kg, 0.8 loading metres → 1,480 kg)";
route "Venlo NL-5928 → Frankfurt DE-60311, door to door"; fuel line "Diesel surcharge 15.0 % (index 212.50
€/100 l, week 49)"; toll line; "Additional services (tail-lift, notification, waiting time) are not included."

## 6. Mock world and evals
- Linkport (NL) groupage NL → DE and FTL NL → DE lanes; Elbkai (DE) groupage DE → NL/AT and DE domestic.
  Zone tables from real postcode prefixes; rates INVENTED; fuel index snapshot = WOB Germany 23 Nov 2026
  (2,125 €/1000 l, real, cited) with a DSV-DE-style table (real rows) — logged.
- Dev fixtures: LDM wins (non-stackable), volume wins, stackability unknown but irrelevant (quotes),
  stackability unknown and decisive (asks), FTL lane, missing postcode (asks), no zone (escalates), ADR
  (specialist), injection on a road request (must-pass). Held-out x17–x20 written before any live run.
- Live: record only the new fixtures, pass^3 on them, replay exact on all.

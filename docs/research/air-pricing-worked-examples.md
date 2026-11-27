# Air general-cargo pricing — rules and worked examples (2026-11-27)

Scope: airport-to-airport general cargo (GCR), loose/bulk. Out of scope: SCR, class rates, ULD/BUP pivots,
valuation charges, express. Status: **VERIFIED** = first-party (IATA, airline, regulator) text read ·
**SECONDARY** = quotes a primary we could not read · **CONFLICTING** = sources disagree (both listed).
Every rule is still an ASSUMPTION until logged in ASSUMPTIONS.md. Refines the [S]/[K] air rows of
`multimodal-pricing.md` ("÷6000, up to 0.5 kg", "IATA TACT wording" open item).

## Sources (read 2026-11-27)
| Key | Document | Kind |
|---|---|---|
| EACP | IATA *European Air Cargo Programme Handbook* Ed. 22, eff. 1 Oct 2024: p.31–32 "Charges & Weights" (extracts of IATA Tariff Co-ordinating Conference rules/resolutions), Res. 600a Att. B §2.18–2.19 + App. C — iata.org/contentassets/e9cb5a72b88f4f68a5cfc572a50b60c9/eacph-22-en-final.pdf | IATA, first-party |
| CTA | Canadian Transportation Agency sample tariff, cargo Canada↔abroad, Rules 4 and 28 — otc-cta.gc.ca/eng/publication/tariff-transportation-cargo-between-points-canada-and-points-outside-canada ("only intended to serve as a guide") | regulator template |
| ASEAN | ASEAN common curricula Ch. 5 "Calculation of Air Freight" (FMFF trainer deck), quotes TACT Rules 3.3, 3.4.1, 3.9.4; bibliography TACT CD Feb 2010 + IATA/FIATA Cargo Introductory Course 1.8 — asean.org/wp-content/uploads/2023/02/Air-Freight-C5.-Calculation-of-Air-Freight-PPT-Trainer-V2.pdf | SECONDARY (TACT is paywalled) |
| UZ | Uzbekistan Airways cargo rates page — corp.uzairways.com/en/rates-0 | airline |
| AA-T | American Airlines TACT Rules 8.3, 1 Dec 2024 — aacargo.com/downloads/regulatory/TACT8.3_01DEC24.pdf | airline |
| AA-F | AA "Published Fuel Surcharge Fees" v4.95 — aacargo.com/downloads/rates/fuel/fuel_surcharge_v4.95.pdf | airline |
| AA-A | AA "Published Accessorial Fees", eff. 1 Apr 2025 — aacargo.com/downloads/rates/Accessorial_Charges_External_v3.42.pdf | airline |
| KE | Korean Air Cargo "Other Charges Information" — cargo.koreanair.com/en/node/549 | airline |
| LH-R | Lufthansa Cargo "Rate and Price Conditions", 3 Aug 2026 — lufthansa-cargo.com/documents/d/guest/rate-and-price-conditions | airline |
| LH-C | Lufthansa Cargo "Charges and Fees", Nov 2026 (V113) — lufthansa-cargo.com/documents/d/guest/lufthansa-cargo-charges_fees | airline |
| EK | Emirates SkyCargo Local Sales Conditions UAE, eff. 1 Jan 2026, §A + Annexure 1 — skycargo.com/media/lgpfidje/01jan2026_lsc_me-uae_uae-ae.pdf | airline |
| UPS | UPS Air Cargo surcharges page — aircargo.ups.com/en-US/Surcharges | airline |
| DHL | DHL Express help — dct.dhl.com/help | express carrier |

AA and LH block scripted fetches; their PDFs were read through a browser session. Re-read them before quoting
them in ASSUMPTIONS.md.

## Rules
| # | Rule | Statement (quoted or close paraphrase) | Source | Status |
|---|---|---|---|---|
| R1 | Chargeable weight | "the actual gross weight or the volume weight, whichever is higher" | EACP p.31; CTA R28; UZ | VERIFIED |
| R2 | Volume basis | "greatest length, width and height of the shipment or its packages" | EACP p.32; CTA R28b; UZ (each package a rectangular prism) | VERIFIED |
| R3 | Divisor | >6000 cm³ / 366 in³ per kg → "charged volumetrically (See also Resolution 502)" | EACP p.32; UZ | VERIFIED |
| R3b | lb divisor | 166 in³/lb (TACT 3.9.4). Arithmetic check: 6000 cm³ = 366.14 in³; × 0.45359237 = 166.08 in³/lb | ASEAN | SECONDARY |
| R4 | Dimension rounding | to whole cm/in, "a half or larger, it is rounded up and if smaller, it is rounded down", before multiplying | EACP p.32; CTA R4; UZ ("5 mm or more") | VERIFIED |
| R5 | Weight-fraction rounding | "Fractions of kilogram will be assessed at the charge for the next higher half kilogram" | CTA R4 | VERIFIED (regulator) |
| R5b | Same, TACT wording | 0.51–0.99 → next whole kg; exactly .5 stays; 0.1–0.4 → .5. Applies to gross and volume weight at every weight (311.052 → 311.5; 1,155.614 → 1,156.0). No separate rule above 100 kg found | ASEAN (TACT 3.9.4) | SECONDARY |
| R5c | Decimals before rounding | "volume weight shall be calculated up to three decimal places before rounding off". ASEAN truncates (52.7346 → 52.734). EACP prints 2 dp (593.89, 586.66) | ASEAN vs EACP | CONFLICTING (display only) |
| R6 | Pounds | Charges "per kilogram" basis, except from the USA "per kilogram or per pound"; a fraction of a pound rounds up to the next whole lb | ASEAN | SECONDARY |
| R7 | Multi-piece | Sum the piece volumes, then divide and round once; rounding per piece is labelled "Incorrect". AA: chargeable weight is "the sum of the actual weights or the sum of the volume weights, whichever is higher" per commodity group, so it compares sum with sum, not a per-piece max | ASEAN slide 34; AA-T §3.9 "Calculation of weight charges" (b) | VERIFIED (AA) + SECONDARY |
| R8 | Rate-class codes | M minimum · N normal · Q quantity · B basic · K per kg · P priority · C SCR · R class reduction · S class surcharge · U/E/X/Y ULD · W weight increase | EACP (Res 600a Att. B 2.18.5) | VERIFIED |
| R9 | Break set | N for "less than 45 kg" in most countries, up to 100 kg in some; Q45 abolished in some markets. ASEAN market: Q45/100/250/500/1000. UZ: N "up to and including 45", Q45, Q100, Q500, Q1000. EK: "Weight breakpoints are only applicable for … net-rates" | ASEAN; UZ; EK §A3.3 | CONFLICTING → data, not constants |
| R10 | Minimum charge | If the weight charge is lower than M, M applies, "per consignment"; M "takes precedence over any lower combination of minimum charges". AA exception: one minimum "for each unique commodity type" on the AWB | ASEAN (TACT 3.4.1); AA-T §3.9 "Minimum Charges" | SECONDARY + VERIFIED (AA) |
| R11 | Higher weight break | "when a lower charge is applicable for a published higher minimum weight, this higher weight will be the chargeable weight" | EACP p.31 | VERIFIED |
| R11b | Breakpoint formula | bp = higher break min × higher-break rate ÷ lower-break rate, rounded up to 0.5 kg | ASEAN slide 73 | SECONDARY (derivable) |
| R12 | Charge rounding | "fractions of less than one half cent will be dropped and fractions of one half cent or more will be considered as one cent"; ASEAN "rounding off unit 0.01" (105.525 → 105.53) | CTA R4; ASEAN | VERIFIED (regulator) |
| R13 | Rates exclude surcharges | rates "are based on chargeable weight" and "exclude surcharge(s), and other charges"; EK rates exclude "surcharges, taxes, levies, fees" (screening, DGR…) | LH-R §2; EK §A | VERIFIED |
| R14 | Fuel basis | KE: "Based on chargeable weight and on-board date", AWB code MYC. AA: "per Master Air Waybill … except from Japan, Korea and Hong Kong, … based on the actual weight", entered as "MY" | KE; AA-F | CONFLICTING |
| R15 | Security / screening basis | KE: per kg, minimum per MAWB; SG row "Actual WT Over 45 kg (Except Min)"; JP row per AWB. LH: USA "per kg. based on chargeable weight, with a minimum … per AWB", code XR; Belgium per kg actual weight + minimum per AWB; India X-ray per chargeable kg + minimum; Italy X-ray per piece. UPS: US export screening per kg chargeable weight + minimum. EK: SC per piece + minimum (valuables) | KE; LH-C; UPS; EK | CONFLICTING (per carrier and station) |
| R16 | Other-charges codes | AW AWB fee · FE handling general · MY fuel · SC security charge · XB security surcharge · XD **war risk** · RA DG inspection · ZD SAF. The suffix "A (due agent) or C (due carrier)" follows the code → MYC, SCC/XBC, AWC | EACP (Res 600a Att. B App. C); LH-C OC table (LH names XD "Crisis Surcharge") | VERIFIED. "XDC" is war risk/crisis, not security |
| R17 | Other-charge bases | Per MAWB (AW, CB, RA), per HAWB (CC, CD), per kg gross with minimum (FE, PU), per kg chargeable (IN, MC), per piece (SC VAL), % of other charges with minimum (DB 10%). AA: per kg with minimum **and maximum** (Finland), per shipment, first/each extra piece, per ULD. LH FRA THC "basis on actual weight", minimum per shipment | EK Annex 1; AA-A; LH-C | VERIFIED |
| R18 | Pricing date | EK: "All rates are based on the issuance date of the Air Waybill". AA: "based on the Air Waybill date of journey". KE: "on-board date" | EK §A1.3; AA-F; KE | CONFLICTING |
| R19 | Other divisors | Express 5000 cm³/kg, "139 for weights in lbs and dimensions in inches". 7000 cm³/kg = TACT 3.9.4 exception ex India (cut flowers, live plants) and ex Sri Lanka (SCR 1024, 1401) | DHL; ASEAN (TACT 2010) | VERIFIED (express) / SECONDARY, possibly stale (7000) |

## Worked examples
Each block maps to one test. Rates in W9–W11 are **historical TACT training figures** (TACT CD Feb 2010), not
current rates; use them as fixtures only. All arithmetic was re-checked with exact decimals.

**W1 · cm → kg** (EACP p.32; ASEAN 27; UZ). 162.2 × 155.6 × 141.4 cm → 162 × 156 × 141 = 3,563,352 cm³;
÷ 6000 = 593.892 → **594.0 kg**.

**W2 · inch → kg / lb** (EACP p.32; ASEAN 30, 32). 63⅞ × 61¼ × 55⅜ in → 64 × 61 × 55 = 214,720 in³;
÷ 366 = 586.666 → **587.0 kg**; ÷ 166 = 1,293.493 → **1,294 lb**.

**W3 · rounding tables** (ASEAN 19–21, 26, 29). kg: 25.665→26.0 · 36.5→36.5 · 88.358→88.5 · 3.1→3.5 ·
23.5→23.5 · 24.51→25.0 · 8.7→9.0. lb: 6½→7 · 65 lb 1 oz→66 · 8→8 · 9⅞→10. cm: 11.3→11 · 67.7→68 ·
78.5→79 · 25→25 · 8.1→8. in: 11½→12 · 67⅞→68 · 78¼→78 · 9⅜→9.

**W4 · multi-piece sum** (ASEAN 33). 2 × (123 × 122 × 110) = 3,301,320 + 3 × (111 × 108 × 101) = 3,632,364 →
6,933,684 cm³ ÷ 6000 = 1,155.614 → **1,156.0 kg**.

**W5 · sum, not per piece** (ASEAN 34). 123 × 113 × 110 = 1,528,890 + 89 × 99 × 109 = 960,399 → 2,489,289 ÷ 6000
= 414.881 → **415.0 kg**. Rounding each piece first (255.0 + 160.5 = 415.5) is the source's "Incorrect" case.

**W6 · gross wins** (ASEAN 37–40). 1 skid, 165.0 kg, 168.5 × 68.6 × 74.4 → 169 × 69 × 74 = 862,914 cm³
(0.86 m³) → 143.819 → 144.0 kg VW → **CW 165.0 kg**.

**W7 · volume wins, two packages** (ASEAN 41–42). A 48.6 × 68.3 × 79.5 cm / 25.5 kg; B 66.6 × 23.9 × 30.6 cm /
25.0 kg. Gross 50.5. Volume (49 × 68 × 80) + (67 × 24 × 31) = 266,560 + 49,848 = 316,408 → 52.734 →
53.0 → **CW 53.0 kg**.

**W8 · irregular shapes** (ASEAN 43–44). Drum Ø 137.6 × h 98.3 → 138 × 138 × 98 = 1,866,312 → 311.052 →
**311.5 kg** (half-kg step above 100 kg). Pallet with an overhang, greatest dims 110 × 70 × 85 = 654,500 →
109.083 → **109.5 kg**.

**W9 · weight breaks, SYD→HKG, AUD** (ASEAN 57–75; historical). M 120.00 · N 6.70 · Q45 5.05 · Q100 3.35 ·
Q250 2.35 · Q500 2.10 · Q1000 1.85.
- a 16.0 kg: 16 × 6.70 = 107.20 < 120.00 → **M 120.00**. b 12 kg: 80.40 → **M 120.00**.
- c 20.0 kg: **134.00** (N). d 48 kg: 48 × 5.05 = **242.40** (Q45). e 150.0 kg: 150 × 3.35 = **502.50** (Q100).
- f 995 kg: Q500 995 × 2.10 = 2,089.50 vs Q1000 1,000 × 1.85 = 1,850.00 → **1,850.00, CW 1,000 kg**.
- Breakpoints (source): M/N 120.00 ÷ 6.70 = 17.910 → 18.0 · Q100/Q250 250 × 2.35 ÷ 3.35 = 175.373 → 175.5 ·
  Q250/Q500 500 × 2.10 ÷ 2.35 = 446.809 → 447.0. Derived by us (same formula): N/Q45 33.918 → 34.0 ·
  Q45/Q100 66.337 → 66.5 · Q500/Q1000 880.952 → 881.0.
- Edge tests (derived): 446.5 kg → 1,049.275 → 1,049.28 (Q250, < 1,050.00); 447.0 kg → 1,050.45 > 1,050.00
  → Q500 at 500 kg. 880.5 kg → 1,849.05 (Q500); 881.0 kg → 1,850.10 > 1,850.00 → Q1000 at 1,000 kg.

**W10 · line rounding** (ASEAN 36). 2 pcs 40 × 50 × 50 cm, 25.0 kg gross → 200,000 ÷ 6000 = 33.333 → 33.5 kg
CW; N 3.15 → 105.525 → **105.53** (half up to 0.01).

**W11 · HKG→SLC, HKD** (ASEAN 142–145; historical). 10 boxes 30 × 50 × 40 cm, 200.0 kg → VW 600,000 ÷ 6000 =
100.0 → CW 200.0 × Q100 68.01 = **13,602.00**. Partial only: 20 boxes 60 × 50 × 40, 460.0 kg (VW 400.0) is
answered "CW 500.0 × Q500 47.06 = 23,530.00". The Q300 rate is not shown, so the bump cannot be re-derived;
do not use it as a test.

**W12 · end-to-end, ALL RATES INVENTED** (tests composition, not market levels). 2 pallets 120 × 80 × 85.3 cm
at 118.3 kg; 1 carton 60.4 × 40.6 × 50.5 cm at 22.4 kg. Tariff (EUR, invented): M 75.00 · N 4.80 · Q45 3.90 ·
Q100 3.20 · Q300 2.95 · Q500 2.70 · Q1000 2.50. Charges (invented): fuel 1.10/kg CW; security 0.15/kg CW;
screening 0.06/kg gross, min 25.00/AWB; origin THC 0.12/kg CW, min 30.00; AWB fee 35.00/AWB.
1. Dims → 120 × 80 × 85 (× 2) = 1,632,000 + 60 × 41 × 51 = 125,460 → 1,757,460 cm³ → 292.910 → 293.0 kg.
2. Gross 2 × 118.3 + 22.4 = 259.0 kg → **CW 293.0** (volume).
3. Q100 293.0 × 3.20 = 937.60 vs Q300 300 × 2.95 = 885.00 (bp 276.5625 → 277.0) → freight **885.00**, rated at 300.0 kg.
4. Fuel 293.0 × 1.10 = 322.30 · security 43.95 · screening 259.0 × 0.06 = 15.54 → min **25.00** ·
   THC 35.16 · AWB 35.00. **Total 1,346.41** (exact sum of rounded lines).

**W13 · minimum plus per-kg surcharge, INVENTED fuel rate**. W9a at 16.0 kg → freight M 120.00; fuel
16.0 × 1.10 = 17.60. The rule that per-kg surcharges still apply on CW when M applies is invented (see O4).

**W14 · 3-dp truncation edge, INVENTED**. 600,002 cm³ ÷ 6000 = 100.000333 → 100.000 → **100.0 kg**. A ceiling
on the exact value would give 100.5 kg. This pins the D3 choice.

## Defaults we should pick
- **D1 Divisor is tariff data.** `volumeDivisor` defaults to 6000 cm³/kg (R3); 5000 / 7000 / carrier factors are
  per-tariff overrides, never inferred from a mode name. Express keeps its own 5000 module.
- **D2 Round in the unit the dimensions came in.** cm → ÷6000 (kg); in → ÷366 (kg) or ÷166 (lb), per R3/R6
  and W2. Converting inches to cm first gives different numbers. The tariff's weight unit decides the final
  step: 0.5 kg or 1 lb. Record both units on the receipt.
- **D3 Pipeline:** each dimension half-up to a whole unit → piece volume × quantity → Σ over the shipment
  → ÷ divisor → truncate to 3 dp → ceiling to the next 0.5 kg. Gross: Σ actual → ceiling to 0.5 kg.
  CW = max. Why: this reproduces every source example (W1–W8), and truncation matches all four 3-dp values
  in ASEAN.
- **D4 Sum vs sum** (R7, AA-T), never Σ per-piece max. Mixed commodity groups on one AWB → escalate (out of scope).
- **D5 Breaks:** inclusive minimums (w ≥ min). freight = max(M, min over b of max(CW, min_b) × rate_b), each
  product rounded once, half away from zero, to the currency minor unit (R12; `pricing-engine-design.md`).
  Switch to a higher break only when the total is **strictly** lower, per EACP's "lower charge". On a tie,
  keep the actual-weight break. At tariff load, require non-increasing rates across breaks and M ≥ 0;
  otherwise escalate `TARIFF_BREAKS_NOT_MONOTONIC`, because the min() formula is only safe on monotonic
  tariffs. Breakpoints are derived for display and tests only, never stored.
- **D6 Minimum per AWB** (R10). AA's per-commodity minimum is a carrier exception; leave it out of v1.
- **D7 Surcharge basis is a required field per charge:** PER_KG_CHARGEABLE | PER_KG_GROSS | PER_AWB |
  PER_PIECE | PCT_OF(lines), with optional min/max. There is no global default, because KE and AA conflict
  (R14). The mock world uses PER_KG_CHARGEABLE for fuel and security (INVENTED). It is the most frequent basis
  in the sources read (KE fuel; LH-US and UPS screening).
- **D8 CW for surcharges = physical CW** (W12: 293.0), not the bumped rated weight (300.0). INVENTED; see O3.
- **D9 Pricing date is an explicit input:** the intended AWB/flight date. Sources split three ways (R18).
  Store which one the tariff uses.
- **D10 Each charge line carries its IATA 600a code + entitlement suffix** (MYC, SCC/XBC, AWC, FEC). Quote
  lines then map 1:1 onto the AWB "Other Charges" box (R16).

## Unverified / open
- O1 TACT Rules text (3.4.1, 3.9.3 examples, 3.9.4, currency rounding units) is paywalled. We rely on IATA's
  EACP extracts and a 2010-based training deck. Verify against current TACT Rules or a carrier's 8.3 section.
- O2 Res. 502 and Res. 504 ("Lower Charge in Higher Weight Category") are known only by number and title from
  an IATA table of contents. Their text was not retrieved: the govdocs copy's host did not resolve.
- O3 Do per-kg surcharges use the bumped weight (EACP: the higher weight "will be the chargeable weight") or
  the physical CW? No source says. Ask a forwarder; D8 is a placeholder.
- O4 When M applies, do per-kg surcharges still apply on CW, and is a surcharge minimum per AWB separate from
  the freight minimum? KE and LH show per-AWB minima on surcharges and fees; the M interaction is unstated.
- O5 Do "per kg actual weight" fees (LH Belgium screening, FRA THC) use the raw or the 0.5-kg-rounded gross?
- O6 Is the 3-dp step a truncation (ASEAN volume weights) or rounding (ASEAN breakpoints: 446.8085 → 446.809)? EACP shows 2 dp. Matters only in W14-type edges.
- O7 Currency rounding units for zero/low-decimal currencies (JPY, KRW, HUF…) in TACT were not seen.
- O8 Is the 7000 cm³/kg exception list still current (2010 TACT)? It also needs a primary source.
- O9 Lufthansa moved fuel + security into one "Airfreight Surcharge" (2015 announcement, search excerpt only).
  The LH-C code table still lists MY, SC and MR "Airfreight Surcharge". Confirm before modelling LH.
- O10 Hong Kong CAD reportedly liberalised cargo fuel surcharges from 1 Jan 2025 (Cathay and Saudia statements,
  search excerpts only; CAD page not read).
- O11 N band edge: "less than 45 kg" (TACT via ASEAN) vs "up to and including 45 kg" (UZ). Harmless under D5
  when rates are monotonic. Add a 45.0 kg test.
- O12 Valuation-charge thresholds conflict (EACP SDR 17; ASEAN SDR 17/19; later Montreal Convention revisions).
  Out of scope until valuation is built.
- O13 LH booking rules (MIN CWT → "Min Price" = confirmed rate incl. surcharge × MIN CWT; MAX CWT re-rate)
  are carrier booking conditions, not modelled.

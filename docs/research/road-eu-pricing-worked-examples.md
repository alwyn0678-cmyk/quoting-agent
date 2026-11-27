# EU road pricing — rules and worked examples (2026-11-27)

Scope: EU groupage/LTL (chargeable weight, zone × weight tariffs), FTL, diesel floaters, tolls, common
accessorials. Status: **VERIFIED** = first-party text read (carrier, operator, statute, EU) ·
**SECONDARY** = search-engine excerpt of a first-party doc we could not open, or a derivation ·
**CONFLICTING** = first-party sources disagree (all listed). Every rule stays an ASSUMPTION until logged in
ASSUMPTIONS.md. Refines the Road FTL / Road groupage rows and FUEL_STEP_TABLE / TOLL_PASSTHROUGH modules of
`multimodal-pricing.md`. Not re-verified from that note: "1,750 DSV FR non-stack", "2,000 UK" (see O11).

## Sources (read 2026-11-27)
| Key | Document | Kind |
|---|---|---|
| DSV-NL | *Terms and Conditions for Transportation of DSV Road B.V.* v1.5, 21 Oct 2022, Art. 1, 4–6 — docs.dsv.com/countries/netherlands/terms-and-conditions-dsv-road-bv/ | carrier T&C |
| DSV-DE | DSV Germany "Diesel Floating" — dsv.com/de-de/unsere-loesungen/transportarten/landtransport/zuschlaege/diesel-floating (KW49 row shown) | carrier |
| DSV-XS | DSV "Diesel Floater ehemals Schenker" — …/zuschlaege/diesel-floater-ehemals-schenker (18 monthly rows) | carrier |
| DSV-PL | DSV Road Sp. z o.o. "Fuel adjustment rules … domestic land shipments", from 29 Jun 2026 — dsv.com/resource/blob/2873390/…/domestic-transport-va-download-data.pdf | carrier |
| DSV-GR | DSV Road Mon A.E. "Exceptional Diesel price increase measure", 10 Aug 2026 — dsv.com/resource/blob/2874266/…pdf | carrier |
| DHL-BE | DHL Freight Belgium surcharges page (fuel %, BE/NL km-levy %, DE Maut) + "DE Maut (English)" PDF, 14 Nov 2023 — dhl.com/be-en/home/freight/help-center-for-european-road-and-rail/dhl-freight-surcharges.html | carrier |
| DHL-NL | DHL Freight NL "Eurapid weight and dimensions charging rules" — dhl.com/content/dam/dhl/local/nl/dhl-freight/documents/pdf/nl-freight-eurapid-weight-and-dimensions-charging-rules-en.pdf | carrier |
| DHL-NO | DHL Freight Norway "Weight, dimensions and payload calculation" — …/local/no/dhl-freight/documents/pdf/no-freight-payload-calculation-en.pdf | carrier |
| DHL-SK | DHL Freight Slovakia "Annex 2: Calculation of weight charges", v7, valid 25 Nov 2025 — …/local/sk/…/sk-freight-calculation-of-weight-charges.pdf | carrier |
| DHL-DK | DHL Freight DK "Danish Road Tax in Denmark as of 01.01.2025" — …/local/dk/…/dk-freight-road-tax-in-denmark-en.pdf | carrier |
| DHL-PL | DHL Freight (Poland) "Fuel Surcharge model" (Euroconnect/Eurapid/pallet; Euroline) — …/local/pl/…/pl-freight-fsc-model-description-en.pdf | carrier |
| DHL-RFS | DHL Road Freight Standard product sheet (DE) — …/global/dhl-freight/documents/pdf/de-fre-road-freight-standard.pdf | carrier |
| DHL-GF | DHL Global Forwarding "Calculating chargeable weight by air, ocean, road and rail" — dhl.com/de-en/home/global-forwarding/freight-forwarding-education-center/calculating-chargeable-weights.html | carrier |
| BRING | Bring "Chargeable weight" — bring.no/en/services/parcels-and-cargo/chargeable-weight | carrier |
| KK | Kaukokiito "Additional service and service fee price list", 11 Jun 2026 (VAT 0 %) + Groupage and Partial/full-load brochures — kaukokiito.fi/wp-content/uploads/2026/07/…-EN.pdf | carrier |
| KIE | Kiessling Spedition "Ermitteln der Sperrigkeit – Beispielrechnung" — kiessling-spedition.de/…/Sperrigkeitsberechnung_Beispielrechnung_1025.pdf | DE forwarder |
| KN-FI | Kuehne+Nagel Finland "Road logistics fuel surcharges", valid from 7 Nov 2026 — assets.kuehne-nagel.com/…/countries-finland-road-fuel-surcharges-en.pdf | carrier |
| RABEN | Raben Logistics Polska "Road surcharges" (archive) — polska.raben-group.com/en/customer-zone/raben-logistics-polska/road-surcharges-raben-logistics-polska-1 | carrier |
| GEIS | Geis PL "Fuel surcharges" — geis.pl/en/fuel-surcharges | carrier |
| WOB | European Commission Weekly Oil Bulletin page + "Weekly prices with taxes" xlsx (sheet date 23 Nov 2026) — energy.ec.europa.eu/data-and-analysis/weekly-oil-bulletin_en | EU, first-party |
| BFSTRMG | Bundesfernstraßenmautgesetz Anlage 1 — gesetze-im-internet.de/bfstrmg/anlage_1.html | DE statute |
| TC | Toll Collect "Toll rates since 1 July 2024" — toll-collect.de/en/toll_collect/bezahlen/maut_tarife/p1745_mauttarife_07_2024.html | toll operator |
| DSLV | DSLV "Lkw-Mautsätze gültig ab 1. Dezember 2023", 1 Nov 2023 (copy at gvn.de) | association |
| AT-MTV | Mauttarifverordnung 2025, BGBl. II Nr. 298/2025, in force 1 Jan 2026 — ris.bka.gv.at | AT regulation |
| ASF | ASFINAG "Rates GO toll 2026 for the section toll segments" — go-maut.at/media/xj4k352b/go-maut-tarife-2026_streckenmaut_en.pdf | toll operator |
| HGB | § 412 HGB — gesetze-im-internet.de/hgb/__412.html | DE statute |
| SNIP | Search excerpts only: DB Schenker BE/LU "Dienstleistungen, Optionen und Geschäftsbedingungen Landtransport 2025" (PDFs now 404 after the DSV merger), Collicare NO terms, DSV DE national Stückgut page | SECONDARY |

DHL blocks scripted fetches; its pages and PDFs were read through a browser session. The DE Maut tables are
images in the PDF and were read visually. All dbschenker.com documents now redirect to DSV or return 404.

## Rules
| # | Rule | Statement (quoted or close paraphrase) | Source | Status |
|---|---|---|---|---|
| R1 | Greatest of three | Charge on actual weight "unless the volume … in cubic metres x 330 (kg) or in loading metres x 1850 (kg) results in a greater amount". DHL-NO: payload "heavier than actual weight will be chosen". DHL-GF: "whichever is greater" | DSV-NL Art 5.2; DHL-NO; DHL-GF | VERIFIED |
| R2 | Height switch (alternative) | Stackable: ≤ 2.00 m → volume × 250; > 2.00 m → footprint/2.4 × 1650. Non-stackable: ≤ 1.00 m → volume; > 1.00 m → LDM. DG goods are non-stacking | DHL-SK | CONFLICTING with R1 |
| R3 | Volume factor | 330 kg/m³ (DSV-NL, DHL-NL) · 333 (DHL-NO) · 1:3.5 dm³/kg ≈ 286 (Bring NO groupage) · 1:3.6 ≈ 280 (Bring SE/DK/FI) · 250 (DHL-SK; DHL-DK domestic) · 150 (KIE, DE domestic). DHL-GF: road is "a case-by-case scenario" | as listed | CONFLICTING → tariff data |
| R4 | Factor as written | Bring states a divisor: 864 dm³ ÷ 3.5 = 246.9 → 247 kg. Using 286 kg/m³ gives 247.104 → 248 kg | BRING | VERIFIED |
| R5 | LDM | "Footprint … (length × width) / 2.4". 1 pallet space = 0.4 lm. DSV: 1 ldm = 5.6 m³. DHL-NO also describes 1 ldm as 100 × 250 × 260 cm (width 2.5, not 2.4) | DHL-SK; DHL-NO; DSV-NL Art 5.1c | VERIFIED |
| R6 | LDM factor | 1,850 kg (DSV-NL; DHL-NO Continental) · 2,000 (DHL-NO Nordics) · 1,750 (DHL-NL, all goods) · 1,650 (DHL-SK) · 1,500 (DHL-DK domestic) | as listed | CONFLICTING → tariff data |
| R7 | Pallet places | Pallet space 740 kg Continental / 800 kg Nordic. Non-stackable Europallet 700 kg, block pallet 875 kg (= 0.4 / 0.5 ldm × 1,750). KIE minimums: Europallet 150 kg, mesh box 200 kg | DHL-NO; DHL-NL; KIE | VERIFIED (per carrier) |
| R8 | Stackable | DHL-NL: ≤ 120 cm incl. pallet, and the goods can carry load; stackable pallets charged in multiples of 2. DHL-NO: < 160 cm. DHL-SK: flat top, top ≥ 50 % of base, cannot tip, no DG | DHL-NL; DHL-NO; DHL-SK | CONFLICTING |
| R9 | Weight rounding | DHL-NO: ≤ 1,000 kg up to the next 10 kg, above to the next 100 kg ("2013 kg will be charged as 2100 kg"); applies to payload too. DHL-NL: kg rates → whole kg; 100-kg/tonne rates → next 100 kg; m³ rates → next 0.1 m³. Bring: whole kg. No source rounds LDM | DHL-NO; DHL-NL; BRING | CONFLICTING → data |
| R10 | Groupage limit / hand-off | DSV-NL: ≤ 4,000 kg CW, ≤ 1,000 kg per unit, ≤ 4 Euro pallet positions. DHL-RFS: ≤ 2,500 kg, piece ≤ 1,500 kg. KK: groupage ≤ 3,000 kg and ≤ 9 m³; part load 3,000–12,000 kg; larger above. Schenker BE/LU: 2,500 kg – 10 m³ – 2 ldm (SNIP) | as listed | CONFLICTING → data |
| R11 | Tariff types | "Tariffs per shipment (job-rates) are most commonly used for groupage"; alternatively per kg, 100 kg, t, m³, ldm, pallet or FTL. NO list prices "per 100 kg". Bring prices a weight interval (226–250 kg) × zone count | DHL-NL; DHL-NO; BRING | VERIFIED |
| R12 | Band floor | "the maximum charge for one band on the scale will apply as the minimum charge for the next band"; DHL: "the minimum charge of each weightband always equals the maximum charge of the previous weightband". Opposite direction to IATA R11 (air note) | DSV-NL Art 4.4; DHL-NL | VERIFIED |
| R13 | Minimum charge | For unit rates "a minimum charge per shipment will always apply"; NO offers "shall also contain a minimum price" | DHL-NL; DHL-NO | VERIFIED |
| R14 | Postcode zones | DE zones by 2-digit PLZ prefix ranges, e.g. Zone 2 = "26-31; 34; 36-38; 60; 61; 63; 64; 66-69; 74-77; 97". DK uses full 4-digit codes (LEZ "1000-2500, 2700, 2770"). Bring counts zones by distance | DHL-BE (DE Maut PDF); DHL-DK; BRING | VERIFIED (structure) |
| R15 | Fuel index | WOB Germany, diesel **with taxes**: DSV-DE shows 212.50 €/100 l for KW49, and the WOB sheet for 23 Nov 2026 shows 2,125 €/1000 l. Other indices: Destatis EVAS 61241 large-buyer price excl. VAT (DSV-XS); WOB EU27 weighted average (GEIS intl); PKN Orlen wholesale, net (DSV-PL; DHL-PL; GEIS domestic); 75 % WOB + 25 % Orlen (DHL-PL Euroconnect); fuelprices.gr (DSV-GR) | as listed | CONFLICTING → data |
| R16 | Fuel mechanism | Step table: ±0.5 pt groupage / ±1.0 pt direct per ±4 % from a Q4-2005 base (DSV-DE, DSV-XS); +0.6 pt per 2 % above 5,000 PLN/m³ (DSV-PL). Formula: FSk = (FPt/FPb − 1) × 25 %, FPb 4.249 PLN, "rounded up to the nearest 0.25" (DHL-PL Euroline). Flat 7.5 % up to €1.80/l, then +1 pt per €0.04/l (DSV-GR) | as listed | VERIFIED (each) |
| R17 | Fuel cadence | Weekly: DSV-DE since 16.03.2026 (Thursday bulletin → next week), DHL-PL Euroline, KN-FI. Bi-weekly: DSV-PL. Monthly: GEIS, DHL-BE. Monthly with a 2-month lag: DSV-XS (Oct index → valid 1 Dec). DSV-PL prices "on the basis of the date of sending" | as listed | CONFLICTING → data |
| R18 | Fuel base | "added to the base transport price (which does not include the cost of additional services)" (DHL-PL; DSV-PL 3.7). RABEN: "% of the basic transportation rate". KK: "The valid rate of the fuel surcharge will be added" to marked accessorials (ADR, private delivery, tail lift …). DSV-GR: "on all freight rates" | as listed | CONFLICTING |
| R19 | Fuel varies by product/lane | Groupage vs direct differ (fuel ≈ 12 % of cost vs 25–30 %, DSV-XS). KN-FI publishes one % per destination group (AT/BE/CH/DE/LU/NL 59.80 % from 7.11.2026). DHL-BE: one % for Standard and Direct (23.13 % Dec 2026) | DSV-XS; KN-FI; DHL-BE | VERIFIED |
| R20 | DE toll | Rate = infrastructure + air pollution + noise + CO₂, by weight/axle class × Euro class × CO₂ class. Weight class from technically permissible max laden mass (F.1) since 1 Dec 2023. >3.5 t tolled since 1 Jul 2024. 5+ axles, Euro VI, CO₂ class 1 = 0.155 + 0.023 + 0.012 + 0.158 = €0.348/km | BFSTRMG Anl. 1; TC; DSLV | VERIFIED |
| R21 | AT toll (2026) | Infrastructure ct/km excl. VAT: Kat 2/3/4+ = 21.86/30.60/45.91 (CO₂ class 5: 5.47/7.66/11.49). Air + noise, EURO VI: 0.60/0.90/1.00. CO₂ class 1: 5.28/7.06/10.33. A 12 Kufstein–Innsbruck +25 % on infrastructure. Category by axles | AT-MTV §§ 2, 3, 8, 9 | VERIFIED |
| R22 | Toll pass-on | € per 100 kg payable weight by PLZ zone, with a cap (DHL-BE DE Maut). % of freight by destination (DHL-BE BE/NL km levy, "indicated separately on the invoice"). % of net freight by payable-weight band + minimum + fixed LEZ fee (DHL-DK). % of basic rate, driver unstated (RABEN). Excluded from offers unless agreed (DSV-NL Art 6c) | as listed | CONFLICTING → data |
| R23 | Waiting time | Law: no fee for a "reasonable" loading time; beyond it a "reasonable" Standgeld. KK: basic freight includes 15 / 30 / 45 / 60 min for 1–4.99 / 5–9.99 / 10–19.99 / 20+ t, then €42.50 "every beginning 30 min period" | HGB §412(2)(3); KK | VERIFIED |
| R24 | Accessorial bases | KK: ADR +20 % of the shipping charge; private delivery by weight band (50–499 kg €28.80); tail lift €29.60/t, minimum €88.80, only > 3,000 kg; SMS or phone notice €4.90. DHL-RFS: tail-lift pickup and delivery included. Schenker LU (SNIP): tail lift 20 % of freight with a minimum; DG 15 % with minimum and maximum | KK; DHL-RFS; SNIP | CONFLICTING |
| R25 | Trailer capacity | Inside 13.50 × 2.48 × 2.63 m, 24,000 kg, 33 Europallets (32 Benelux), 26 block pallets, 88 m³ (79 economic) — DHL-NL. Inside 13.6 × 2.45 × 2.60 m, 25,000 kg Continental / 27,200 kg Nordic, 33 pallets, 88 m³ — DHL-NO | DHL-NL; DHL-NO | CONFLICTING → data |
| R26 | Offer exclusions | Unless agreed, an offer excludes fuel, CAF, "Maut and road tolls", Marpol, ADR, temperature control, and goods > 2.40 m | DSV-NL Art 6 | VERIFIED |
| R27 | Bands have gaps | DSV-DE ends 192.14 and restarts 192.16. GEIS has no 501–550 row and integer gaps (1000 → 1001). DHL-PL WOB has 771 in two bands. DSV-PL has integer gaps (5,100 → 5,101), closed by the prose "more than 2 %" | as listed | VERIFIED (observed) |

## Worked examples
Each block maps to one test. "INVENTED" marks numbers that are ours, not a source's. Arithmetic re-checked
with exact decimals. Money rounds half away from zero, once per line (`pricing-engine-design.md`).

**W1 · greatest of three, DSV-NL** (factors R1; shipment INVENTED). 2 Europallets 120 × 80 × 180 cm, 400 kg each,
non-stackable. Actual 800 kg. Volume 3.456 m³ × 330 = 1,140.48 kg. LDM 2 × 0.96/2.4 = 0.8 × 1,850 = 1,480 kg
→ **CW 1,480 kg (LDM)**. DSV-NL states no rounding, so the values are exact.

**W2 · height switch, DHL-SK** (formula R2; shipment INVENTED). Europallet 120 × 80 × 150 cm, 300 kg. Non-stackable,
height > 1.00 m → 0.4 ldm × 1,650 = **660 kg**. Stackable (≤ 2.00 m) → 1.44 m³ × 250 = **360 kg**. Non-stackable
at 90 cm → 0.864 × 250 = 216 < 300 → **300 kg**. Max with actual weight is assumed from DHL-GF; DHL-SK is silent.

**W3 · divisor exactness, Bring** (source example). Tønsberg → Molde, 8 zones, 120 × 80 × 90 cm, 220 kg →
864 dm³ ÷ 3.5 = 246.857 → **247 kg** → interval 226–250 kg → **NOK 1,847**. Negative test: 0.864 × 286 =
247.104 → 248 must NOT be produced.

**W4 · tiered rounding, DHL-NO** (source examples). 2.5 m³ × 333 = 832.5 → **840 kg** (≤ 1,000 kg: next 10 kg).
Actual 2,013 kg → **2,100 kg**. Non-stackable pallet > 160 cm → **740 kg** (Continental) / **800 kg** (Nordic).

**W5 · DE domestic 150 kg/m³, KIE** (source example). 0.80 × 0.60 × 1.00 m = 0.48 m³ × 150 = 72 kg. Gross
60 kg → **CW 72**; gross 80 kg → **CW 80**.

**W6 · band floor** (rule R12; rates INVENTED). Per 100 kg: band A 0–1,000 kg €12.00; band B 1,001–2,500 kg
€9.50; minimum €45.00; weights rounded up to 100 kg (DHL-NL). 300 kg → 36.00 → **min 45.00** · 870 → 900 kg →
**108.00** · 1,150 → 1,200 kg → 114.00 < floor 10 × 12.00 = 120.00 → **120.00** · 1,290 → 1,300 kg →
**123.50**. Crossover 120.00 ÷ 9.50 = 12.63 → 1,263 kg. The IATA rule would never raise 114.00.

**W7 · DSV-DE floater** (WOB + DSV-DE). WOB 23 Nov 2026, Germany diesel with taxes 2,125 €/1000 l →
212.50 €/100 l → row 210.04–214.50 → **groupage 15.0 %, direct 26.0 %**, valid KW49 (30.11.–06.12.2026).
INVENTED freight €480.00 → fuel **€72.00**. Edge tests: index 192.15 matches no row → escalate
`TARIFF_BANDS_GAP`; 116.18 → 4.0 % / 4.0 %; 116.19 → 4.5 % / 5.0 %.

**W8 · ex-Schenker formula** (DSV-XS table; formula derived by us). Base 92.00 €/100 l (Q4 2005; the base is
SNIP, but it reproduces the table); Δ = (P/92 − 1) × 100; groupage = 4.0 + ⌊Δ/4⌋ × 0.5, direct = 4.0 + ⌊Δ/4⌋ × 1.0.
Oct 2026 P 183.31 → Δ 99.25 → 24 steps → **16.0 % / 28.0 %**, valid 01.12.2026. Nov 2025 P 128.78 →
Δ 39.978 → 9 steps → **8.5 % / 13.0 %** (matches the table; rounding Δ would give 9.0 %). 17 of 18 rows reproduce. The
miss is Aug 2025 (Δ 31.33 → 7.5 %), where the page shows "7.25" → O12.

**W9 · DHL-PL Euroline** (formula R16; inputs INVENTED). FPt 6.120 PLN/l → (6.120/4.249 − 1) × 25 = 11.0085 %
→ ceiling to 0.25 → **11.25 %**. FPt 6.11856 → exactly 11.00 → **11.00 %**. FPt 5.000 → 4.4187 → **4.50 %**.

**W10 · DSV-PL step** (source table + 3.5). Average 7,129.48 PLN/m³ → row 7,101–7,200 → **12.60 %**. 5,100.00 →
not "more than 2 %" → **0.00 %**. 5,100.01 → **0.60 %** (the prose closes the table gap). Floor at 0 % below base.

**W11 · GEIS international** (source). October 2026 EU average 1,345.72 €/1000 l → band 1301–1400 → **28 %** for
November 2026. Edge: 520.00 → no row (501–550 missing) → escalate.

**W12 · DHL-PL Euroconnect blend** (table verified; inputs INVENTED; method ambiguous). WOB 1,300 €/1000 l →
1286–1304 → 43.0 %; Orlen 7,000 PLN/1000 l → 6966–7124 → 31.5 %. 0.75 × 43.0 + 0.25 × 31.5 = 40.125 → **40.5 %**
if "rounded up" means ceiling, 40.0 % if half-up → O4. The test pins the chosen reading.

**W13 · DE toll per km** (BFSTRMG = TC = DSLV). 5+ axles > 18 t, Euro VI, CO₂ class 1, 500.0 tolled km:
infrastructure 77.50 + air 11.50 + noise 6.00 + CO₂ 79.00 = **€174.00**. 7.5–11.99 t, same classes, 200 km:
0.177 × 200 = **€35.40**.

**W14 · AT toll per km** (AT-MTV). Kat 4+, EURO VI, CO₂ class 1: 45.91 + 1.00 + 10.33 = **57.24 ct/km** excl. VAT →
100 km = **€57.24**. Kat 4+ EURO 0–III = **66.54 ct**. Kat 2 zero-emission = **5.87 ct**. Cross-check (not a
test): ASF lists the A 9 Bosruck section ("10 km", Kat 4+) at €11.54 ≈ 10.4029 fixed + 11.33 ct × ~10.05 km → O10.

**W15 · DE Maut pass-on by PLZ zone, DHL-BE** (table; weights INVENTED). BE → DE 60311 → prefix "60" → Zone 2 →
€0.42 per 100 kg payable weight, maximum €79.00. 800 kg → **€3.36**. 20,000 kg → 84.00 → **€79.00 (cap)**. DE 01067 →
prefix "01" → Zone 4 (€0.75) → 800 kg → **€6.00**. The test asserts that postcodes stay strings, so the leading zero is kept.

**W16 · DK road tax, DHL-DK** (table; freight INVENTED). Net freight DKK 1,200.00, payable 650 kg → band 100–1499
→ 7.00 % → **DKK 84.00**. Net freight DKK 180.00, 15 kg → 2.5 % = 4.50 → **minimum DKK 9.50**.

**W17 · KK accessorials** (price list; shipments INVENTED). Waiting: 12.0 t, 100 min on site, 45 min included →
55 min → 2 started half-hours → **€85.00**. Private delivery, 320 kg → **€28.80** (+ fuel). ADR on an INVENTED
€300.00 shipping charge → **€60.00** (+ fuel). Tail lift 5.0 t → 148.00 ≥ 88.80 → **€148.00**. Tail lift 3.1 t:
pro rata €91.76 vs started-tonne €118.40 → O3. Not applicable ≤ 3,000 kg.

**W18 · groupage end to end, ALL TARIFF RATES INVENTED** (tests composition). NL 5928 → DE 60311, cargo as W1 →
CW 1,480 → 1,500 kg (100-kg rule). Zone DE-2 band B €9.50/100 kg, floor 120.00 → freight **142.50**. Fuel 15.0 %
(W7) on freight only → 21.375 → **21.38**. DE Maut zone 2: 15 × 0.42 → **6.30** (not fuel-bearing). **Total 170.18**.

**W19 · FTL composition, RATES INVENTED except toll and floater**. Lane rate absent → €1.45/km, minimum 250 km.
Loaded 180 km → 250 × 1.45 = **362.50**. Direct floater 26.0 % (W7) → **94.25**. One extra stop €45.00. DE toll
5 axles Euro VI CO₂ 1, 160 tolled km → 0.348 × 160 = **55.68**. **Total 557.43**. Minimum km, stop fee and the
per-km rate are invented (O9).

## Defaults we should pick
- **D1 Chargeable-weight method and factors are tariff data**: `cwMethod = MAX_OF_THREE | HEIGHT_SWITCH`.
  Factors are stored exactly as the source writes them (`divisor 3.5 dm³/kg` or `330 kg/m³`), never re-expressed
  (W3). No global 333. Reason: R3/R6 disagree across six carriers, and R4 shows conversion changes results.
- **D2 Stackability is a required input**, never inferred by the LLM. The tariff's rule decides LDM
  (height threshold, multiples of 2, DG → non-stack). Unknown → ask, through the completeness gate. Reason: R8 conflicts.
- **D3 LDM = Σ footprint ÷ `ldmWidth`** (default 2.4 m, R5), kept exact. Round only where the tariff says (O1).
- **D4 Weight rounding is a tariff step list** (`[{upTo:1000, step:10},{step:100}]`). Default when the tariff is
  silent: ceiling to 1 kg (BRING; DHL-NL kg rates). Reason: the most common first-party rule.
- **D5 Bands are half-open internally.** Integer source bands convert at load. Gaps or overlaps fail the load
  (`TARIFF_BANDS_GAP` / `TARIFF_BANDS_OVERLAP`) unless a prose rule closes them (W10). Reason: R27 — four of the
  floater tables we read have holes.
- **D6 `bandBoundaryPolicy` per tariff**: road default `CARRIER_FLOOR` (R12: two first-party road sources agree);
  air keeps `SHIPPER_BUMP`. Reason: the directions are opposite (W6).
- **D7 Zones: postcode as a string, with the prefix length per country** in the tariff. No match → `NO_ZONE`
  escalation (W15). Reason: DE uses 2-digit prefixes and DK full codes.
- **D8 Fuel = `{indexSeries, unit, taxes, cadence, lag, rule: TABLE|STEP|RATIO, rounding}` + pricing date =
  date of sending** (DSV-PL 3.8). Applies to lines flagged `fuelBearing`; default freight only (DHL-PL, DSV-PL),
  with KK-style accessorials opt-in. Receipt: index value, period, row or formula. Reason: R15–R18 conflict.
- **D9 Tolls have three bases**: PCT_OF(freight) by destination · PER_100KG_ZONE with a cap · PER_KM by vehicle
  class (FTL only; tolled km come from the tariff or a routing source with provenance, never from the LLM).
  Toll rate tables are versioned by validity date (TC, AT-MTV).
- **D10 Accessorial basis enum**: PER_SHIPMENT · WEIGHT_BAND · PER_TONNE(min, threshold) ·
  PER_STARTED_PERIOD(minutes, freeByWeight) · PCT_OF(lines), each with `fuelBearing`. No built-in amounts.
- **D11 FTL**: a lane flat rate wins when present. Per-km pricing requires an explicit minimum km and an
  empty-leg rule in the tariff; when absent, escalate rather than invent (O9).

## Unverified / open
- O1 No source states rounding for LDM or for raw m³ under weight rates. D3 keeps them exact.
- O2 DHL-BE DE Maut "per 100 kg": pro rata or per started 100 kg? W15 avoids it with multiples of 100.
- O3 KK tail lift "€29.60/t": pro rata or per started tonne?
- O4 DHL-PL "rounded up mathematically … accuracy of 0.5": ceiling or half-up? Is the 75/25 blend over
  surcharges (our reading) or over indices?
- O5 GEIS uses the WOB EU27 weighted average, but with or without taxes? Its 1,345.72 suggests without.
- O6 DSV-DE's base (≈111.71 €/100 l) is derived from the table edges; DSV does not print it.
  The with-taxes series is inferred from one exact match (212.50).
- O7 No first-party rules were read for Dachser, Geodis, GLS or Kuehne+Nagel DE. Raben's "road surcharge" does not name
  its cost driver. The Schenker BE/LU 2025 terms survive only as search excerpts.
- O8 German toll 2026: no rate change was found after 1 Jul 2024. The DSLV table footnote charges zero-emission
  trucks for infrastructure from 1 Jan 2026, but BMV/IHK say the exemption runs to 30 Jun 2031. Check with BALM.
- O9 FTL per-km rates, minimum km, empty legs, extra-stop fees and Saturday delivery: no first-party
  source was found. The VBGL § 5 "2 hours per loading point" is unverified (VBGL text not read).
- O10 The exact ASFINAG section lengths are not in the documents read. A 9 Bosruck reproduces Kat 2 and Kat 4+
  at ~10.05 km but Kat 3 needs ~10.06 km. Section-toll tests wait for the official lengths.
- O11 "2,000 kg/ldm UK" and "1,750 DSV FR non-stack" (from `multimodal-pricing.md`) were not re-verified;
  DHL-NL uses 1,750 for all goods. Collicare NO 286 kg/m³ and 2,000 kg/ldm are SNIP only.
- O12 DSV-XS shows Aug 2025 = 7.25 % where the formula gives 7.5 %. The page also has two date typos.
  Ask DSV, or treat the table as authoritative data.
- O13 DHL-NO defines 1 ldm as 250 cm wide but counts a 120 × 80 pallet as 0.4 lm (÷ 2.4).
- O14 DHL-DK: is the LEZ fee (DKK 25) inside the % base or a separate line?
- O15 The NL vrachtwagenheffing (from 1 Jul 2026) and BE km-levy per-km rates were not read; only DHL's % pass-through was.
- O16 KIE: why is the 0.8 × 0.6 m one-way pallet not lifted to the 150 kg pallet minimum? Probably "Euromaße" means
  120 × 80, so the minimum does not apply — confirm.

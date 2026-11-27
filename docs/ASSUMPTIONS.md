# ASSUMPTIONS.md — domain claims are assumptions, not facts

> **Rule (from CLAUDE.md):** I am NOT a freight-pricing expert. Every rate, surcharge, incoterm
> rule, port mapping, or "what a typical quote email looks like" claim below was **generated /
> invented by the agent**, not sourced from authority. Nothing here may be stated as established
> fact anywhere in the project. Format: **claim · source · how to verify**.
>
> Maintained across all phases (NOT closed at Phase 0 end). Status legend:
> `INVENTED` = made up to make the slice run · `STRUCTURAL` = a modelling choice that may not match
> industry practice · `VERIFY` = needs a real-world check before any production claim.

## A. Rate-card figures (all INVENTED — placeholders to make the engine run)

Lane: Rotterdam (NLRTM) → New York (USNYC), FCL ocean. Currency EUR. Rate-card version `2026-10-v1`,
`validity_through = 2026-12-31` (refreshed 2026-10-21 so the demo card is current; still INVENTED).

| # | Claim | Value | Source | How to verify |
|---|---|---|---|---|
| A1 | Base ocean freight, 20GP | €1,800 / container | INVENTED | Cross-check a 2026 spot quote vs Freightos FBX (North Europe→US East Coast) / Drewry / Xeneta; interview a forwarder |
| A2 | Base ocean freight, 40GP | €2,400 / container | INVENTED | as A1 |
| A3 | Base ocean freight, 40HC | €2,550 / container | INVENTED | as A1; also verify 40HC typically prices at/above 40GP |
| A4 | BAF (Bunker Adjustment Factor) | €320 / container | INVENTED | Confirm BAF exists as a line item & rough magnitude with a forwarder / carrier tariff |
| A5 | THC origin (Rotterdam terminal handling) | €225 / container | INVENTED | Rotterdam terminal tariffs; forwarder |
| A6 | THC destination (New York terminal handling) | €290 / container | INVENTED | US East Coast terminal tariffs; forwarder |
| A7 | ISPS / security surcharge | €25 / container | INVENTED | Carrier tariff |
| A8 | Documentation / B/L fee | €65 / shipment | INVENTED | Forwarder fee schedule |
| A9 | Export customs handling (origin) | €45 / shipment | INVENTED | Forwarder fee schedule |

Resulting all-in totals used as expected values in fixtures (deterministic, integer EUR):
40HC×2 = €6,930 · 20GP×1 = €2,770 · 40GP×3 = €9,890 · 40HC×1 = €3,520. These are correct **given
the invented inputs above**; they are not real quotes.

## A′. Additional lanes (all INVENTED — the serious mock rate sheet, Q2)

Two extra lanes added to `rates/linkport-rate-sheet.xlsx` so the workbook is a realistic multi-lane
sheet. Every figure is INVENTED; a real forwarder substitutes their contracted rates and re-imports.
Rate-card version `2026-10-v1`, `validity_through = 2026-12-31` (refreshed 2026-10-21 so the demo card is current; still INVENTED), currency EUR.

**Lane NLRTM → USLAX (Rotterdam → Los Angeles), FCL ocean:**

| # | Claim | Value | Source | How to verify |
|---|---|---|---|---|
| A10 | Base 20GP | €2,200 / container | INVENTED | as A1 (Freightos/Drewry/Xeneta N. Europe→US West Coast; forwarder) |
| A11 | Base 40GP | €2,900 / container | INVENTED | as A10 |
| A12 | Base 40HC | €3,050 / container | INVENTED | as A10 |
| A13 | Base 45HC | €3,250 / container | INVENTED | as A10; also verify 45HC ≥ 40HC |
| A14 | BAF | €360 / container | INVENTED | as A4 |
| A15 | CAF (Currency Adjustment Factor) | €140 / container | INVENTED | Confirm CAF exists & magnitude with a forwarder/carrier tariff |
| A16 | THC origin (Rotterdam) | €225 / container | INVENTED | as A5 |
| A17 | THC destination (Los Angeles) | €310 / container | INVENTED | US West Coast terminal tariffs; forwarder |
| A18 | ISPS / security | €25 / container | INVENTED | as A7 |
| A19 | PSS (Peak Season Surcharge) | €200 / container | INVENTED | Confirm PSS applicability/season & magnitude |
| A20 | Documentation / B/L fee | €65 / shipment | INVENTED | as A8 |
| A21 | Export customs handling | €45 / shipment | INVENTED | as A9 |

**Lane DEHAM → USNYC (Hamburg → New York), FCL ocean:**

| # | Claim | Value | Source | How to verify |
|---|---|---|---|---|
| A22 | Base 20GP | €1,900 / container | INVENTED | as A1 |
| A23 | Base 40GP | €2,500 / container | INVENTED | as A22 |
| A24 | Base 40HC | €2,650 / container | INVENTED | as A22 |
| A25 | Base 45HC | €2,850 / container | INVENTED | as A22; verify 45HC ≥ 40HC |
| A26 | BAF | €330 / container | INVENTED | as A4 |
| A27 | THC origin (Hamburg) | €240 / container | INVENTED | Hamburg terminal tariffs; forwarder |
| A28 | THC destination (New York) | €290 / container | INVENTED | as A6 |
| A29 | ISPS / security | €25 / container | INVENTED | as A7 |
| A30 | CONGESTION surcharge | €175 / container | INVENTED | Confirm a port-congestion surcharge applies & magnitude |
| A31 | Documentation / B/L fee | €65 / shipment | INVENTED | as A8 |
| A32 | Export customs handling | €45 / shipment | INVENTED | as A9 |

Derived check (given the invented inputs): NLRTM→USLAX 45HC×1 = €4,620 (used as the AC-Q3 expected
value). Not a real quote.

## A″. Barge mode (NLRTM → DEDUI, all INVENTED)

Lane Rotterdam (NLRTM) → Duisburg (DEDUI), inland Rhine **barge**, EUR, per container. Card
`2026-10-v1`. This is the first non-FCL mode; the figures are placeholders to exercise the
multi-modal engine, not real barge rates.

| # | Item | Value | Status | How to verify |
|---|------|-------|--------|---------------|
| A33 | Base 20GP | €280 / container | INVENTED | Rhine barge operator tariff (e.g. Contargo / Danser) / forwarder |
| A34 | Base 40GP / 40HC | €420 / container | INVENTED | as A33; verify 40' ≥ 20' |
| A35 | LWS (Low-Water Surcharge) | €95 / container | INVENTED | Confirm LWS exists, is VARIABLE with Rhine water level (we model a flat line), and rough magnitude |
| A36 | THC origin (Rotterdam barge terminal) | €95 / container | INVENTED | Rotterdam inland barge terminal tariff |
| A37 | THC destination (Duisburg) | €110 / container | INVENTED | Duisburg (duisport) terminal tariff |
| A38 | DOC (documentation) | €35 / shipment | INVENTED | forwarder |

Derived check (given the invented inputs): NLRTM→DEDUI barge 40HC×1 = €755; 20GP×2 = €1,195
(used as the AC-B1 expected values). Not a real quote.

## B. Pricing structure (STRUCTURAL — modelling choices that may not match practice)

| # | Claim | Source | How to verify |
|---|---|---|---|
| B1 | A quote = base ocean freight + per-container surcharges + per-shipment fees, summed to one all-in total | STRUCTURAL | Confirm forwarders quote an itemised base+surcharge structure for FCL |
| B2 | BAF, THC (both ends), ISPS are charged **per container**; doc fee + export customs are **per shipment** | STRUCTURAL | Verify which charges scale per-container vs per-shipment |
| B3 | All amounts are whole EUR (no cents, no FX) | STRUCTURAL/INVENTED | Real quotes may carry cents and currency conversion; Phase 0 ignores FX deliberately |
| B4 | A rate card has a single flat validity window | STRUCTURAL | Real rates vary by sailing date, carrier, contract vs spot |
| B5 | No margin/markup modelled — the "rate" is the customer-facing price | STRUCTURAL | Forwarders add margin; out of Phase 0 scope |
| B6 | A card is usable through its `validity_through` date inclusive, checked against the quote date in **UTC**; the cargo-ready date is not yet considered | STRUCTURAL | Confirm whether forwarders price on quote date, cargo-ready date or sailing date, and which timezone governs validity (P1 adds valid_from/valid_to per line) |

## C. Lane / scope / mapping (STRUCTURAL + VERIFY)

| # | Claim | Source | How to verify |
|---|---|---|---|
| C1 | "Rotterdam" → UN/LOCODE `NLRTM`; "New York" → `USNYC` | VERIFY | UN/LOCODE registry (these codes are real; the *mapping from free-text* is the assumption) |
| C2 | Quote is **port-to-port** (not door-to-door); incoterm affects what's included but Phase 0 prices port-to-port regardless | STRUCTURAL | Confirm with a forwarder; door/door changes the cost basis |
| C3 | Container types of interest are 20GP, 40GP, 40HC, and 45HC (45HC added in Q2 for the new lanes; the demo NLRTM→USNYC lane prices only the first three) | STRUCTURAL | Reasonable for trans-Atlantic/Pacific FCL; confirm 40HC/45HC usage |
| C4 | Only FCL ocean is in scope; LCL/air/rail → escalate | Plan decision | n/a (scope choice, not a domain fact) |

## D. "What a typical quote email looks like" (INVENTED)

| # | Claim | Source | How to verify |
|---|---|---|---|
| D1 | A forwarder customer emails free-text requests naming origin, destination, container type/qty, sometimes incoterm/commodity/ready-date | INVENTED | Collect real anonymised quote-request emails from a forwarder |
| D2 | Requests routinely omit fields (so escalation is realistic, not a strawman) | INVENTED | as D1 |
| D3 | Emails carry noise (signatures, quoted threads, pleasantries) the extractor must ignore | INVENTED | as D1 |
| D4 | Linkport Forwarders BV is a fictional Rotterdam SMB; its reply tone/branding is invented | INVENTED | n/a (fictional tenant) |
| D5 | The Phase-1C stub mailbox corpus (packages/ingest/src/stub-transport.ts) = verbatim copies of golden fixtures 01/04 (so it inherits D1–D4); its `receivedDateTime` timestamps are fabricated, only to drive the poll cursor | INVENTED | n/a (a test stand-in; replaced by real Outlook mail when the live transport is wired) |
| D6 | Mail moved into the quote folder (by a rule or a person) keeps its original `receivedDateTime`, and arrives within 24 h of it — so a 24 h poll lookback (`QUOTEAGENT_POLL_LOOKBACK_HOURS`) catches it; later moves are still missed until Graph delta sync (P4) (P1a close-out C3) | INVENTED window; the receivedDateTime behaviour is from the review finding, unverified | Move an old message into a test folder and read it via Graph; ask a forwarder how late mail is triaged into the quote folder |
| D7 | Graph REST message ids change when a message moves folders (no `Prefer: IdType="ImmutableId"` is sent), so the Graph id alone cannot dedup a message moved out and back in; the RFC 5322 `internetMessageId` is stable across moves and is the second dedup key (unique per tenant where present, migration 0032, review R2 #8). Requesting immutable ids is the P4 option. A message Graph reports without an internetMessageId still dedups on its Graph id only | VERIFY (Graph docs on immutable ids / internetMessageId) | Move a message out and back in a test mailbox and compare `id` and `internetMessageId`; Graph `Prefer: IdType="ImmutableId"` docs |

## E. Agent-behaviour thresholds (INVENTED defaults, to tune against fixtures)

| # | Claim | Value | Source | How to verify |
|---|---|---|---|---|
| E1 | Overall-confidence escalation threshold | 0.75 | INVENTED | Tune on the golden set; justify the chosen band in the eval write-up |
| E2 | Required fields to quote | origin, destination, mode, container_type, container_qty | STRUCTURAL | Confirm these 5 are sufficient to price an FCL quote with a forwarder |
| E3 | Token→USD cost constants for the stdout cost log | (pinned config) | VERIFY | Check against current Anthropic pricing at build time |
| E4 | Per-field confidence floor for the fields that price the request (origin, destination, mode, service; containers for FCL, weight + volume for LCL) | 0.5 | INVENTED | Calibrate on the golden set + real mail: per-field accuracy vs reported confidence |

## F. Open verification path

- The canonical plan notes a possible freight-forwarder contact (Airwaves, listed in memory) who
  could sanity-check Section A/B/C **post-launch, for assumption-verification only** — no build
  commitment. Until then, every figure above stays labelled INVENTED.

## G. Knowledge corpus (Q3 RAG — all INVENTED / curated)

The `knowledge/*.md` corpus (surcharge & fee glossary, incoterms summaries, Linkport quoting policy,
lane/port notes) is authored content for the fictional Linkport — definitions, policy clauses, and
lane notes are written to read plausibly, NOT sourced from authority. They ground the *reply prose*
only (never the price). Verify each glossary definition against a carrier/forwarder tariff and a real
Incoterms 2020 reference; the lane/port operational notes (routing/transit) are especially invented.

| # | Claim | Source | How to verify |
|---|---|---|---|
| G1 | Surcharge/fee definitions (BAF, CAF, THC, ISPS, PSS, CONGESTION, DOC, EXPORT_CUSTOMS) | INVENTED | Carrier tariff + forwarder fee schedule |
| G2 | Incoterm summaries (FOB, CIF, EXW, DAP) | INVENTED summary | Cross-check ICC Incoterms 2020 |
| G3 | Linkport quoting policy (validity, port-to-port basis, inclusions/exclusions, booking) | INVENTED (fictional tenant) | n/a (fictional) — confirm shape with a forwarder |
| G4 | Lane/port notes (NLRTM/USNYC/USLAX/DEHAM) | INVENTED | UN/LOCODE registry; a forwarder for routing/transit |
| G5 | Gemini embedding model id `gemini-embedding-2`, 768-dim, auto-normalized; REST body uses camelCase `outputDimensionality` (Gate-4 fix #2) and encodes the task as an in-prompt instruction (no `taskType` param) | **LIVE-CONFIRMED 2026-05-31** | Verified end-to-end: `rag:index` embedded the corpus at 768-dim (the length assert did not throw) and `eval:rag` + the pgvector `match_knowledge` smoke both ranked 3/3 against the real API. The model id, 768-dim output, and camelCase request shape are confirmed; only the corpus *content* (G1–G4) remains INVENTED |

## H. Pricing core v2 (P1a) — STRUCTURAL assumptions (verify with a forwarder)

| # | Claim | Source | How to verify |
|---|---|---|---|
| H1 | Commercial rounding is **half away from zero**, once per charge line, to the currency's minor unit; totals are exact sums of lines | By analogy to VAT practice (Hoge Raad 2009 Ahold; Reg. 1103/97 Art. 5) — not freight-specific | Check a forwarder's invoicing/ERP rounding settings |
| H2 | LCL revenue tons = max(tonnes, m³) with 1 t = 1 m³ (W/M 1:1), rounded **up** to 3 dp | INVENTED convention (common in rate guides; unverified) | Carrier/co-loader LCL tariff rules |
| H3 | Stated cargo totals that differ from piece-derived totals by > 2% are a conflict; when only some pieces are weighed, their sum is a lower bound and a stated total more than 2% below it is a conflict too (P1a close-out A1) | INVENTED threshold | Reviewer feedback on real emails |
| H4 | Pricing date = max(as-of, cargo-ready date); a line must be valid on both | INVENTED policy (carrier contracts may govern by ETD or gate-in) | Carrier contract terms |
| H5 | FX snapshot max age 7 days; conversion via base rates (ECB EUR-based) with one rounding | INVENTED policy | Forwarder treasury practice |
| H6 | Quote validity default 14 days, capped by every component rate's validity | INVENTED | Forwarder quote T&Cs |
| H7 | Dangerous goods / temperature control not stated (by the model, and no hazard marker in the email text — H14) = quoted as general cargo, with a visible assumption line | INVENTED policy | Forwarder practice; legal review |
| H8 | Margin applies to BUY lines only; SELL (all-in) tariffs pass through unchanged | STRUCTURAL | Forwarder pricing desk |
| H9 | Mixed-equipment offers charge shipment-level fees once and require them to be identical across lines | STRUCTURAL | Carrier contract structure |
| H10 | A 45' container counts as 2 TEU (some carriers count 2.25) | STRUCTURAL | Carrier tariff TEU rules for PER_TEU charges |
| H11 | Phrasebook translations (NL, DE, ES, PT, ZH) are correct, natural and commercially appropriate | INVENTED (written without native review) | Native-speaker review per language before customer use |
| H12 | Legacy rate cards have no start date; they are treated as valid from 2000-01-01 through their validity_through | STRUCTURAL | Confirm forwarders' cards have no meaningful start date, or add valid_from to the legacy schema |
| H13 | Margin rules match lane ends on the forwarder's OWN port groups (tenant config), never on a carrier tariff's groups; a rule naming a group the tenant does not define is a configuration error (P1a close-out A5) | STRUCTURAL | Forwarder pricing desk: confirm margin policy is set on the forwarder's own regions, not per carrier sheet |
| H14 | Hazard-scan lexicon (`HAZARD_LEXICON`, packages/core/src/gate/hazards.ts; P1a close-out B1, reviews R1 + R3). Invisible format characters (Unicode Cf: zero-width space, soft hyphen, word joiner) are removed, the text is NFKC-normalised and Cyrillic/Greek look-alike letters are mapped to Latin, for the scan only; Latin markers use ASCII word edges. STRONG markers always escalate: UN + 4 digits (also "UN No: 1263", "UN# 3480", "UN-Nummer", "UN n°", "UN–3480", "U.N. 3480", "UN编号：3480", fr/es/pt "ONU 1263", title-case "Un 3480", glued "un3480" — so a sentence-initial "Un 2027 …" also escalates); hazard class n(.n) (class/classe/clase/Klasse, Gefahren-/Gefahrgutklasse, "classe de danger", "clase de peligro", "classe de risco", "Class: 9"; not when followed by shipper/customer/carrier…); IMDG/IMO + class number; 第9类; lithium batteries (en/de/nl/fr/es/pt, lithium iron phosphate, Li-ion/lithium-ion, LiFePO4, LiPo batteries, 锂电池); reefer, 20/40/45 RF/RH/RE/HR/RQ/REHC, ISO 22R1/45R1 (also glued to a count: "2x40RH"), Kühl-/koelcontainer, frigorifique, contenedor/contêiner frigorífico, 冷藏箱/冷箱, 冷柜 only after a container size ("40尺冷柜"; bare 冷柜 is a household freezer); temperatures with °/℃, a degree word (also signed without a unit: "-18 Grad", "minus 18 degrees"), a sign ("-20C", "+4C"), "º" glued to C ("4ºC", "2-8ºC"), a range ("2-8C"; not after a capitalised address label: "Room 12-14F", "Units 3-5C") or a set-point context ("keep at", "store at", "temp."; a "set point"/"setpoint" number needs no unit: "set point -18"); "º" spaced from a letter is an ordinal ("3º C" is a floor). An ambient storage ceiling of ≥ 30 °C / 86 °F ("store below 30°C", "max. 35 °C") is not a marker; a lower or signed ceiling ("below 25°C", "below 8°C") is. WEAK words escalate unless directly negated (a negation word immediately before, optionally a copula or "classified as"; or a complete ": no"-style answer after): dangerous, hazardous, hazmat (not "dangerous to wait", "hazardous weather/roads"), DG/DGR/HAZ only when labelling cargo ("DG cargo", "(DG)", "DG:", "DG货物", "cargo is DG." — not initials or company names), IMDG, bare "IMO:" (not a 7-digit ship IMO number), Gefahrgut/Gefahrgüter/gefährlich, gevaarlijk(e), dangereux/-ses, peligroso/-a, perigoso/-a, 危险品; frozen (not of prices: "rates are frozen until …"), chilled, refrigerated, refrigeration (not "refrigeration equipment/compressors/…"), temperature-controlled, cold chain and de/nl/fr/es/pt/zh equivalents (not the appliances Tiefkühltruhe/-schrank/-gerät, not 冷冻机/冷冻设备) (zh negations 非/无/无需/不需要…). Assumes every lithium battery and every stated temperature needs a specialist; a negation further away ("pas de matières dangereuses") still escalates (fail closed). A pure label word used as a form field (reefer, Kühlcontainer; the weak DG/temperature words; also bare "IMO:") is cancelled by a complete answer after it ("Reefer: no", "DG: N/A", "冷藏：否" — no/none/n/n/a/n.a./false/nein/nee/non/否/无, then at most one punctuation mark and the end of THAT line; review R3: "N.W. 500 kg", "No. 18650 cells" and an answer on the next line are not answers), only for that occurrence; UN numbers, class numbers, lithium batteries (cargo, not a label — review R3) and temperatures are never cancelled. A line like "DG: no, but …" therefore escalates (fail closed). Known false positives, kept fail-closed (they escalate to a human): "DG: Mr. Peters will confirm", "chilled out team", "We are not a reefer operator". The lexicon is a best-effort backstop to be tuned on real mail in P4; the quote's "priced as non-hazardous general cargo" assumption line remains the contractual safety | INVENTED (written without real forwarder mail) | Run the scan over a corpus of real anonymised quote emails: count false positives on general cargo and misses on DG/reefer; review the lexicon and the lithium rule (Section II exceptions) with a DG-certified forwarder |
| H15 | Customer-facing LCL figures are rounded for reading only: weight to whole kg (below 1 kg one decimal, "0.4 kg", and grams to 3 dp when one decimal would read 0 — review R3), volume and line quantities (m³, t, W/M) to 3 dp, half away from zero, in the draft's number locale ("1,996 kg / 5.097 m³ (5.098 W/M)"); prices, receipts and the guard use the exact quantities (P1a close-out D3) | INVENTED presentation policy | Ask a forwarder how LCL quotes state weight/volume (kg vs t, decimals) and whether customers expect the chargeable W/M shown |
| H16 | A legacy THC code naming a lane port (a token equal to the port's UN/LOCODE or its 3-letter location part, e.g. THC_RTM on NLRTM→USNYC) is that end's terminal handling; a THC code naming neither or both ends is labelled neutrally "Terminal handling" — the card's own description text is never shown to the customer (render contract: no tariff free text) (P1a close-out D3) | INVENTED convention, read from the demo card (A5/A6) | Check real forwarders' Excel cards: how they code origin/destination THC; add an explicit side column to the legacy schema if codes vary |
| H17 | Incoterm → scope of a port-to-port quote (`INCOTERM_SCOPE`, packages/core/src/draft/present.ts; P1a close-out A8, review R3): EXW and FCA start at a named place before the port of loading (collection + pre-carriage not included); DAP and DPU end at a named place after the port of discharge (on-carriage + delivery not included); DDP additionally puts import clearance, duties and taxes on the seller; CPT and CIP oblige the seller to contract carriage to a named place of destination, taken as beyond the port (on-carriage to the named place not included); CIF and CIP oblige the seller to insure the goods (an "insurance not included" line; CIP adds both lines); FAS/FOB/CFR are port terms (no line). The named place is not extracted, so a term naming the port itself (e.g. "FCA Hamburg", "CPT New York port") still gets the line (redundant, not wrong). Lines are added only on PORT_TO_PORT, the only service the gate prices — every sentence says "port-to-port"; door services (refused by the gate) get none until P1c prices them. Incoterm-keyed local charges are P1c | Unverified summary of the ICC Incoterms® 2020 rules as commonly published (written from general knowledge; NOT checked against the ICC text in this task) | Verify each rule — especially the CPT/CIP place of destination and the CIF/CIP insurance obligation (A5/B5 articles) — against the ICC Incoterms® 2020 publication (ICC Publication No. 723E); ask a forwarder whether CPT/CIP requests should carry the on-carriage caveat and how named places are quoted |
| H18 | The three incoterm scope sentences (`incoterm_scope_*` in the phrasebook) are correct, natural and commercially appropriate in en/nl/de/es/pt/zh | INVENTED — machine-written translations, no native review (as H11) | Native-speaker review per language; forwarder review of the English wording before customer use |

## I. Mock world (P1a) — INVENTED, informed by public 2026 market bands

| # | Claim | Source | How to verify |
|---|---|---|---|
| I1 | Ocean FCL bands per 40' (e.g. FE→N Europe $2,800–4,600; FE→USWC $5,000–8,500; N Europe→USEC $2,400–3,300) | Secondary: Drewry WCI 2026-10-15, Xeneta 2026-10-07 (docs/research/mock-world-spec.md) | Compare with a forwarder's Q4 2026 buy rates |
| I2 | 20' = 0.72 × 40'; 40HC = 1.03 × 40' | INVENTED within researched ratio ranges | Carrier FAK sheets |
| I3 | Emergency bunker surcharge USD 400/40', 200/20' | Secondary (2026 Hormuz-related carrier notices) | Carrier surcharge notices |
| I4 | Local charge levels per currency (THC, ISPS, DOC, CFS) | Secondary (public forwarder tariff, carrier THC sheets) for EUR/USD; INVENTED for ZAR/BRL | Local tariffs per port |
| I5 | LCL bands per W/M and minimum = 1 W/M | Low-confidence secondary / INVENTED | Co-loader LCL tariffs |
| I6 | Margin policies: FCL markup 10% on freight + surcharges; LCL gross margin 15% with a minimum (EUR 75 / USD 85 / ZAR 1,500 / BRL 450) | INVENTED | Forwarder pricing policy |
| I7 | Six fictional companies and carriers do not collide with real registered names | Web search only | Company registries (KvK, Handelsregister, state SOS, ACRA, CIPC, CNPJ) |
| I8 | A date without a year ("ready Nov 10") is not resolved: the extractor reports only fully stated dates, so pricing uses as_of | Design choice (no guessing) | Anchor partial dates on the email's received date (P4) and check against forwarder practice |
| I9 | Golden-set emails (26 mock-world, 6 languages) represent real quote-request phrasing | INVENTED by the builder | Replace/extend with anonymised real inbound emails from a design partner |
| I10 | Fixture incoterm expectations (P1a close-out B4) are read by hand from each email: only an Incoterms rule the email writes counts (e.g. "FOB Shanghai", "FCA Hamburgo", "CIF New York"); "Zustellung frei Haus" (m17) and "CY/CFS" (m08) are taken as delivery/service terms, not Incoterms, so null. A ready date is asserted only when the email gives a full date (01: 12 June 2026; m25); "end of June", "around 20 June", "early November" are not asserted | INVENTED reading (no forwarder review) | ICC Incoterms 2020 rule list; ask a forwarder how "frei Haus" and CY/CFS requests are quoted in practice |
| I11 | `--fresh-mock-world` (CLI, live demos only; P1a close-out D4): moving the FX snapshot date and every tariff date by the same number of days, with the rates unchanged, is a fair stand-in for "current" mock data — the October 2026 bands (I1–I5) and ECB rates are simply relabelled to the run's date. The re-dated FX is labelled "Mock FX … re-dated", so drafts say "reference rates", never "ECB reference rates" of a date the ECB did not publish them. Evals and replay always use the pinned 2026-10-21 data | INVENTED demo convenience | Before any customer-facing demo, refresh the mock world from current market bands and a real ECB fixing instead (scripts/gen-mock-world.ts) |

## J. Security limits (known, accepted until the named phase)

| # | Limit | Why it is accepted now | Fix |
|---|---|---|---|
| J1 | "Only a reviewer's approval starts a send" (migrations 0024–0028) holds only while the Supabase service_role key stays with the owner: the key can mint a "reviewer" through the GoTrue admin API (create a user and a profile, sign in, call approve_request), which the database cannot tell apart from a real person (review R2 #2) | The worker needs a server-side credential today and only the owner holds it | A dedicated least-privilege worker database role / tenant-scoped worker tokens instead of the service key (roadmap P3) |

## K. Air general cargo (P1b) — rules from `docs/research/air-pricing-worked-examples.md`

Status column: **VERIFIED** = first-party text read (IATA, airline, regulator) · **SECONDARY** = quotes a
primary we could not read · **INVENTED** = our own choice or data. R/D/O/W numbers refer to the research
note. Every row is still an assumption until a forwarder confirms it.

| # | Claim | Status | Source | How to verify |
|---|---|---|---|---|
| K1 | Airport list (`packages/core/src/places/airports.ts`, 56 airports: major airports and cargo hubs, plus the other major airports of listed cities — STN, LTN, ORY, SHA, PKX, DWC, SAW, LIN, GMP, HHN — so naming one never passes as another, review A and final review L2): IATA code, official name and country | VERIFIED (data) | OurAirports `airports.csv`, public domain, retrieved 2026-11-27 (NOTICE) | Re-check against a fresh OurAirports file or the IATA airport code search before adding codes |
| K2 | Each airport's served city (e.g. NRT and HND → Tokyo; EWR → New York) and the multilingual city names and aliases (en/nl/de/es/pt/zh); "Kanton" is not used for Guangzhou (it is also a Swiss canton) | INVENTED (machine-written, no native review — as H11) | Written by the builder; OurAirports municipality differs for some airports | Native-speaker review per language; a forwarder confirms which airports customers mean by a city name |
| K3 | Air ends are identified by a listed IATA code only: a missing or unlisted code → `missing_required_field` (origin/destination), never a UN/LOCODE fallback; a code that contradicts the place text, or the same airport at both ends → `ambiguous_request` | INVENTED policy (design spec §1) | P1b design 2026-11-27 | Reviewer feedback on real air requests (how often a valid but unlisted airport is asked for) |
| K4 | A city name in the place text is consistent with every listed airport of that city ("London" → LHR or LGW); naming an airport itself ("Heathrow", or the code in capitals) narrows it to that airport ("London Heathrow" + LGW contradicts) | INVENTED (structural) | Design choice | Forwarder: do customers who write a city accept any of its airports? |
| K5 | Air is quoted airport-to-airport, which is the existing `PORT_TO_PORT` service; door services stay out of scope | INVENTED (structural, design spec §1) | P1b design 2026-11-27 | Forwarder: confirm customers read "port-to-port" as airport-to-airport on an air quote |
| K6 | The volume divisor is tariff data per AIR line (`volume_divisor`), default 6000 cm³ per kg; 5000/7000 or carrier factors are per-line overrides, never inferred from a mode name | VERIFIED (6000: R3, IATA EACP p.32) · INVENTED (default-when-absent policy, D1) | Research R3, R19, D1 | Ask a forwarder which divisor each carrier contract uses; check TACT Rules 3.9.4 for current exceptions (O8) |
| K7 | Weight-break freight is one charge: N = the charge's own `rate` from 0 kg, Q breaks in `breaks` with inclusive minimums, M = its `min`, once per AWB | VERIFIED (rate classes M/N/Q: R8, EACP) · SECONDARY (M per consignment: R10, TACT via ASEAN; AA per-commodity exception left out, D6) | Research R8, R9, R10, D5, D6 | Compare with a real carrier rate sheet and TACT Rules 3.4.1 |
| K8 | The higher-weight-break rule ("a lower charge at a published higher minimum weight applies") is on by default, switchable per AIR line (`higher_break_rule`) | VERIFIED (R11, EACP p.31) · INVENTED (per-line switch) | Research R11 | Confirm with a forwarder whether any contract rates disable it |
| K9 | Tariff load requires break minimums > 0 and strictly increasing, and rates non-increasing from N through the breaks; otherwise the snapshot is invalid (`tariff_config_error`), because the min() break selection is only safe on monotonic tariffs | INVENTED (design requirement, D5) | Research D5 | Check real carrier sheets for non-monotonic breaks; if they exist, price them by explicit band instead |
| K10 | Air surcharges and fees state their basis per charge — `PER_KG_CHARGEABLE` or `PER_KG_GROSS` (optional min/max), `PER_SHIPMENT` for per-AWB fees, `PCT_OF` — with no global default; AIR lines refuse container, W/M and B/L bases, and sea lines refuse the per-kg bases | CONFLICTING sources (fuel and security bases differ by carrier and station: R14, R15) → INVENTED choice (D7); refusing `PER_BL` on air (an air waybill is not a bill of lading) is INVENTED | Research R13–R17, D7 | Map a real carrier's other-charges table onto these bases; confirm PER_BL never appears on an air sheet |
| K11 | Chargeable weight = max(gross, volume weight), the shipment's sum against the shipment's sum, never a per-piece maximum. Tariffs rated per lb and per-piece charges cannot be expressed (breaks are per kg and there is no per-piece basis), so a tariff using them is refused at load (`tariff_config_error`). Mixed commodity groups on one AWB are not detected: such a request is priced as one general-cargo shipment | VERIFIED (R1: EACP p.31, CTA R28; R7: AA TACT 8.3 §3.9) + SECONDARY (R7: ASEAN "Incorrect" per-piece case) · INVENTED (scope: no lb, per-piece or commodity-group rating; final review) | Research R1, R7, D4; tests W5, W6, W7, W10, W12 | Re-read TACT Rules 3.9 (O1); forwarder: how often one air request mixes commodity groups or is rated per piece |
| K12 | Each dimension is rounded half up to a whole unit in the unit it was given: mm and m are converted exactly to cm first; inches stay inches; feet are converted exactly to inches (×12) | VERIFIED (half-up to whole cm/in: R4, EACP p.32, CTA R4) · INVENTED (feet → inches; the sources name only cm and inches) | Research R4, D2; tests W1, W2, W3 | Ask a forwarder how feet dimensions are entered on an AWB |
| K13 | Volume weight = Σ piece volumes ÷ divisor, truncated to 3 dp, then up to the next 0.5 kg; gross weight also goes up to the next 0.5 kg, at every weight | VERIFIED (next half kg: R5, CTA R4) · SECONDARY (R5b TACT wording via ASEAN; 3-dp step R5c) · INVENTED (truncation rather than rounding at 3 dp — O6, pinned by W14) | Research R5, R5b, R5c, D3, O6; tests W1–W8, W14 | Current TACT Rules 3.9.4 text, or a carrier's AWB rating of a W14-type edge |
| K14 | 366 in³/kg is used only with the 6000 cm³/kg divisor (IATA's pair); with any other divisor, and whenever one shipment mixes inch and metric pieces, inch dimensions are converted exactly to cm (1 in = 2.54 cm) and rounded to whole cm | VERIFIED (6000 ↔ 366: R3, EACP p.32) · INVENTED (non-6000 and mixed-unit handling; design spec §2) | Research R3, D2 | Ask a forwarder how inch dimensions are rated on a 5000 or 7000 divisor, and how a mixed-unit packing list is entered |
| K15 | A stated total volume with no piece dimensions is volume-weighted directly: m³ × 10⁶ ÷ divisor, or cft × 1728 ÷ 366 on the 6000 divisor (cft converted exactly to cm³ otherwise), with the same truncate and half-kg steps | INVENTED (IATA's rule is stated on the greatest dimensions, R2; using a stated total is our choice; arithmetic derived from R3) | Research R2, R3; design spec §2 | Forwarder: is a customer's stated m³ accepted for an air quote, or are dimensions always required? |
| K16 | Gross weight is the sum of actual weights in exact kg (lb × 0.45359237 with no intermediate rounding), then up to the next 0.5 kg; the request's 3-dp canonical kg is not used for this step. Tariffs rated per lb (whole lb, ÷ 166) are out of scope | VERIFIED (R5) · SECONDARY (R3b, R6 pounds via ASEAN) · INVENTED (exactness choice) | Research R3b, R5, R6 | Check how a US-origin carrier converts lb to kg on a kg-rated AWB |
| K17 | `PER_KG_CHARGEABLE` surcharges and fees are charged on the physical chargeable weight (W12: 293.0 kg), never on the weight a higher break was rated at (300.0 kg) | INVENTED (no source says; research O3, D8) | Research O3, D8; test W12 | Ask a forwarder; check a carrier invoice where freight was rated at a higher break |
| K18 | `PER_KG_GROSS` charges use the gross weight rounded up to 0.5 kg (W12: 259.0 kg), not the raw sum | INVENTED (research O5) | Research O5; test W12 | Check a station tariff charged "per kg actual weight" (e.g. LH FRA THC, Belgian screening) |
| K19 | When the freight minimum M applies, per-kg surcharges still apply on CW, each with its own min/max per AWB, independent of M (W13: M 120.00 + fuel 17.60) | INVENTED (research O4) | Research O4; test W13 | Ask a forwarder / carrier how fuel and security are billed on a minimum-charge AWB |
| K20 | Weight-break selection: the actual-weight break by default; another eligible break (a lower one, or a higher one rated at its minimum when the higher-break rule is on) replaces it only when its amount is strictly lower, so a tie keeps the actual-weight break; each product is rounded once, half away from zero, to the currency's minor unit; then max(M, freight) | VERIFIED (higher-break rule R11, EACP; charge rounding R12, CTA) · SECONDARY (breakpoint formula R11b, ASEAN) · INVENTED (tie rule, D5) | Research D5, R11, R11b, R12; tests W9 a–f, six breakpoints, four edges, O11 | TACT Rules 3.4/3.9 (O1) and Res. 504 text (O2) |
| K21 | A weight-break freight charge may not set `max` (a load error): a cap has no defined meaning next to M and the break selection | INVENTED (no source seen) | Design choice (P1b T4) | Ask a forwarder whether any air rate sheet caps freight |
| K22 | An LCL or AIR request that carries a container or ULD line ("40HC", "AKE", "PMC pallet") escalates `out_of_scope_container` (naming `containers`). It applies to LCL too because a container line contradicts a loose-cargo mode: LCL and AIR price weight and volume only, and ULD rating is out of scope | INVENTED policy (review A) | Design choice | Forwarder: how often air/LCL requests name ULDs or containers, and whether "1 × 40HC LCL" should be asked about instead |
| K23 | One air shipment above 150,000 kg gross or 900 m³ is implausible → `request_too_large`. Ceiling chosen just above a large freighter's payload (roughly the largest single-aircraft loads in service; 900 m³ = 150,000 kg at 6000 cm³/kg) | INVENTED (approximate; aircraft figures from general knowledge, not checked) | Review A | Check against carriers' published freighter payload and volume limits; a forwarder for charter-size requests |
| K24 | In an airport place text, a capitalised three-letter token counts as an IATA code unless it sits between two all-caps words ("CIUDAD DEL CABO" is Cape Town, not DEL); codes before or after a name still count ("LONDON LHR", "Dubai DWC") | INVENTED (structural, review A) | Design choice | Run the check over real air request place texts; count codes missed and false codes |
| K25 | Air charge codes and their customer labels: AF air freight; MYC fuel, SCC security, AWC air waybill fee (IATA Res. 600a other-charge codes + "C" due carrier); XRC screening (Lufthansa's "XR" code + "C"; no IATA screening code was found) | VERIFIED (MY, SC, AW and the A/C suffix: R16, EACP App. C) · SECONDARY (XR: R15, LH-C) · INVENTED (AF, XRC as our codes) | Research R15, R16, D10; `phrasebook.ts` KNOWN_CHARGES | Map a real carrier's AWB other-charges box onto these codes |
| K26 | Air presentation text — the cargo line "Chargeable weight 293.0 kg (gross 259.0 kg, volume 293.0 kg)", "Rated at 300.0 kg (higher weight break)", "approx. 1 day transit" and the five air charge labels — in nl/de/es/pt/zh are correct and natural | INVENTED (machine-written, no native review — as H11) | P1b T5 phrasebook | Native-speaker review per language before customer use |
| K27 | A customer reads air weights best as one decimal on the 0.5 kg grid; the rated-at line is shown on total-only (cost-based) options too, since it states a weight, not an amount; an airport is named by its served city and code ("New York (JFK)"); an option rated on another volume divisor states its own chargeable weight under its heading | INVENTED (presentation choices) | P1b T5 | Forwarder review of a sample air quote email |
| K28 | Mock-world air rates (2026, per kg unless noted), rated in the origin's currency: N EUR 3.80–4.60 (AMS→JFK), EUR 4.20–5.20 (AMS→SIN), ZAR 55–70 (JNB→LHR/AMS), USD 3.80–4.80 (ORD→FRA), USD 4.20–5.40 (LAX→NRT); Q45/Q100/Q300/Q500/Q1000 = 82/68/60/55/50 % of N; M EUR 75–95, USD 85–110, ZAR 1,300–1,700 per AWB; fuel EUR 0.95–1.25 / USD 1.00–1.35 / ZAR 16–22 and security EUR 0.12–0.20 / USD 0.15–0.22 / ZAR 2.00–3.50 per chargeable kg; screening EUR 0.05–0.08 / USD 0.06–0.09 / ZAR 1.00–1.50 per gross kg, min EUR 25–35 / USD 30–40 / ZAR 450–650; AWB fee EUR 30–40 / USD 35–45 / ZAR 550–750; transit 1–2 days; air margin markup 12 % on freight + surcharges, minimum EUR 45 / USD 50 / ZAR 850 / BRL 260 per AWB | INVENTED (no market source read; seeded draws inside these bands, `build.ts`) | P1b T6 | Compare with a forwarder's Q4 2026 air buy rates and a carrier's surcharge notices |
| K29 | The six mock airlines (Polderwing Cargo, Kestrelline Air Cargo, Karoowing Cargo, Veldtwind Air Cargo, Bluestem Air Cargo, Cindercrest Air Freight) are fictional and do not collide with real airline names | INVENTED (not checked against registries or the IATA airline list) | P1b T6 | Search the IATA airline designator list and company registries |
| K30 | The air golden-set emails (m20, m29–m35, held-out x13–x16; en/es/nl/de/zh) represent real air quote requests, and their hand-written gold readings are right: "2 boxes, 120 x 80 x 100 cm, 300 kg total" = two pieces of those dimensions with a stated total weight; "1 pallet, … 190 kg" = that piece's own weight; "airport to airport" (or no service stated, m20) = `PORT_TO_PORT`; an air email that names a city and an airport code ("Johannesburg (JNB)") identifies that airport | INVENTED by the builder (no real air emails, no forwarder review) | P1b T6 fixtures | Replace/extend with anonymised real air requests from a design partner |
| K31 | Air quotes' service and incoterm scope lines (`assume_airport`, `incoterm_scope_air_*` in the phrasebook; P1b air T5 follow-up) are correct, natural and commercially appropriate in en/nl/de/es/pt/zh: "Airport-to-airport service" and "airport of departure" / "airport of destination" in place of the port wording, with the same incoterm → scope mapping as sea (H17, "named place" read as beyond the airport); nl and de keep the English "airport-to-airport" as the sea lines keep "port-to-port" | INVENTED (machine-written translations, no native review — as H11, H18) | P1b air T5 follow-up; `phrasebook.ts`, `present.ts` AIR_WORDING | Native-speaker review per language; forwarder review of the English air wording before customer use |


## L. Road EU (P1b road) — rules from `docs/research/road-eu-pricing-worked-examples.md`

Status column as in K, plus **CONFLICTING** = first-party sources disagree (the research lists them; the
engine takes the value as tariff data). R/D/O/W numbers refer to the road research note. Every row is
still an assumption until a forwarder confirms it.

| # | Claim | Status | Source | How to verify |
|---|---|---|---|---|
| L1 | Postcode formats (`places/postcodes.ts`): NL 4 digits not starting with 0, optionally + 2 letters ("3011 AB" → "3011AB"); DE, FR, IT, ES 5 digits; BE, AT, DK 4 digits; PL "00-001" (also accepted as "00001"). A postcode is a string: leading zeros and letters are kept | INVENTED (general knowledge of the national formats; no postal-operator document read) | P1b road design §1, research W15 (leading zero) | Check each format against the UPU Postal Addressing Systems pages or the national postal operator |
| L2 | An NL end written with its four digits only ("5928") is a valid door end, matched and priced on those digits (road tariffs zone NL by the numeric part) | INVENTED (W18 writes "NL 5928"; no NL tariff read) | Research W18 | A Dutch groupage tariff: are its zones keyed on the 4 digits only? |
| L3 | A postcode that starts with its own country's code ("DE-60311", "NL 3011 AB") is accepted — the form the door key itself uses; another country's code, or the old vehicle codes ("D-60311"), is not stripped and the postcode is asked for | INVENTED (structural) | P1b road R1 | Count how real requests write postcodes; add "D-"/"A-" only if they are common |
| L4 | Road is quoted only between NL, DE, BE, AT, DK, FR, IT, ES and PL (the mock world's countries); an end in any other country → `out_of_scope_lane`, decided before asking for a missing end | INVENTED policy (design §1 lists these formats only) | P1b road R1 | Extend the list with its formats when a tenant prices another country |
| L5 | Road requests are door to door: service `DOOR_TO_DOOR`, or an unstated service (`UNKNOWN`) read as door to door; a port-based service on a road request (`PORT_TO_PORT`, `DOOR_TO_PORT`, `PORT_TO_DOOR`) contradicts the mode → `ambiguous_request` (service). Sea and air door services stay `out_of_scope_service` | INVENTED (design §1) | P1b road design §1 | Reviewer feedback: how often road requests state a port-based service, and what the customer meant |
| L6 | A road end needs both a country and a valid postcode; a missing or malformed postcode is asked for as the end (`missing_required_field` origin/destination), never guessed from the place text; the postcode is not cross-checked against the town named in the text | INVENTED (design §1; no postcode → town index) | P1b road R1 | Measure how often the extracted postcode disagrees with the written town; add a cross-check if it does |
| L7 | The same country + postcode at both ends → `ambiguous_request` (as for ports), although a move within one postcode area can be real | INVENTED (fail-closed choice) | P1b road R1 | Forwarder: are intra-postcode moves quoted as groupage? |
| L8 | Road tariffs zone postcodes by prefix: each zone has one country and its own `prefix_len`, and lists single prefixes and/or inclusive ranges of equal-length strings (DE Maut Zone 2 = "26-31; 34; 36-38; 60; 61; 63; 64; 66-69; 74-77; 97"; DK zones can use full 4-digit codes) | VERIFIED (structure: R14, DHL-BE DE Maut PDF; DHL-DK) · INVENTED (the wire shape) | Research R14, D7, W15 | Map a real carrier's zone sheet (e.g. a DE groupage tariff's PLZ zones) onto this shape |
| L9 | A postcode is zoned on its characters without the separator (PL "00-001" → "00001"); letters count (NL "3011AB"); a postcode shorter than the zone's `prefix_len` (NL four digits vs a 6-character zone) is in no zone of that length | INVENTED (structural) | P1b road R2 | A PL and an NL tariff with zones on more than the first two characters |
| L10 | Within one zone table a postcode is in at most one zone — an overlap (also across different prefix lengths) fails the load (`tariff_config_error`); separate tables may overlap (a toll table and a freight table both cover DE); zone ids are unique across a tariff's tables | INVENTED (design §2, D5/D7) | P1b road R2 | Check real zone sheets for deliberate overlaps (e.g. a city zone inside a region) |
| L11 | A door in no zone → `out_of_scope_lane` with the detail "no zone for DE 99999" — never the nearest zone | INVENTED (design §2, D7 `NO_ZONE`) | Research D7, W15 | Reviewer feedback on how often real requests hit uncovered postcodes |
| L12 | Groupage chargeable weight = the greatest of actual weight, volume × factor and loading metres × factor (MAX_OF_THREE); the DHL-SK height switch (R2) is not offered in v1 | VERIFIED (R1: DSV-NL Art. 5.2, DHL-NO, DHL-GF) · CONFLICTING with R2 (DHL-SK) | Research R1, R2, D1; tests W1, W4, W5 | A forwarder's groupage invoices: which method each partner carrier applies |
| L13 | Volume and loading-metre factors are rate-line data stored exactly as the source writes them — kg per m³ (330, 333, 150 …) or a divisor in dm³ per kg (Bring 1:3.5) — never re-expressed (W3: 247 kg, not 248); a division is rounded up at 6 dp, which never changes a CW rounded to a whole step | VERIFIED (R4, Bring) · CONFLICTING values (R3, R6 across six carriers) → data · INVENTED (6-dp step) | Research R3, R4, R6, D1; test W3 | Read each partner's conditions for its factors |
| L14 | Loading metres = Σ floor footprint ÷ the line's trailer width (default 2.4 m), not rounded (only the division is carried to 6 dp, rounded up) | VERIFIED (÷ 2.4: R5, DHL-SK, DHL-NO) · open: no source states LDM rounding (O1); DHL-NO also describes a 2.5 m wide ldm (O13) | Research R5, D3, O1, O13; test W1 | Ask a forwarder whether LDM is rounded (e.g. to 0.1 ldm) before the factor |
| L15 | Stackable pieces share floor space two-high: footprint × ⌈qty ÷ 2⌉ per piece line (pieces of different lines never share); whether a piece is stackable is the request's statement — no height, top-load or DG test is applied | VERIFIED (DHL-NL "multiples of 2") · CONFLICTING (what counts as stackable: R8) · INVENTED (per piece line; no physical check) | Research R8, D2; test W1 (two-high) | Forwarder: are stacked mixed pallets ever charged as sharing a place? Which height limit applies? |
| L16 | Stackability is never guessed: if any piece's is unknown and the line has a loading-metre term, CW is computed stacked and not stacked; the same → quoted (receipt figures from the not-stacked branch, marked unknown); different → `missing_required_field` (`stackable`) | INVENTED (design §3, D2) | Research D2 | Reviewer feedback: how often the question is asked, and whether customers answer it |
| L17 | Weight rounding is the rate line's step list (`[{ up_to_kg: 1000, step_kg: 10 }, { step_kg: 100 }]`), up to the step, applied once to the greatest of the three; when the tariff states none, whole kg up | CONFLICTING (R9: DHL-NO, DHL-NL, Bring) → data · VERIFIED default (Bring whole kg; DHL-NL kg rates) | Research R9, D4; test W4 | Check each partner tariff's rounding clause |
| L18 | A request with a stated total volume and no piece dimensions has no loading-metre term (only actual vs volume weight), even on a line with an LDM factor — it can under-charge goods that load by floor space | INVENTED (design §3) | P1b road design §3 | Forwarder: are groupage quotes given on m³ alone, or are pallet dimensions always asked? |
| L19 | `stackable` is a field an escalation can ask for (`RequestFieldSchema`) but not one the model rates: the extraction's `field_confidence` keeps its ten fields, so the extraction schema and prompt fingerprint are unchanged | INVENTED (structural) | P1b road R3 | — (design choice; revisit if the model should rate stackability) |
| L20 | Weight bands are written as the source writes them (whole kg, inclusive: "0–1,000", "1,001–2,500") and held half-open [from, to + 1); they must start at 0 kg, be contiguous (a gap or an overlap fails the load, `tariff_config_error`) and reach the line's groupage limit; weight steps are whole kg, so the chargeable weight always falls in exactly one band | VERIFIED (gaps in real tables: R27) · INVENTED (the conversion and the whole-kg rule, D5) | Research R27, D5; tests W6 | Load a real carrier band table; check whether any uses fractional-kg bounds |
| L21 | Band floor (`band_policy: CARRIER_FLOOR`, the road default): freight = max(minimum, band amount, the previous band's amount at its top weight) — never less than the top of the band below; only the immediately previous band counts; a tie keeps the band's own amount; air keeps its own higher-break rule (the opposite direction) | VERIFIED (R12: DSV-NL Art. 4.4, DHL-NL) · INVENTED (previous band only; tie) | Research R12, D6; test W6 (four weights, 1,263 kg crossover) | A carrier invoice just above a band boundary |
| L22 | A band's basis is `PER_100KG` (rate × CW ÷ 100, pro rata on the rounded CW) or `PER_SHIPMENT` (a job rate); a minimum per shipment applies to the banded freight; the banded charge has no rate of its own and no maximum | VERIFIED (R11: job rates and per-100-kg tariffs; R13: minimum per shipment) · INVENTED (one banded charge per line; no cap) | Research R11, R13; test W6 | Map a real groupage tariff onto this shape |
| L23 | Groupage limits are rate-line data (`max_cw_kg`, optional `max_ldm`); an offer above its own limit is excluded while other offers still quote; above every LTL line's limit → `request_too_large`; there is no automatic hand-off to a part-load or FTL rate | CONFLICTING (R10: 4,000 / 2,500 / 3,000 kg …) → data · INVENTED (policy) | Research R10; P1b road design §4 | Forwarder: should a groupage request above the limit be offered as FTL instead? |
| L24 | FTL is a zone → zone flat rate per truck (`PER_TRUCK`, one truck); per-km rates, minimum km, empty legs and per-km tolls are not priced; no FTL lane → `out_of_scope_lane`. FTL needs no cargo figure and has no payload check, so a load heavier than one truck is still quoted as one truck | INVENTED (D11, O9: no first-party per-km source) | Research D11, O9; design §4 | Forwarder: typical FTL payload limits; add a per-line payload limit if requests exceed one truck |
| L25 | When unknown stackability decides any offer's chargeable weight, the whole request asks (`stackable`), even if other offers could quote — quoting only those would hide an option | INVENTED (fail-closed choice) | P1b road R4 | Reviewer feedback |
| L26 | A road lane with no rate names its cause: a door in no zone of the zone tables of that mode's tariffs → "no zone for DE 99999"; otherwise "no LTL rate for A → B" / "no FTL lane rate for A → B". A zone end matches like a port group (specificity 2) | INVENTED (design §2, D7) | P1b road R4 | — (diagnostic text for the reviewer) |
| L27 | Until the road presentation exists (P1b road R7), a priced and guarded road quote escalates `out_of_scope_mode` ("… priced but not presented yet") before the draft step, keeping the computed options for the reviewer | INVENTED (temporary fail-closed) | P1b road R4 | Removed by R7 |
| L28 | The diesel index is tenant data (`fuel_indices`: series, value, unit, period, as_of), one snapshot per series, entered by the tenant (no live WOB/Destatis/Orlen feed); a tariff's fuel rule names its series and unit, and the units must match exactly — no conversion (WOB's 2,125 €/1000 l is entered as 212.50 €/100 l for a DSV-DE-style table) | CONFLICTING (R15: WOB with/without taxes, Destatis, Orlen, blends) → data · INVENTED (no unit conversion) | Research R15, D8; test W7 | Confirm which series and unit each partner's floater uses |
| L29 | The index is fresh like FX: dated on or before the quote date and at most the rule's `max_age_days` old (default 7 — a weekly series); a monthly or lagged series must say so on the rule (DSV-XS: October's index applies from 1 December) | CONFLICTING (R17 cadences) · VERIFIED (pricing on the date of sending: DSV-PL 3.8) · INVENTED (the default) | Research R17, D8 | Set each tariff's maximum age from the carrier's publication cadence |
| L30 | A TABLE floater is written as published (inclusive rows at the table's `resolution`: 0.01 €/100 l, 1 €/1000 l) and held half-open [from, to + resolution); a gap or an overlap fails the load (DSV-DE's 192.14 → 192.16, GEIS's missing 501–550). On whole-number rows a decimal index belongs to the lower row (1,300.50 → 1,201–1,300) | VERIFIED (the gaps: R27) · INVENTED (fail the load, the resolution conversion, the decimal-between-rows reading) | Research R16, R27, D5; tests W7, W11 | Ask GEIS which row 1,300.50 €/1000 l falls in |
| L31 | A STEP floater = start % + steps × step %, a step being `increment_pct` % of the base index; INCLUSIVE counts increments reached (⌊Δ ÷ inc⌋: W8, reproduces 17 of 18 DSV-XS rows on base 92.00), EXCLUSIVE only increments exceeded (⌈Δ ÷ inc⌉ − 1: DSV-PL "more than 2 %", W10); Δ is never rounded; below the base the step count is 0 | VERIFIED (DSV-PL table and 3.5) · SECONDARY (DSV-XS base 92.00 and the derived formula; O12: Aug 2025 shows 7.25 %) · INVENTED (0 steps below base for W8) | Research R16, W8, W10, O12 | Ask DSV for the ex-Schenker base and the Aug 2025 row |
| L32 | The floater applies to the line's fuel-bearing charges — FREIGHT charges by default, any other road charge only when the tariff marks it `fuel_bearing` (tolls are not, W18); shipment-level charges cannot be fuel-bearing; at most one floater per line; the % is exact and the amount is rounded once, half away from zero (W18: 21.375 → 21.38) | CONFLICTING (R18: freight only vs marked accessorials vs all freight rates) → data · VERIFIED default (DHL-PL, DSV-PL 3.7 "base transport price") · INVENTED (the shipment-level and one-floater rules) | Research R18, D8; test W18 | Check a carrier invoice: is the toll or an accessorial inside the fuel base? |
| L33 | A missing, duplicated, stale, future or other-unit index, or an index outside its table, → `tariff_config_error` naming it — never a fallback % | INVENTED (fail closed; no new escalation reason) | P1b road R5 | — |
| L34 | A zone toll (`PER_100KG_ZONE`, LTL only) = the destination door's zone rate in the charge's zone table × chargeable weight ÷ 100 (pro rata on the rounded CW), then the charge's maximum (W15: €79.00) or minimum; every zone of the table needs a rate; a destination outside the table → `tariff_config_error` | VERIFIED (R22: DHL-BE DE Maut € per 100 kg payable weight by PLZ zone, with a cap) · open (O2: pro rata or per started 100 kg) · INVENTED (destination end only) | Research R22, D9, O2; test W15 | Ask DHL-BE whether 850 kg is charged as 8.5 or 9 × 100 kg |
| L35 | A toll as a % of freight by destination is an ordinary `PCT_OF` charge on that destination's lane, with its minimum (W16 shape, priced in EUR: DKK is not a supported currency); DHL-DK's weight-band percentages and LEZ fee, and per-km tolls (DE, AT, NL, BE), are not modelled in v1 | VERIFIED (R22 shapes) · INVENTED (scope) | Research R20–R22, D9, O14, O15 | Add per-km tolls with an FTL routing source (D9) |

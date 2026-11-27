# Mock world

Six fictional freight forwarders used for demos, evals and tests while QuoteAgent has no design
partner. Regenerate with `npm run mockworld:gen` (deterministic — a test fails if these files drift).

| Tenant | City | Quotes in | Modes | Lanes (ocean) | Lanes (air, airport to airport) |
|---|---|---|---|---|---|
| `linkport` — Linkport Forwarders BV | Rotterdam | EUR | FCL, LCL, AIR | CNSHA/CNNGB/SGSIN → NLRTM; NLRTM → USNYC/USSAV | AMS → JFK/SIN |
| `elbkai` — Elbkai Spedition GmbH | Hamburg | EUR | FCL, LCL | CNSHA/CNTAO → DEHAM; DEHAM → USNYC | — |
| `prairiegate` — Prairiegate Freight LLC | Chicago | USD | FCL, LCL, AIR | CNSHA/CNSZX → USLAX; NLRTM → USNYC | ORD → FRA; LAX → NRT |
| `lumenstrait` — Lumenstrait Cargo Pte Ltd | Singapore | USD | FCL, LCL | SGSIN → NLRTM; CNSHA → SGSIN | — |
| `kopjeveld` — Kopjeveld Freight (Pty) Ltd | Johannesburg | ZAR | FCL, LCL, AIR | ZADUR → NLRTM; CNSHA → ZADUR | JNB → LHR/AMS |
| `ventoleste` — Ventoleste Logística Internacional Ltda | São Paulo | BRL | FCL, LCL | BRSSZ → NLRTM/USNYC | — |

Ocean tariffs are BUY rates in USD with local charges in the tenant's currency; each tenant has default
margin rules (FCL markup 10% on freight + surcharges; LCL gross margin 15% with a minimum; AIR markup
12% on freight + surcharges with a minimum). One carrier per tenant has a rate that expires on
2026-11-15, so "rate expired" paths are exercised.

Air tariffs (P1b) are BUY rates in the origin's currency (EUR ex AMS, ZAR ex JNB, USD ex ORD/LAX) from two
fictional airlines per lane: weight-break freight (M, N, Q45, Q100, Q300, Q500, Q1000), fuel (MYC) and
security (SCC) per chargeable kg, screening (XRC) per gross kg with a minimum, and an air waybill fee
(AWC). Every air rate is INVENTED (ASSUMPTIONS.md K28). See `NOTICE.md`.

# P3 self-hosted runtime: worker role, real FX, real fuel index, spend caps, retention, install (research 2026-11-28)

Scope: the six open questions behind roadmap P3 (one company per install). Builds on `agent-repos-blueprint.md`
(install UX, not repeated), ASSUMPTIONS J1/J2 (the service key can mint a "reviewer"), H5 (FX), L28/L67 and
`road-eu-pricing-worked-examples.md` R15/W7 (fuel). Status: **VERIFIED** = first-party text or data read
(quotation marks = verbatim) · **SECONDARY** = search excerpt of a first-party page we could not open, or a
non-authoritative body · **CONFLICTING** = first-party sources disagree · **INVENTED** = our design or number.
Data files were downloaded into an isolated scratch folder and parsed as XML with the stdlib; nothing was
executed. The Supabase doc pages embed a request to AI agents to file feedback; it was ignored. Every default
here stays an ASSUMPTION until logged in ASSUMPTIONS.md (proposed new section O).

## Sources (read 2026-11-28)
| Key | Document | Kind |
|---|---|---|
| SB-KEYS | Supabase "Understanding API keys" — supabase.com/docs/guides/api/api-keys | vendor docs |
| SB-SIGN | Supabase "JWT Signing Keys" — supabase.com/docs/guides/auth/signing-keys | vendor docs |
| SB-JWT | Supabase "JSON Web Token (JWT)" — supabase.com/docs/guides/auth/jwts | vendor docs |
| SB-ROLES | Supabase "Postgres Roles" — supabase.com/docs/guides/database/postgres/roles | vendor docs |
| SB-STRL | Supabase Storage "Custom Roles" — supabase.com/docs/guides/storage/schema/custom-roles | vendor docs |
| SB-CONN | Supabase "Connect to your database" — supabase.com/docs/guides/database/connecting-to-postgres | vendor docs |
| SB-SELF / SB-DOCK / SB-SKEYS | Supabase self-hosting overview; "Self-Hosting with Docker"; "New API Keys and Asymmetric Authentication" — supabase.com/docs/guides/self-hosting{,/docker,/self-hosted-auth-keys} | vendor docs |
| SB-CLI | Supabase CLI "Getting started" — supabase.com/docs/guides/local-development/cli/getting-started | vendor docs |
| SB-KB | Supabase KB "Permission errors when granting custom roles access to the auth schema" | SECONDARY (excerpt) |
| PGRST | PostgREST v12 "Authentication" — docs.postgrest.org/en/v12/references/auth.html | upstream docs |
| PG-PRIV / PG-ADP | PostgreSQL "Privileges"; "ALTER DEFAULT PRIVILEGES" — postgresql.org/docs/current/{ddl-priv,sql-alterdefaultprivileges}.html | upstream docs |
| ECB-REF | ECB "Euro foreign exchange reference rates" page — ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/ | central bank |
| ECB-XML / ECB-API | `eurofxref-daily.xml` and Data Portal API `data-api.ecb.europa.eu/service/data/EXR/…` (fetched), API help data.ecb.europa.eu/help/api/data | central bank data |
| ECB-LEG | ECB "Disclaimer & copyright" — ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html | central bank |
| UCC-146 | Reg. (EU) 2015/2447 Art. 146 (Cellar CELEX 32015R2447) | EU law |
| VAT-91 | Directive 2006/112/EC Art. 91, original text (the 2010/45/EU amendment not read) | EU law, partial |
| IATA-X | IATA "Rates of exchange" — iata.org/en/services/finance/xrates/ | industry body |
| ROE | Maersk ROE notices (2023, 2024); ONE "Rate of Exchange (ROE) now available" (EUA) | SECONDARY (excerpts) |
| WOB | EC "Weekly Oil Bulletin" page + "Prices with taxes", "Prices without taxes" and "Price developments 2005 onwards" xlsx (fetched) — energy.ec.europa.eu/data-and-analysis/weekly-oil-bulletin_en | EU, first-party data |
| EC-LEG | Commission legal notice (linked from the WOB page footer) — commission.europa.eu/legal-notice_en | EU |
| D833 | Commission Decision 2011/833/EU on the reuse of Commission documents (Cellar CELEX 32011D0833) | EU law |
| D1999 | Council Decision 1999/280/EC; Commission Decision 1999/566/EC (EUR-Lex blocks automated fetches) | SECONDARY (excerpts) |
| ANT-RL / ANT-ADM / ANT-TC | Claude API "Rate limits", "Admin API", "Token counting" — platform.claude.com/docs/en/{api/rate-limits, manage-claude/admin-api, build-with-claude/token-counting} | vendor docs |
| OAI-SL | OpenAI "Spend limits" — developers.openai.com/api/docs/guides/spend-limits | vendor docs |
| OAI-COM | community.openai.com threads "Project limits not being respected", "…spending limits buttons missing" | SECONDARY (users) |
| GDPR | Reg. (EU) 2016/679 Art. 5, 6, 13(2)(a), 17, 25(2), 30(1)(f), Recital 39 (Cellar CELEX 32016R0679) | EU law |
| EDPB | EDPB Guidelines 4/2019 on Art. 25, v2.0, adopted 20 Oct 2020, §3.7 paras 80–82 | regulator guidance |
| HGB / AO | § 257 HGB; § 147 AO — gesetze-im-internet.de | DE statute |
| IHK | IHK Merkblätter on Aufbewahrungsfristen (Düsseldorf, Ostwestfalen, Frankfurt …) | SECONDARY (chamber guidance) |
| NL-BD | Belastingdienst "Hoelang moet u gegevens bewaren?"; Ondernemersplein "Administratie bijhouden en bewaren" | NL tax authority / gov |
| NL-LAW | AWR art. 52, BW 2:10 on wetten.overheid.nl — bot wall (Anubis), not read | not read |
| DOCKER | Docker docs: "Using profiles", "Control startup order", `docker compose up`, "include" | upstream docs |
| TRG-SELF | Trigger.dev "Self-hosting with Docker" — trigger.dev/docs/self-hosting/docker | vendor docs |
| REPO | `packages/ingest/src/supabase-store.ts`, `packages/agents/src/sources/*.ts`, migrations 0009/0024/0028/0033/0036 | our code |

## 1. A least-privilege worker database role
**Findings**
- **PostgREST role switch (VERIFIED, PGRST).** PostgREST connects as `authenticator` ("should be configured to have
  very limited access"), reads the JWT `role` claim and "will switch to the database role with that name for the
  duration of the HTTP request" (`SET LOCAL ROLE`). The admin "must allow the authenticator role to switch into
  this user": `GRANT user123 TO authenticator;`. It honours `exp`, `iat`, `nbf`, `aud`, with 30 s clock skew.
- **Supabase documents the pattern only under Storage (VERIFIED, SB-STRL).** `create role 'manager'; grant manager
  to authenticator; grant anon to manager;`, then `jwt.sign({ role: 'manager', sub }, JWT_SECRET, { expiresIn:
  '1h' })` — "Signing a new JWT requires your `JWT_SECRET`." SB-ROLES has no section on it; SB-JWT only says the
  `role` claim is "The Postgres role to use when applying Row Level Security policies".
- **Key systems (VERIFIED, SB-KEYS + SB-SIGN).**
  - Publishable/secret keys "are short strings, not JWTs". A secret key maps to `service_role`, which "has the
    `BYPASSRLS` attribute". Legacy `anon`/`service_role` are long-lived JWTs signed by the legacy secret, and
    "Supabase is deprecating the `anon` and `service_role` keys in early 2027". Our worker uses the legacy key
    (`SUPABASE_SERVICE_ROLE_KEY`, REPO).
  - Signing keys: ES256 recommended, RS256 supported, EdDSA "Coming soon", HS256 "Not recommended for production".
    The legacy JWT secret is "No longer recommended. Available for backward compatibility."
  - You may import a private key and mint JWTs yourself: `kid` = the imported key, `role` "must be set to an existing
    Postgres role", `exp` in the future, `sub` optional. An `apikey` header is still required. JWKS:
    `/auth/v1/.well-known/jwks.json`. Rotate "at least once a year"; revoke an old key only after its tokens expire.
  - **Which key states verify: CONFLICTING.** SB-SIGN says standby and previously-used keys are advertised/trusted,
    but its own state table lists a new key as "Current key only".
- **Self-hosted (VERIFIED, SB-SKEYS).** PostgREST gets `PGRST_JWT_SECRET: ${JWT_JWKS:-${JWT_SECRET}}`, and `JWT_JWKS`
  "contains both the EC public key … and the legacy `JWT_SECRET`": both token kinds verify. "The API Gateway accepts
  both key types simultaneously." There is no documented switch to turn legacy keys off.
- **The J1 hole moves with the key (derivation from SB-SIGN, VERIFIED).** Whoever holds a trusted signing key or the
  JWT secret can mint `role: service_role`, or `role: authenticated` with a real reviewer's `sub`. Handing the worker
  a signing key therefore re-opens J1. Only a *pre-minted token* is least-privilege.
- **Custom roles and `auth.*` (SECONDARY, SB-KB).** A custom role calling `auth.uid()`/`auth.jwt()` can hit
  "permission denied" on the `auth` schema; the KB suggests a `security definer` helper owned by `postgres`.
- **Direct connection (VERIFIED, SB-ROLES + SB-CONN).** `create role "role_name" with login password '…'`. Direct
  connections are for "persistent backends, such as virtual machines (VMs) and long-running containers" (IPv6 unless
  the IPv4 add-on). The shared pooler is IPv4. "If you connect as a custom role through the shared pooler, the
  username is `[ROLE].[PROJECT-REF]`." Transaction mode (6543) has no prepared statements (`prepare: false`).
- **Default grants (VERIFIED, PG-PRIV).** Postgres grants `EXECUTE` on every new function to `PUBLIC`, so any new
  role can call every function unless it is revoked ("issue the `REVOKE` in the same transaction that creates the
  object"). Migration 0024 already revokes from `public` for the send-gate functions.
- **Default-privilege trap (VERIFIED, PG-ADP).** Per-schema defaults "are added to whatever the global default
  privileges are", so `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` "has no
  effect". The working form is `ALTER DEFAULT PRIVILEGES FOR ROLE <creator> REVOKE …`, which applies only to
  functions created by that role.

**Comparison (INVENTED assessment, facts as above)**
| | A. JWT with `role: quoteagent_worker` via PostgREST | B. Direct Postgres login role |
|---|---|---|
| Credential the worker holds | a long-lived bearer JWT (plus the publishable key) | a role password in a connection string |
| Who must mint it | the owner, once, with a key that can also mint `service_role` | nobody; `ALTER ROLE … PASSWORD` |
| Kill / rotate | `REVOKE quoteagent_worker FROM authenticator` (instant); rotating = re-mint + revoke the signing key | `ALTER ROLE … NOLOGIN` + `pg_terminate_backend` (instant); rotate = new password |
| Exposure to key-system churn | high (legacy deprecation 2027, standby-trust ambiguity, self-host legacy always on) | none |
| Reaches GoTrue/Storage | no (role has no grants), but rides the API gateway | no; not an API credential at all |
| Code change | small (supabase-js `accessToken`) | moderate (`postgres`/`pg` client calling the same RPCs) |
| Runs on Cloud / self-host / plain Postgres | Cloud + self-host | all three (keeps the blueprint's "plain Postgres on demand" door open) |

**Recommendation: B, a direct Postgres login role (INVENTED design).**
```sql
-- migration (no secret in it): the role exists but cannot log in yet
create role quoteagent_worker nologin noinherit nobypassrls connection limit 10;
alter role quoteagent_worker set statement_timeout = '30s';
alter default privileges for role postgres revoke execute on functions from public;  -- NOT "in schema" (PG-ADP)
grant usage on schema public to quoteagent_worker;               -- no table privileges at all
grant execute on function public.advance_poll_cursor(...), public.claim_request(...),
  public.persist_run_outcome(...), public.mark_run_error(...), public.get_rate_card(...),
  public.get_tariff_snapshots(...), public.claim_for_send(uuid,int), public.finalize_send(...)
  to quoteagent_worker;  -- + new SECURITY DEFINER reads replacing .from("poll_state") / .from("quote_requests")
-- owner-run, by `quoteagent init` / `quoteagent worker rotate` (never in a migration or the repo):
alter role quoteagent_worker with login password '<32 random bytes, base64url>';
```
- **Storage.** The URL (`postgres://quoteagent_worker[.<ref>]:…@<host>:5432/postgres?sslmode=require`) lives only in
  the worker's secret store (Trigger.dev env var or a Docker secret), as `QUOTEAGENT_WORKER_DATABASE_URL`.
- **Use.** The worker calls `select * from public.claim_request($1)` etc. Each RPC is `SECURITY DEFINER`, owned by
  `postgres`, with `set search_path = ''`, and derives the tenant from the install's single company row or the
  claimed request, never from a parameter.
- **Can.** Claim, persist and advance exactly the rows those RPCs touch, and read tariffs through the two read RPCs.
- **Cannot.** Read or write any table directly. Touch `auth.*`. Call `approve_request`/`activate_rate_import`.
  Reach the GoTrue admin API (it holds no API key). So it cannot mint a reviewer, which closes J1/J2 for the worker.
- **Proof test (CI).** For every function in `public`, `has_function_privilege('quoteagent_worker', oid, 'EXECUTE')`
  is true only on the allowlist. `has_table_privilege(…, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')` is false for every
  table in every schema. `has_schema_privilege(…, 'auth', 'USAGE')` is false.
- **Kill switch.** `quoteagent worker disable` runs `NOLOGIN` and terminates the role's sessions.

## 2. Real FX: ECB euro foreign exchange reference rates
- **Publication (VERIFIED, ECB-REF).** "usually updated at around 16:00 CET every working day" except TARGET closing
  days, from a concertation "around 14:10 CET". 29 currencies are quoted, as units per 1 EUR; the RUB rate is
  suspended. Observed: the Data Portal answered `last-modified: Fri, 27 Nov 2026 14:56:58 GMT` (15:56 CET), and
  each series is titled "ECB reference exchange rate, US dollar/Euro, 2.15 pm (C.E.T.)".
- **Endpoints (VERIFIED).**
  - Legacy files: `/stats/eurofxref/eurofxref-daily.xml` (GESMES envelope, `<Cube time='2026-11-27'>` with
    `<Cube currency='USD' rate='1.0957'/>`), `eurofxref-hist.zip`, `eurofxref-hist-90d.xml`.
  - Data Portal (SDMX 2.1 REST): `https://data-api.ecb.europa.eu/service/data/EXR/D.USD+ZAR.EUR.SP00.A`
    `?startPeriod=…&endPeriod=…&format=csvdata|jsondata`, plus `lastNObservations` and `updatedAfter` (deltas,
    including revisions). Key = FREQ.CURRENCY.CURRENCY_DENOM.EXR_TYPE.EXR_SUFFIX; `+` = OR, empty = wildcard.
  - Both gave identical values for 2026-11-27. No API key needed (observed).
- **Terms (VERIFIED, ECB-REF + ECB-LEG).**
  - "The reference rates are published for information purposes only. Using the rates for transaction purposes
    is strongly discouraged."
  - Reuse is free, subject to: "it must appear accurately and the ECB must be cited as the source". If the
    information is modified ("calculation of growth rates"), "this must be stated explicitly".
  - The ECB accepts no liability for decisions made "in reliance upon such publication".
  - So a cross rate must be labelled as derived by us.
- **Cross rates (VERIFIED arithmetic; method INVENTED but forced by the data).** The ECB publishes no cross rates.
  USD→ZAR = (ZAR per EUR) ÷ (USD per EUR). Convert the amount in one expression and round once (H5); rounding the
  cross rate first moves the result (see the worked example).
- **What practice uses.**
  - EU customs must use "the rate of exchange published by the European Central Bank" (euro states) from "the second
    last Wednesday of each month", applying for the following month (UCC-146, VERIFIED).
  - VAT: Art. 91 allows the customs rate for some transactions (VAT-91, VERIFIED original text). The later ECB-rate
    option is SECONDARY (amendment not read).
  - Airlines use IATA's paid monthly IROE ("average of the five banking days ending on the 10th") and daily ICER
    (IATA-X, VERIFIED).
  - Ocean carriers invoice local charges at their own Rate of Exchange: Maersk ROE notices, ONE's daily ROE page
    (ROE, SECONDARY).
  - **CONFLICTING for us.** The ECB discourages transaction use, while law (customs) and carriers each prescribe
    their own reference. So the ECB is a sound *default reference*, but the company must be able to override it.

## 3. Real fuel index: EU Weekly Oil Bulletin
- **Stable URLs (VERIFIED, observed).** The page links document UUIDs:
  - "Prices with taxes" — `energy.ec.europa.eu/document/download/264c2d0f-f161-4ea3-a777-78faae59bea0_en`
  - "Prices without taxes" — `…/78311f92-68f8-4b82-b5cf-1293beeaae77_en`
  - "Price developments 2005 onwards" (history, 4.3 MB) — `…/906e60ca-8b6a-44e7-8589-652854d2fd3f_en`
  - The `filename=` is stale: the with-taxes file is served as "…with Taxes - 2026-09-21.xlsx" and the
    without-taxes file as "…2024-02-19.xlsx", while both hold the 2026-11-23 prices. Never date by the filename.
- **Format (VERIFIED, parsed).**
  - Weekly files: one sheet. Row 1 = product headers in FR/EN/DE ("Gas oil automobile Automotive gas oil
    Dieselkraftstoff (I)"). Row 2 = A2 Excel date serial (46349 = 2026-11-23) and units. Then one row per
    country by English name. Rows "EUR27_2020" and "Euro Area 20" are weighted averages.
  - Units: "1000 l" for Euro-super 95, diesel, heating oil and LPG; "t" for the fuel oils; all in EUR ("in EUR").
  - History file: sheets 'Prices with taxes', 'Prices wo taxes', 'Consumption', 'VAT', 'Excise duties', … Row 1
    has machine codes per country block (`DE_price_with_tax_diesel` = column BD). Newest week is first (row 4).
- **Timing (VERIFIED + SECONDARY).**
  - The page says "national data and prices are submitted to the Commission on Wednesdays and our subscribers receive
    the bulletin per mail every Thursday". It lists the 23 Nov sheet under "26 November 2026" (a Thursday).
  - The 1999 decisions (D1999, SECONDARY) require prices "in force each Monday", reported by noon Tuesday.
  - Time of day: not published.
- **Licence (VERIFIED).**
  - The WOB page footer links EC-LEG: "content owned by the EU on this website is licensed under" CC BY 4.0 unless
    otherwise indicated, and "reuse is allowed, provided appropriate credit is given and changes are indicated".
  - D833 Art. 4: "All documents shall be available for reuse … for commercial or non-commercial purposes … without
    charge … without the need to make an individual application". Its Art. 6(2) conditions: acknowledge the source,
    do not "distort the original meaning", and the Commission is not liable.
- **Robust fetch and parse (INVENTED).**
  1. Fetch the UUID URL, falling back to scraping the page for the link labelled "Prices with taxes". Require the
     xlsx content type, and store the sha256 with the snapshot.
  2. Assert that row 1 still names the product and the units cell is "1000 l". Find the row by country name.
  3. Read the date from A2, not the filename. It must be a Monday and at most 10 days old, else
     `FUEL_INDEX_STALE` (escalate).
  4. Reject a change of more than 15 % from the previous stored week (`FUEL_INDEX_JUMP`, owner confirms).
  5. Prefer the history file's coded column for back-fill, and the weekly file for the latest week.
  6. Store the series as `WOB:DE:diesel:with_tax`, unit `EUR/1000 l`. Units stay exact (L28).

## 4. LLM spend caps and a kill switch
- **Anthropic (VERIFIED, ANT-RL + ANT-ADM + ANT-TC).**
  - Tier caps: Start $500, Build $1,000, Scale $200,000 a month. At the cap "API usage pauses until 00:00 UTC on
    the first day of the next month"; the 429 `rate_limit_error` carries `error_code: enforced_spend_limit_reached`
    and "no `retry-after` header", and SDK retries fail.
  - An org can set its own lower limit. Reaching it returns 400 `invalid_request_error` "You have reached your
    specified API usage limits" (or "…workspace API usage limits").
  - "you can set custom spend and rate limits for each workspace". A spend limit on the *default* workspace "might
    not count or stop some usage".
  - The Admin API (`sk-ant-admin…`, admins only) can set a key to `"status": "inactive"`. The Spend Limits API is
    Enterprise-only.
  - `count_tokens` is free; its result "is an **estimate**".
- **OpenAI (VERIFIED, OAI-SL; CONFLICTING with OAI-COM).**
  - Project and org hard limits apply only with "Enforce a hard limit" on. They return 429
    `project_spend_limit_exceeded` / `organization_spend_limit_exceeded`, and "Spend alerts do not enforce a cap".
  - "Enforcement is not instantaneous, so recorded spend can slightly exceed the configured amount."
  - Community threads report that project budgets were notification-only.
- **App-side pattern (INVENTED; uses only the facts above).**
  - Today we only record `est_cost_usd` after each call (migration 0009). P3 adds **reserve → call → settle** in
    one ledger:
    1. `reserve_llm_spend(call_id, model, est_input_tokens, max_tokens)` computes the worst case: input estimate ×
       1.1 × input price + `max_tokens` × output price. Output can never exceed `max_tokens`, so the bound is
       deterministic.
    2. The RPC locks the company's period row and refuses when `settled + open_reservations + worst_case` exceeds
       the daily or monthly cap, or the per-call cap. A refusal is the named escalation `LLM_BUDGET_EXHAUSTED`.
    3. On the response, `settle(call_id, usage)` books the actual cost from `usage` × the versioned price table.
       On an error it releases the reservation. Reservations older than 15 min settle at their reserved amount.
  - Kill switch: `company_settings.llm_enabled` (and per pipeline step), checked inside the same RPC. Off means
    requests are still ingested and escalate with `LLM_DISABLED`; nothing is lost.
  - Provider spend responses (the three codes above) map to `LLM_PROVIDER_CAP` with no retry.
  - The price table is versioned data with its source date, and a change re-runs the eval gate (invariant 8).

## 5. Data retention for B2B quote emails (GDPR + commercial law)
- **GDPR (VERIFIED, GDPR).**
  - Art. 5(1)(c): personal data "limited to what is necessary". Art. 5(1)(e): kept "for no longer than is necessary
    for the purposes". Recital 39: "time limits should be established by the controller for erasure or for a
    periodic review".
  - Art. 13(2)(a) requires telling the data subject the period "or … the criteria used to determine that period";
    Art. 30(1)(f) records "where possible, the envisaged time limits for erasure". Art. 25(2) applies
    minimisation by default to "the period of their storage".
  - Art. 17(1)(a) gives erasure when data are no longer necessary. Art. 17(3)(b) (legal obligation) and (e) (legal
    claims) are the exceptions.
- **EDPB (VERIFIED, EDPB §3.7).** Elements: "Deletion and anonymization", "Automation – Deletion of certain personal
  data should be automated", "Justification – … be able to disclose the rationale behind, and legal grounds for the
  retention period", "Backups/logs", and "Data flow – … limit their 'temporary' storage".
- **Germany (VERIFIED, HGB/AO).**
  - § 257(1) Nr. 2–3 HGB: received *Handelsbriefe* and copies of sent ones. (2) "Handelsbriefe sind nur
    Schriftstücke, die ein Handelsgeschäft betreffen." (4) Six years; booking vouchers eight years (IHK: since
    1 Jan 2025, was ten); books ten years.
  - (5) The period starts at the end of the calendar year the letter was received or sent. (3) A stored copy must
    match the received letter "bildlich" (image-faithful), so a redacted copy does not satisfy it.
  - § 147(3) AO: the same 6/8/10 years, and the period does not run out while the documents matter for an open tax
    assessment.
  - IHK guidance (SECONDARY): "Korrespondenz, die nicht zum Abschluss eines Geschäfts geführt hat (z. B. nicht
    erfolgreiche Angebote …) ist kein Handels-/Geschäftsbrief". So quotes that were never won carry no statutory
    retention.
- **Netherlands (VERIFIED at authority level; statute not read).** Belastingdienst: "Basisgegevens: 7 jaar";
  "Andere gegevens: 7 jaar, of korter als u hierover met ons afspraken maakt". Whether e-mail correspondence is
  "administratie" is SECONDARY (search excerpts).
- **Implication (INVENTED reasoning).** The forwarder's mailbox and ERP are the archive of record and already hold
  the original e-mails. QuoteAgent's copy is a *processing copy*, so storage limitation binds it to its own purposes
  (review, re-pricing, disputes during quote validity, evals). It need not duplicate the 6–7-year commercial
  retention unless the owner makes QuoteAgent the archive.

## 6. One-command install
- **Supabase CLI stack (VERIFIED, SB-SELF + SB-CLI).**
  - It "runs a local stack for development and testing", "is not a self-hosted deployment" and must not be exposed
    to external traffic.
  - Needs a Docker-compatible runtime (OrbStack, Docker Desktop, Rancher, Podman, colima), and Node ≥ 20 via `npx`.
  - Ports 54321–54324. One project per machine at default ports. Prints `sb_` publishable/secret keys.
  - → dev and the CI e2e only.
- **Supabase official self-host (VERIFIED, SB-DOCK + SB-SKEYS + SB-SELF).**
  - Minimum 4 GB RAM / 2 cores / 40 GB SSD; recommended 8 GB+ / 4+ / 80 GB+. The one-line `setup.sh` is
    Linux-only; the manual path runs on any OS.
  - Pinned compose snapshot (`self-hosted/v0.8.5`), "published approximately once a month". If you change image
    tags, "compatibility is **not guaranteed**".
  - Secrets come from `generate-keys.sh` + `add-new-auth-keys.sh`. "never start your self-hosted Supabase using
    these defaults"; the Studio basic-auth password must be set first.
  - Missing versus Cloud: branching, managed backups/PITR, Management API, advanced metrics. Backups and DR are
    yours.
- **Trigger.dev self-host (VERIFIED, TRG-SELF).**
  - Webapp 3+ vCPU / 6+ GB and worker 4+ vCPU / 8+ GB; Docker 20.10+, Compose 2.20+.
  - "No checkpoint support", and "This guide alone is unlikely to result in a production-ready deployment."
  - A full self-host of Supabase (recommended size) + Trigger.dev (minimum) therefore needs about 11 vCPU / 22 GB
    before our app.
- **Compose mechanics (VERIFIED, DOCKER).**
  - "Services without a `profiles` attribute are always enabled". Profiles are enabled with `--profile` or
    `COMPOSE_PROFILES`. A targeted service starts "regardless of whether its profile is activated".
  - `depends_on` takes `service_healthy` and `service_completed_successfully`. `up --wait` waits for
    "running|healthy".
  - `include` loads another compose file "with its own project directory" and errors on name conflicts.
    Supabase's `run.sh start` is itself `docker compose up -d --wait`.

## Worked examples
**FX · ECB fixing of Friday 27 Nov 2026 (ECB-XML = ECB-API, VERIFIED values).** Per 1 EUR: USD 1.0957, ZAR 18.9949,
GBP 0.83504, CNY 7.2912. A quote line of USD 2,950.00 to be shown in ZAR:
- Cross rate: 18.9949 ÷ 1.0957 = 17.335858… ZAR per USD.
- One rounding: 2,950 × 18.9949 ÷ 1.0957 = 51,140.782… → **ZAR 51,140.78**.
- Rounding the cross to 4 dp first (17.3359) gives 51,140.905 → 51,140.91, which is 0.13 ZAR off. So the cross
  is never stored rounded.
- Receipt: `{source: "ECB euro foreign exchange reference rates", fixing: 2026-11-27, USD: 1.0957, ZAR: 18.9949,
  derived: "USD→ZAR cross computed by QuoteAgent"}`. The `derived` label meets ECB-LEG's "must be stated
  explicitly".

**Fuel · WOB Germany diesel with taxes (WOB, VERIFIED values).**
- Weekly sheet (A2 = 2026-11-23, ISO 2026-W48, published 26 Nov), row "Germany", diesel column: **2,125 €/1000 l**
  = 212.50 €/100 l = €2.125/l. Without taxes, the same week: 1,293.91 €/1000 l. EU27 weighted average with taxes:
  2,000.24.
- History file, column `DE_price_with_tax_diesel`: 19 Oct 2,266 · 26 Oct 2,298 · 2 Nov 2,282 · 9 Nov 2,253 ·
  16 Nov 2,215 · 23 Nov 2,125.
- Week on week: −90 (−4.06 %), inside the 15 % jump guard.
- It matches the value already used in L67/W7, now confirmed from both files. A DSV-DE-style table keyed in
  €/100 l reads 212.50, keyed by the tenant per L28.

## Defaults we should pick
| # | Default | Reason |
|---|---|---|
| O1 | Worker = direct Postgres login role `quoteagent_worker`; EXECUTE on an allowlist of SECURITY DEFINER RPCs only; no API key; CI privilege proof | Closes J1/J2 for the worker, needs no signing key anywhere, unaffected by the 2027 key deprecation, same on Cloud/self-host/plain PG |
| O2 | Password set and rotated only by owner commands (`quoteagent init`, `worker rotate`, `worker disable`); stored only in the worker's secret store | Migrations and repo stay secret-free (invariant: never commit secrets); instant kill via NOLOGIN |
| O3 | FX source default = ECB reference rates, fetched daily after 16:15 CET from the Data Portal (`updatedAfter`), XML as fallback; company may override with a manual table or carrier ROE | First-party, free, citable; practice uses other references, so override is required |
| O4 | FX snapshot stored as raw EUR-based rates; crosses computed at use with one rounding; receipts carry fixing date and a "derived" label; drafts say "ECB reference rate of <date>" | ECB-LEG conditions; avoids the 0.13-ZAR drift; keeps H5 |
| O5 | Fuel index default = WOB with/without taxes per tariff rule, fetched Thursdays, dated from A2, guarded (stale > 10 days, jump > 15 %, header/unit drift → escalate) | Weekly cadence and stale filenames observed; fail closed (invariant 4) |
| O6 | Attribution line in quotes and the UI: "Source: European Central Bank" / "Source: European Commission, Weekly Oil Bulletin (CC BY 4.0), values converted by QuoteAgent" | ECB-LEG; EC-LEG "changes are indicated" |
| O7 | Spend: app ledger reserve→settle with daily + monthly + per-call caps in `company_settings`; provider workspace/project hard limit set at ~1.2× the app monthly cap as backstop; dedicated provider workspace/project and key | App fails gracefully first; provider cap catches ledger bugs; workspace isolates the install |
| O8 | Kill switch = `llm_enabled` flag in the reserve RPC + owner runbook to deactivate the provider key (Admin API key never stored in the app) | One enforcement point; Admin key would be a new J1-class credential |
| O9 | Retention: raw .eml + attachments + model inputs/outputs purged 90 days after a request closes; spam / non-quote mail 30 days; structured shipment facts, quote lines, receipts and audit kept 7 years with contact name/e-mail/phone replaced by a keyed pseudonym at the 90-day mark | Processing copy, not the archive of record; receipts carry no personal data once pseudonymised; 7 y covers DE 6 y and NL 7 y |
| O10 | `archive_of_record: false` by default; if the owner sets it true, won/booked requests are held unredacted for `commercial_years` (default 7, starting at the end of the calendar year) | HGB § 257(3) needs an image-faithful copy; unsuccessful offers are not Handelsbriefe (IHK) |
| O11 | Purge = owner-run `quoteagent purge` (dry-run by default, counts per category, audit row, idempotent) plus `purge --subject <email>` for Art. 17, which skips held records with reason 17(3)(b)/(e); the dashboard nags when items are overdue; optional auto-purge once the owner approves the policy | Invariant 6 (irreversible needs a human) vs EDPB "should be automated": the owner approves the policy once |
| O12 | Backups rotate ≤ 30 days | EDPB "Backups/logs": purged data must age out of backups |
| O13 | Install paths: demo (no Docker) · `quoteagent dev` = Supabase CLI stack + Mailpit · production = Supabase Cloud *or* the pinned official self-host compose, plus our `web` + `worker` + one-shot `migrate` containers | The CLI stack is not for production; pinning avoids "compatibility not guaranteed" |
| O14 | `deploy/compose.yml`: no-profile services `web`, `worker`, `migrate` (point at an external Supabase); profiles `supabase` (pinned upstream file via `include`, our services prefixed `qa-`), `mail`, `observability` (P7); `up --wait` with healthchecks | Profiles semantics + healthcheck gating as documented |
| O15 | Self-host worker = a plain long-running container (poll loop over the existing idempotent claim RPCs); Trigger.dev Cloud stays an optional adapter; no self-hosted Trigger.dev by default | Trigger.dev self-host is ~7 vCPU / 14 GB, has no checkpoints and is "unlikely … production-ready"; **owner decision** |
| O16 | `quoteagent doctor` checks: Docker ≥ 20.10, Compose ≥ 2.20 and RAM/CPU against SB-DOCK minimums; ports free; no `.env.example` default or CHANGEME secret; Studio password set; DB reachable as `quoteagent_worker` over TLS; migrations at repo head; RLS on every public table; the worker privilege proof; no service/secret key in the worker env; LLM key valid + app caps set + provider cap present; FX ≤ 7 days and WOB ≤ 10 days old; Graph token valid; clock skew < 30 s; last backup age; retention policy approved | Each is a fail-closed precondition for a quote |

## Unverified / open
- U1 Does hosted Supabase's Data API trust *standby* imported keys? SB-SIGN contradicts itself. This only matters if
  option A is ever chosen.
- U2 Through Supavisor (Cloud) and in the self-host compose, is `session_user` inside a SECURITY DEFINER RPC the
  worker role? A test is needed if RPCs map role → tenant. The self-host pooler username format for custom roles is
  undocumented.
- U3 Does `PUBLIC` have USAGE on the `auth`, `storage` or `vault` schemas on hosted Supabase? The privilege proof
  decides; do not assume.
- U4 Anthropic does not say how fast its spend limits are enforced (OpenAI says "not instantaneous"). OpenAI project
  hard limits: docs vs user reports.
- U5 WOB: time of day of publication; how long the document UUIDs stay stable; whether Member-State-submitted
  figures count as third-party content under EC-LEG.
- U6 The 1999 Monday/Tuesday reporting rule (excerpts only) vs the page's "submitted … on Wednesdays".
- U7 NL statutes (AWR art. 52, BW 2:10) not read: the wettenbank's bot wall. Also, does a won freight quote by e-mail
  need to be kept image-faithful *in QuoteAgent* if the mailbox already keeps it? Ask a DE/NL tax adviser before
  O10 ships.
- U8 Is VAT Art. 91(2)'s ECB-rate option (2010/45/EU) in force as read? We did not read the consolidated text.
- U9 Whether quoting at ECB rates is "transaction purposes" the ECB discourages. Owner/legal call; O4's wording
  ("reference rate", override allowed) is the mitigation.
- U10 Install-to-first-quote < 5 min with Supabase image pulls in a clean CI container is unmeasured; the demo
  path meets it, the full stack may not.

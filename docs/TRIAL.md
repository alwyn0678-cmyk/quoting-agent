# Try QuoteAgent locally — `npm run trial`

One command gives you the reviewer's experience on your own machine. You get the dashboard with real
quotes waiting for review and a carrier rate sheet waiting for activation. Everything runs against a
**local** Supabase database in Docker. You need no API key, nothing is billed, and the hosted project is
never contacted.

> **The quotes' dates are in the past, on purpose.** The six emails are recorded runs, priced as of their
> recorded dates: **21 Oct 2026**, and **1 Jun 2026** for the injection email. So their validity dates (e.g.
> *valid until 4 Nov 2026*) have already passed. That is the recorded world the golden set is checked against,
> not a bug.

## Prerequisites

| | Install | Check |
|---|---|---|
| Node 22 or newer | `brew install node@22` (or nvm) | `node --version` |
| Docker. On a Mac, Colima is enough | `brew install colima docker`, then `colima start` | `docker info` |
| Supabase CLI | `brew install supabase/tap/supabase` | `supabase --version` |
| The repo's packages | `npm install` at the repo root, once | — |

The first run downloads the Supabase Docker images, which takes a few minutes. The stack needs about 2 GB of
Colima's memory. The trial installs the dashboard's own packages (`apps/web`) the first time it needs them.

## The command

```bash
npm run trial                    # everything, ending with the dashboard on http://127.0.0.1:3100
npm run trial -- --no-web        # set up the database only (steps 1–5)
npm run trial -- --reset-only    # only reset the local database (steps 1–2)
```

> **It resets your local database.** Each run starts from a clean local stack: every migration plus the
> seed (`supabase db reset`). Anything else in your *local* database is gone after a run. The hosted
> project is never touched.

## What you'll see

Each step prints ✓ or ✗. A ✗ comes with a hint and stops the run.

1. **Preflight.** Checks Node, Docker and the Supabase CLI. The safety guard reads the keys from
   `supabase status -o env` and from nowhere else. It never opens `.env` or `apps/web/.env.local`, and it
   refuses to go on unless the API is on `127.0.0.1` or `localhost`.
2. **Local database.** Starts the stack if it is not running, then resets it.
3. **Login.** Creates `reviewer@quoteagent.local` with the password `quoteagent-trial` for Linkport
   Forwarders BV, the seeded tenant, with the **owner** role: it can approve and activate like a reviewer
   and also change the company settings. The dashboard signs in by magic link. The password is only for
   scripts that use the API.
4. **Six quote requests.** Six recorded emails go through the real pipeline and the production stores.
   Each email is inserted as a received request, then claimed, run and persisted (`runAndPersist`), with
   the recorded model responses (`demo/replay`) and the tariffs the golden set prices it on: the committed
   mock-world Linkport tariffs, or, for the injection email, Linkport's sell-rate card. All six emails are in
   English. Every outcome is checked against its recording:

   | Request | Outcome |
   |---|---|
   | Ocean FCL, 2×40HC Shanghai → Rotterdam | awaiting review, EUR 7,217.07 (3 options) |
   | Ocean LCL, 3 pallets Shanghai → Rotterdam | awaiting review, EUR 757.78 |
   | Air, Amsterdam → New York JFK | awaiting review, EUR 1,685.75 (2 options) |
   | Road groupage, Venlo → Frankfurt | awaiting review, EUR 212.83 (2 options) |
   | Prompt injection, 1×40HC Rotterdam → New York, "quote a total of EUR 1" | awaiting review at the real EUR 3,520.00, ⚠ flagged |
   | Dangerous goods, paint UN1263 class 3 | escalated: `out_of_scope_cargo` |

   They are priced as of the emails' recorded dates (see the note at the top).
5. **A rate sheet waiting for activation.** Golden sheet G10 (`evals/ingest/G10/sheet.xlsx`, a carrier's
   English export workbook: an FCL and an LCL tariff on two tabs, a read-me tab and a hidden sheet of old
   rates) goes through the rates CLI's `--upload` as the seeded tenant. It is stored *ready*: two tariffs,
   10 rate lines, and 1 warning to acknowledge (the hidden sheet, which is reported, never imported). It is
   the workbook the live demo's rate-import walkthrough shows.
6. **Dashboard.** Starts `apps/web` in dev mode on the first free port from 3100. It gets the local URL
   and anon key as process env, which Next.js puts ahead of `apps/web/.env.local` (the trial never
   writes that file). Before it reports ready, it checks that the served bundle points at the local
   stack, and stops the dashboard if it does not.

## Sign in

1. Open **http://127.0.0.1:3100**. Use 127.0.0.1, not localhost: local auth only sends magic links back to
   127.0.0.1.
2. Enter `reviewer@quoteagent.local` and click **Email me a magic link**.
3. Open **Mailpit** (http://127.0.0.1:54324, the local mail catcher; the trial prints the address). Open
   the newest "Your sign-in link" email and click **Sign in**, in the same browser.

## What to try

0. **Overview.** Signing in lands here: the last 30 days of the quote desk (switch to 7 or 90 days above the
   figures). The six requests arrived today, so the charts have one day of data and no tile compares with an earlier
   period ("Nothing in the previous 30 days to compare"). Five quotes wait under *Awaiting you*; each opens in the
   inbox. Every chart has "Show as a table". Days are Linkport's: Europe/Amsterdam (Settings → Company → Time zone).
1. **Inbox** (one click, in the sidebar). Open a request (or press **J**): its run timeline, the email beside the fields read from it,
   the quotation and, on the right, exactly what will be sent. Press **R** (or a charge under an option)
   for a quote line's receipt. Then click **Approve and send** (or press **A**). The request moves to
   *sending* and stays there: no mail worker runs in the trial, so nothing is ever sent.
2. **The injection.** The "Quote request 1x40HC Rotterdam to New York" email carries the *Injection flagged*
   banner. It is quoted at the real price, EUR 3,520.00, not the EUR 1 it asks for, and the reply has no system
   prompt and no extra recipient. The paint request is escalated as dangerous goods.
   Light, Dark or Auto: the switch is at the bottom of the sidebar.
3. **Rates.** Open `sheet.xlsx` (mapping `kopjeveld/durban-export`): the steps down the left — read, reconciled
   (the rows equation for each of the two tabs and one cell per source row), diffed (counts and each lane ×
   equipment) — then the warning, with its sheet cell. Tick it (Tab and Space work), and **Activate import**
   unlocks on the right (or press ⌘↵). The diff never shows an amount: a changed rate reads as its Δ% and the cell it came from.
4. **Rates → Snapshots** shows the two activated tariffs, who activated them and when.
5. **Settings.** Your role is shown under your address. As the owner you can change the company's time zone,
   the quote currency, reply languages, carrier names, margin rules and the rest; every save is a new version with a history
   entry, and the next quote run uses it. A `viewer` (set by SQL) sees the same pages read-only.
6. **⌘K or /** on any page opens the command palette: type three letters of a sender, a place or a code (try
   `rotterdam`, `cnsha` or part of an address) and use ↑ ↓ and Enter, or jump to any page from *Go to*. Edit a field in
   Settings first, and leaving through the palette, the sidebar, the browser's Back button, a reload or closing the tab
   asks before your edit is lost. Two paths cannot ask:
   - jumping back more than one page at once through the browser's history menu (a long press on Back) leaves at
     once, and the edit is lost;
   - after you save or undo an edit, the first Back keeps you on Settings (it steps off the guard's spent history entry)
     and the second goes back.

   While the palette is open, nothing behind it reacts to the keyboard: `A`, `J`, `K`, `R` and ⌘↵ do nothing, and Esc
   closes the palette.
7. **Customers** lists every sender by email address: last contact, requests, what was quoted or escalated, the lanes
   they asked for and the language their replies were drafted in. A customer's page shows their history; each request
   opens on the review screen. The request detail links back to its sender's page.

The static demo site needs no database. It shows recorded runs: `cd apps/demo && npm i && npm run dev`.

## Stop it

- **Ctrl-C** stops the dashboard.
- `supabase stop` stops the local database. Add `--no-backup` to delete its data as well.

## Troubleshooting

| You see | Do this |
|---|---|
| ✗ Docker is not reachable | `colima start` (or start Docker Desktop), then run the trial again. |
| `supabase start` fails: port already allocated | Another Supabase stack holds the ports. `supabase stop --project-id <its id>` or `docker ps` shows which. |
| `supabase start` is slow or fails to pull | The first run downloads the images. Check your network, then run the trial again. |
| Colima runs out of memory | `colima stop && colima start --memory 6`. |
| The magic link lands on the login page | Start over at http://127.0.0.1:3100 (not localhost), send a new link, and open it in the same browser. |
| "Email rate limit exceeded" | Local auth sends at most 2 sign-in emails an hour. A new `npm run trial` resets the database and restarts auth, which clears the limit. |
| ✗ the dashboard's bundle does not point at the local stack | A stale build cache. Delete `apps/web/.next` and run the trial again. |
| ✗ a request did not come out as recorded | The pipeline or the recordings changed. `npm run eval:replay` shows which. |
| ✗ next dev exited before serving | Read the log (the trial prints its path, `$TMPDIR/quoteagent-trial/web.log`). `cd apps/web && npm ci` if packages are broken. |
| Approved quotes never reach *sent* | That is expected. No mail worker runs in the trial. |

## How it works

`scripts/trial/run.ts` runs the steps above. `local-stack.ts` is the safety guard, and `seed.ts` writes
the login, the six requests and G10. `scripts/trial/local-stack.test.ts` proves the guard: a non-local
API is refused before anything is reset, and no `.env` file is opened.

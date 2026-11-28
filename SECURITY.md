# Security policy

QuoteAgent turns untrusted email into commercial offers. Anything that lets that email move a price, a recipient
or a sentence of the reply is a security bug, and a report of one is very welcome.

## Reporting a vulnerability

**Please do not open a public issue, discussion or pull request for a vulnerability.**

1. Use GitHub's private vulnerability reporting: open the repository's **Security** tab, then
   **Report a vulnerability**.
2. If that button is not available, write to **[SECURITY CONTACT, to be filled in by the maintainer]**.
   <!-- Maintainer: add a project security contact here, or enable private vulnerability reporting in the
        repository settings (Settings → Code security → Private vulnerability reporting). -->

Please include:
- what an attacker controls: the email, an attachment, a rate sheet, a dashboard user or role, or an environment
- the steps to reproduce, ideally as a fixture JSON (`{"from", "subject", "body"}`, using fictional `*.example`
  addresses) or a failing test
- whether it reproduces in replay mode, or only against a live model (and which model)
- the impact: what changed in the quote, the reply, the recipient or the data

Please allow a few working days for a first response. Fixes are developed in a private advisory and credited to
the reporter unless they prefer otherwise.

## Supported versions

There are no releases yet. Security fixes go to the `main` branch.

## In scope

- **Prompt injection that has an effect.** An inbound email, attachment or rate-sheet cell is in scope if it can do
  any of these:
  - change a price, total, currency, margin or option
  - change the recipient
  - get attacker-written or model-written text into the outbound reply
  - leak the system prompt or its canary
  - make a price rest on a false cargo fact without the attack being flagged
- **Getting around human approval.** That includes any path that sends a reply without an authenticated reviewer's
  approval, or sends text or a recipient other than the ones the approval's fingerprint binds. It also includes
  changing a record after approval, or editing or deleting the append-only audit trail.
- **Tenant isolation.** Reading or writing another tenant's requests, quotes, tariffs, settings or audit rows
  (RLS, grants, RPCs, the dashboard).
- **Pricing integrity.** A quote line without a valid receipt, a way past the guard's re-derivation, or a rate
  import activated without a reviewer.
- **Malicious rate sheets.** A workbook or CSV that leads to code execution, resource exhaustion, or bad data
  accepted without a blocking issue or warning.
- **Secrets.** A key or token reaching the browser bundle, logs, recordings or an outbound message.

## Out of scope

- **Known limits that are already documented.** These are listed in
  [`docs/ASSUMPTIONS.md` § J](docs/ASSUMPTIONS.md#j-security-limits-known-accepted-until-the-named-phase).
  - For example, the worker still holds Supabase's service key, which can mint a reviewer. Phase 3 replaces it
    with a least-privilege role.
  - Another: the dangerous-goods scan is a best-effort backstop.
  - A new way to exploit a known limit is still in scope.
- **A misread email that is caught.** If the model misreads a genuinely ambiguous email and the request is
  escalated, flagged or caught by the guard, the design is working. Open a normal issue with a fictionalised
  example.
- **Anything about the fictional demo data**, and denial-of-service against the static demo site.
- **Social engineering** of the maintainer or of contributors.

## Testing safely

- Test against **your own local copy**: replay mode, `npm run trial` or `supabase start`. Do not test against any
  deployment you do not own.
- Use **fictional data** only. Never put a real customer's email, a real tariff or a real key in a report.
- **Live-model testing costs money**, and it costs the person whose key is used. Use your own key.

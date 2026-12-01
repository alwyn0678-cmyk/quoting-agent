/**
 * The Auth settings 0045's invitation binding REQUIRES (docs/setup/dashboard-stage5-deploy.md), judged from a settings
 * document: the Management API's GET /v1/projects/{ref}/config/auth (scripts/check-auth-config.sh fetches it, read-only)
 * or GoTrue's own public /settings. Required: sign-ups off (disable_signup true), email confirmation on (mailer_autoconfirm
 * false), anonymous sign-ins off, no OAuth provider and no SAML SSO enabled — with any of those, Auth can hand someone a
 * confirmed account for an invited address without the invite link (reproduced on the local stack for sign-ups with
 * autoconfirm) — and the Invite user email template linking to the dashboard's /auth/callback?token_hash= (the default
 * template's link cannot be accepted). Email and phone sign-in are not OAuth / SSO. Fail closed: a required setting that
 * cannot be read is a problem (GoTrue's /settings carries no template, so it can never pass alone). Only these settings are
 * read, and only verdicts are printed — never a value (the document holds provider and SMTP settings, and the template).
 * CLI: `node --import tsx scripts/check-auth-config.ts < settings.json` → one line per setting, exit 1 on any problem.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const RESERVED = new Set(["email", "phone", "anonymous_users"]);
const INVITE_LINK = "/auth/callback?token_hash=";

/** The problems with a settings document (empty: invitations may go live). */
export function authConfigProblems(doc: unknown): string[] {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return ["the settings could not be read"];
  const o = doc as Record<string, unknown>;
  // GoTrue's /settings lists providers under `external`; the Management API flattens them to external_<name>_enabled
  const enabled = new Map<string, unknown>();
  if (o.external && typeof o.external === "object" && !Array.isArray(o.external)) {
    for (const [k, v] of Object.entries(o.external as Record<string, unknown>)) enabled.set(k, v);
  }
  for (const [k, v] of Object.entries(o)) {
    const m = /^external_([a-z0-9_]+)_enabled$/.exec(k);
    if (m) enabled.set(m[1]!, v);
  }
  const problems: string[] = [];
  if (typeof o.disable_signup !== "boolean") problems.push("disable_signup could not be read — turn sign-ups off and check again");
  else if (!o.disable_signup) problems.push("Allow new users to sign up is ON (disable_signup is not true) — turn it off");
  if (typeof o.mailer_autoconfirm !== "boolean") problems.push("mailer_autoconfirm could not be read — turn Confirm email on and check again");
  else if (o.mailer_autoconfirm) problems.push("Confirm email is OFF (mailer_autoconfirm is true) — turn it on");
  if (enabled.get("anonymous_users") === true) problems.push("Anonymous sign-ins are ON — turn them off");
  for (const name of [...enabled.keys()].sort()) {
    if (!RESERVED.has(name) && enabled.get(name) === true) {
      problems.push(`OAuth provider ${name} is enabled — do not enable one without re-reviewing invitation binding`);
    }
  }
  if (o.saml_enabled === true) problems.push("SAML SSO is enabled — do not enable it without re-reviewing invitation binding");
  const t = o.mailer_templates_invite_content;
  if (typeof t !== "string" || t.length === 0) {
    problems.push("The Invite user email template could not be read — paste supabase/templates/invite.html and check again");
  } else if (!t.includes(INVITE_LINK)) {
    problems.push(`The Invite user email template does not link to ${INVITE_LINK} — paste supabase/templates/invite.html`);
  }
  return problems;
}

/** What the CLI prints: one line per setting checked (no value), then the verdict. */
export function authConfigReport(doc: unknown): string[] {
  const problems = authConfigProblems(doc);
  const checked = [
    "checked  sign-ups (disable_signup), email confirmation (mailer_autoconfirm), anonymous sign-ins, OAuth providers, SAML SSO",
    `checked  Invite user template links to ${INVITE_LINK}`,
  ];
  return [
    ...checked,
    ...problems.map((p) => `PROBLEM  ${p}`),
    problems.length === 0
      ? `OK: sign-ups off, email confirmation on, no anonymous sign-ins, no OAuth / SSO provider, the Invite user template links to ${INVITE_LINK} — invitations may go live`
      : `${problems.length} problem(s): invitations must not go live until these are fixed`,
  ];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let doc: unknown = null;
  try {
    doc = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    doc = null;
  }
  for (const line of authConfigReport(doc)) console.log(line);
  process.exitCode = authConfigProblems(doc).length === 0 ? 0 : 1;
}

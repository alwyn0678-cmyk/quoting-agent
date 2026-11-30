/**
 * The Auth settings 0045's invitation binding REQUIRES (docs/setup/dashboard-stage5-deploy.md), judged from a settings
 * document: the Management API's GET /v1/projects/{ref}/config/auth (scripts/check-auth-config.sh fetches it, read-only)
 * or GoTrue's own public /settings. Required: sign-ups off (disable_signup true), email confirmation on (mailer_autoconfirm
 * false), anonymous sign-ins off, no OAuth provider and no SAML SSO enabled — with any of those, Auth can hand someone a
 * confirmed account for an invited address without the invite link (reproduced on the local stack for sign-ups with
 * autoconfirm). Email and phone sign-in are not OAuth / SSO. Fail closed: a required setting that cannot be read is a
 * problem. Only these settings are read, and only verdicts are printed — never the document (it holds provider and SMTP
 * settings).
 * CLI: `node --import tsx scripts/check-auth-config.ts < settings.json` → one line per problem, exit 1; or "OK", exit 0.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const RESERVED = new Set(["email", "phone", "anonymous_users"]);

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
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let doc: unknown = null;
  try {
    doc = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    doc = null;
  }
  const problems = authConfigProblems(doc);
  for (const p of problems) console.log(`PROBLEM  ${p}`);
  console.log(problems.length === 0
    ? "OK: sign-ups off, email confirmation on, no anonymous sign-ins, no OAuth / SSO provider — invitations may go live"
    : `${problems.length} problem(s): invitations must not go live until these are fixed`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}

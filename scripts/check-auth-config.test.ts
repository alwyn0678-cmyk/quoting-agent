import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { authConfigProblems, authConfigReport } from "./check-auth-config.js";

// The hosted project's Auth settings that 0045's invitation binding REQUIRES (docs/setup/dashboard-stage5-deploy.md),
// judged from the Management API's GET /v1/projects/{ref}/config/auth — or from GoTrue's own public /settings.
const TEMPLATE = readFileSync(join(__dirname, "../supabase/templates/invite.html"), "utf8");
const REQUIRED = {
  disable_signup: true, mailer_autoconfirm: false, external_anonymous_users_enabled: false, external_email_enabled: true, saml_enabled: false,
  mailer_templates_invite_content: TEMPLATE,
};
const NO_TEMPLATE = "The Invite user email template could not be read — paste supabase/templates/invite.html and check again";

describe("check-auth-config — the settings invitations require", () => {
  it("the required settings and the repository's invite template: no problem", () => {
    expect(authConfigProblems({ ...REQUIRED, external_google_enabled: false, external_phone_enabled: false, smtp_pass: "never-read" })).toEqual([]);
  });
  it("sign-ups open, or email confirmation off (autoconfirm): each is a problem — the proven hijack's two halves", () => {
    expect(authConfigProblems({ ...REQUIRED, disable_signup: false })).toEqual(["Allow new users to sign up is ON (disable_signup is not true) — turn it off"]);
    expect(authConfigProblems({ ...REQUIRED, mailer_autoconfirm: true })).toEqual(["Confirm email is OFF (mailer_autoconfirm is true) — turn it on"]);
  });
  it("anonymous sign-ins, any OAuth provider or SAML SSO enabled: a problem each (re-review the invitation binding first)", () => {
    expect(authConfigProblems({ ...REQUIRED, external_anonymous_users_enabled: true })).toEqual(["Anonymous sign-ins are ON — turn them off"]);
    expect(authConfigProblems({ ...REQUIRED, external_google_enabled: true, external_azure_enabled: true })).toEqual([
      "OAuth provider azure is enabled — do not enable one without re-reviewing invitation binding",
      "OAuth provider google is enabled — do not enable one without re-reviewing invitation binding",
    ]);
    expect(authConfigProblems({ ...REQUIRED, saml_enabled: true })).toEqual(["SAML SSO is enabled — do not enable it without re-reviewing invitation binding"]);
  });
  it("email and phone sign-in are not OAuth / SSO", () => {
    expect(authConfigProblems({ ...REQUIRED, external_phone_enabled: true })).toEqual([]);
  });
  it("the Invite user template must link to the dashboard's /auth/callback?token_hash= (the default template's link cannot be accepted); missing is a problem", () => {
    expect(authConfigProblems({ ...REQUIRED, mailer_templates_invite_content: '<a href="{{ .ConfirmationURL }}">Accept the invite</a>' })).toEqual([
      "The Invite user email template does not link to /auth/callback?token_hash= — paste supabase/templates/invite.html",
    ]);
    for (const bad of [undefined, null, "", 42]) {
      expect(authConfigProblems({ ...REQUIRED, mailer_templates_invite_content: bad }), String(bad)).toEqual([NO_TEMPLATE]);
    }
  });
  it("fail closed: a missing or non-boolean required setting, or a body that is not settings, is a problem", () => {
    expect(authConfigProblems({ ...REQUIRED, disable_signup: undefined })).toEqual(["disable_signup could not be read — turn sign-ups off and check again"]);
    expect(authConfigProblems({ ...REQUIRED, disable_signup: "true" })).toEqual(["disable_signup could not be read — turn sign-ups off and check again"]);
    expect(authConfigProblems({ ...REQUIRED, mailer_autoconfirm: undefined })).toEqual(["mailer_autoconfirm could not be read — turn Confirm email on and check again"]);
    for (const bad of [null, [], "x", 3]) expect(authConfigProblems(bad).length, JSON.stringify(bad)).toBeGreaterThan(0);
  });
  it("GoTrue's public /settings shape (external: { provider: boolean }) is judged the same way — it carries no template, so it cannot pass alone", () => {
    expect(authConfigProblems({ disable_signup: true, mailer_autoconfirm: false, saml_enabled: false, external: { email: true, phone: false, google: false, anonymous_users: false } }))
      .toEqual([NO_TEMPLATE]);
    expect(authConfigProblems({ disable_signup: false, mailer_autoconfirm: true, external: { email: true, github: true, anonymous_users: true } })).toEqual([
      "Allow new users to sign up is ON (disable_signup is not true) — turn it off",
      "Confirm email is OFF (mailer_autoconfirm is true) — turn it on",
      "Anonymous sign-ins are ON — turn them off",
      "OAuth provider github is enabled — do not enable one without re-reviewing invitation binding",
      NO_TEMPLATE,
    ]);
  });
  it("the report names each setting checked, prints no setting's value, and ends OK only without problems", () => {
    const ok = authConfigReport({ ...REQUIRED, smtp_pass: "secret-smtp-pass" });
    expect(ok.at(-1)).toMatch(/^OK: /);
    expect(ok.join("\n")).toContain("Invite user template links to /auth/callback?token_hash=");
    expect(ok.join("\n")).not.toContain("secret-smtp-pass");
    expect(ok.join("\n")).not.toContain("{{ .TokenHash }}");
    expect(authConfigReport({ ...REQUIRED, disable_signup: false }).at(-1)).toMatch(/^1 problem\(s\)/);
  });
});

describe("check-auth-config.sh — the access token never appears in a process's arguments", () => {
  const sh = readFileSync(join(__dirname, "check-auth-config.sh"), "utf8");
  const code = sh.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
  it("curl reads the Authorization header from stdin (-H @-), written by the shell's printf builtin", () => {
    expect(code).toMatch(/printf 'Authorization: Bearer %s\\n' "\$SUPABASE_ACCESS_TOKEN" \|\s*curl[^\n]*-H @-/);
  });
  it("no other line passes the token: it appears only in that printf", () => {
    const uses = code.split("\n").filter((l) => l.includes("$SUPABASE_ACCESS_TOKEN") && !l.includes(": \"${SUPABASE_ACCESS_TOKEN:?"));
    expect(uses).toHaveLength(1);
    expect(uses[0]).toMatch(/\$\(printf 'Authorization: Bearer %s\\n' "\$SUPABASE_ACCESS_TOKEN" \| curl /);
  });
});

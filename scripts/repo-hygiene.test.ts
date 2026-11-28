import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Repository hygiene for a public repo.
 * 1. No tracked file carries a real-looking email address. Only fictional ones are allowed: reserved domains
 *    (RFC 2606 / 6761 and mDNS) plus a short, per-file list of known test and placeholder strings, each with
 *    its reason. docs/AUDIT_LOG.md is excluded here; the maintainer cleans it separately.
 * 2. The launch docs stay true. Every `npm run <script>` they show exists, and every repository file they
 *    link to exists.
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const EMAIL = /[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g;

/** Excluded from the email scan: the maintainer is cleaning this file separately. */
// This file itself holds sample addresses (positive and negative cases for the rule), so it is not scanned.
const EXCLUDED = new Set(["docs/AUDIT_LOG.md", "scripts/repo-hygiene.test.ts"]);

/** Fictional by construction: reserved top-level names and the reserved example domains. */
export function isFictionalAddress(address: string): boolean {
  const at = address.lastIndexOf("@");
  const domain = address.slice(at + 1).toLowerCase();
  const tld = domain.slice(domain.lastIndexOf(".") + 1);
  if (["example", "test", "local"].includes(tld)) return true; // *.example, *.test (RFC 2606), *.local (mDNS)
  if (/(^|\.)example\.(com|org)$/.test(domain)) return true; // example.com / example.org and their subdomains
  if (domain === "users.noreply.github.com") return true; // GitHub's private commit addresses
  if (address.toLowerCase() === "noreply@anthropic.com") return true; // the Co-Authored-By trailer
  return false;
}

/** Not addresses at all: retina asset names such as `logo@2x.png` match the pattern. */
const ASSET_SUFFIX = /\.(png|jpe?g|gif|svg|webp|avif)$/i;

/**
 * Known, deliberate non-reserved strings, allowed only in the file named. Each is a test input, a UI placeholder
 * or third-party generated text, not anyone's real address.
 */
const ALLOWED_IN_FILE: Record<string, readonly string[]> = {
  // Header-injection and address-parsing test inputs (a spoofed display name must not redirect the reply).
  "packages/graph/src/graph-send.test.ts": ["evil@attacker.com", "victim@real.com", "evil@a.com", "a@b.com"],
  "packages/graph/src/address.ts": ["evil@a.com"], // the doc comment describing that attack
  "apps/web/src/lib/dashboard.test.ts": ["evil@a.com"],
  "supabase/tests/review_r2_fingerprint.sql": ["evil@a.com"], // SQL proof: a tampered recipient is refused
  "apps/web/app/login/page.tsx": ["you@company.com"], // the sign-in field's placeholder text
  "supabase/config.toml": ["admin@email.com"], // Supabase CLI's generated template (a commented-out SMTP sample)
  "package-lock.json": ["i@izs.me"], // npm registry metadata: the `glob` package's deprecation notice
};
// This file names the allowlisted strings above, so it may contain exactly those.
ALLOWED_IN_FILE["scripts/repo-hygiene.test.ts"] = [...new Set(Object.values(ALLOWED_IN_FILE).flat())];

/** The addresses in `text` that are neither fictional, nor allowed in `file`, nor asset names. */
export function nonFictionalAddresses(file: string, text: string): string[] {
  const allowed = new Set(ALLOWED_IN_FILE[file] ?? []);
  const found = text.match(EMAIL) ?? [];
  return [...new Set(found)].filter((a) => !isFictionalAddress(a) && !allowed.has(a) && !ASSET_SUFFIX.test(a));
}

function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
}

function readText(file: string): string | null {
  const buf = readFileSync(join(ROOT, file));
  if (buf.subarray(0, 8000).includes(0)) return null; // binary (images, fonts, spreadsheets)
  return buf.toString("utf8");
}

describe("repo hygiene: no real email addresses in tracked files", () => {
  it("tells fictional addresses from real-looking ones", () => {
    for (const a of ["quotes@linkport.example", "reviewer@quoteagent.local", "x@test.test", "a@example.com",
      "b@mail.example.org", "noreply@anthropic.com", "123+someone@users.noreply.github.com"]) {
      expect(isFictionalAddress(a), a).toBe(true);
    }
    for (const a of ["someone@gmail.com", "ops@forwarder.nl", "a@example.co", "x@notexample.com", "y@anthropic.com"]) {
      expect(isFictionalAddress(a), a).toBe(false);
    }
  });

  it("allows a listed test string only in its own file, and skips asset names", () => {
    expect(nonFictionalAddresses("packages/graph/src/graph-send.test.ts", "to victim@real.com")).toEqual([]);
    expect(nonFictionalAddresses("README.md", "to victim@real.com")).toEqual(["victim@real.com"]);
    expect(nonFictionalAddresses("scripts/demo-site.test.ts", "icons/a@2x.png")).toEqual([]);
    expect(nonFictionalAddresses("docs/x.md", "mail jan.devries@forwarder.nl or quotes@linkport.example"))
      .toEqual(["jan.devries@forwarder.nl"]);
  });

  it("every tracked text file except docs/AUDIT_LOG.md holds fictional addresses only", () => {
    const offenders: string[] = [];
    for (const file of trackedFiles()) {
      if (EXCLUDED.has(file) || !existsSync(join(ROOT, file))) continue;
      const text = readText(file);
      if (text === null) continue;
      for (const a of nonFictionalAddresses(file, text)) offenders.push(`${file}: ${a}`);
    }
    expect(offenders, "use a *.example address, or allowlist a deliberate test string with its reason").toEqual([]);
  });
});

/** Docs a visitor runs from; each is read relative to its own directory. */
const LAUNCH_DOCS = ["README.md", "CONTRIBUTING.md", "SECURITY.md", "docs/GOOD_FIRST_ISSUES.md"];

/** Linked but produced later, on purpose: the hero GIF is recorded from the redesigned demo. */
const PENDING_LINKS = new Set(["docs/media/demo.gif"]);

describe("repo hygiene: the launch docs stay true", () => {
  const scripts = Object.keys((JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts);

  it("every `npm run <script>` in the README and CONTRIBUTING exists in package.json", () => {
    const missing: string[] = [];
    for (const doc of ["README.md", "CONTRIBUTING.md"]) {
      for (const m of readFileSync(join(ROOT, doc), "utf8").matchAll(/npm run ([a-z0-9:_-]+)/g)) {
        if (!scripts.includes(m[1]!)) missing.push(`${doc}: npm run ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("every repository file the launch docs link to exists", () => {
    const missing: string[] = [];
    for (const doc of LAUNCH_DOCS) {
      const text = readFileSync(join(ROOT, doc), "utf8").replace(/```[\s\S]*?```/g, "");
      const targets = [...text.matchAll(/\]\(([^)\s]+)\)|(?:src|href)="([^"]+)"/g)].map((m) => (m[1] ?? m[2])!);
      for (const target of targets) {
        if (/^(https?:|mailto:|#)/.test(target)) continue;
        const path = normalize(join(dirname(doc), target.split("#")[0]!));
        if (!PENDING_LINKS.has(path) && !existsSync(join(ROOT, path))) missing.push(`${doc}: ${target}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("the README's quickstart pins every model step to replay, so it never makes a billed call", () => {
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    expect(readme).toContain("export QUOTEAGENT_MODEL=demo/replay QUOTEAGENT_EXTRACT_MODEL=demo/replay QUOTEAGENT_DRAFT_MODEL=demo/replay");
    for (const m of readme.matchAll(/npm start -- (evals\/fixtures\/[^\s]+\.json)/g)) {
      expect(existsSync(join(ROOT, m[1]!)), m[1]).toBe(true);
    }
  });
});

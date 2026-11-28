/**
 * The trial's one source of credentials: `supabase status -o env` of the LOCAL stack (scripts/trial/run.ts).
 * No environment file is ever opened — not the repo's, not apps/web's — and a stack whose API is not on this
 * machine is refused before anything is reset, seeded or started (scripts/trial/local-stack.test.ts).
 */

export interface ExecResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs a command to completion (a real spawnSync, or a test double). */
export type Exec = (cmd: string, args: readonly string[], opts?: { timeoutMs?: number }) => ExecResult;

/** The keys the trial uses, all read from `supabase status -o env`. */
export interface LocalStack {
  apiUrl: string;
  anonKey: string;
  serviceKey: string;
  /** Mailpit (CLI ≥ 2.x) or Inbucket: where the magic-link email lands; null when it is not running. */
  mailUrl: string | null;
  studioUrl: string | null;
}

/** A step failure: what went wrong, and what to do about it. */
export class TrialError extends Error {
  constructor(message: string, readonly hint?: string) {
    super(message);
    this.name = "TrialError";
  }
}

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** True only for an http(s) URL whose host is this machine — never a lookalike like 127.0.0.1.example.com. */
export function isLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

/** `KEY="value"` lines (the CLI's env output) as a map. */
export function parseStatusEnv(text: string): Map<string, string> {
  const kv = new Map<string, string>();
  for (const line of text.split("\n")) {
    const m = /^([A-Z][A-Z0-9_]*)=(?:"(.*)"|(.*))$/.exec(line.trim());
    if (m) kv.set(m[1]!, m[2] ?? m[3] ?? "");
  }
  return kv;
}

/**
 * The running local stack's keys, or null when no stack is running in `cwd`'s project. Refuses (throws) any
 * stack whose API or database is not on 127.0.0.1 / localhost: the trial never writes anywhere else.
 */
export function readLocalStack(exec: Exec): LocalStack | null {
  const r = exec("supabase", ["status", "-o", "env"], { timeoutMs: 60_000 });
  if (r.status !== 0) return null;
  const kv = parseStatusEnv(r.stdout);
  const apiUrl = kv.get("API_URL") ?? "";
  const anonKey = kv.get("ANON_KEY") ?? "";
  const serviceKey = kv.get("SERVICE_ROLE_KEY") ?? "";
  if (!apiUrl) return null;
  if (!isLocalUrl(apiUrl)) {
    throw new TrialError(
      `refusing: the Supabase API is ${apiUrl}, not this machine — the trial only ever touches a LOCAL stack`,
      "run the trial from the repo root, where `supabase status` describes the local Docker stack",
    );
  }
  const dbUrl = kv.get("DB_URL");
  if (dbUrl && !/@(127\.0\.0\.1|localhost|\[::1\]):\d+\//.test(dbUrl)) {
    throw new TrialError("refusing: the database URL from `supabase status` is not on this machine", "use the local stack only");
  }
  if (!anonKey || !serviceKey) {
    throw new TrialError("`supabase status -o env` printed no ANON_KEY / SERVICE_ROLE_KEY", "update the Supabase CLI (brew upgrade supabase)");
  }
  const mailUrl = kv.get("MAILPIT_URL") || kv.get("INBUCKET_URL") || null;
  return { apiUrl, anonKey, serviceKey, mailUrl: mailUrl && isLocalUrl(mailUrl) ? mailUrl : null, studioUrl: kv.get("STUDIO_URL") || null };
}

/**
 * The dashboard's environment: the caller's, with the LOCAL stack's URL and anon key set as process env.
 * Next.js gives process env precedence over apps/web/.env.local, which the trial never reads or writes.
 */
export function webEnv(base: NodeJS.ProcessEnv, stack: Pick<LocalStack, "apiUrl" | "anonKey">): NodeJS.ProcessEnv {
  return {
    ...base,
    NEXT_PUBLIC_SUPABASE_URL: stack.apiUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: stack.anonKey,
    NEXT_TELEMETRY_DISABLED: "1",
  };
}

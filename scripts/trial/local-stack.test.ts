import { readFileSync as realRead, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Every path the trial's own modules open through node:fs, recorded (the calls still go through).
const opened = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const spy = <F extends (...a: never[]) => unknown>(f: F) =>
    ((...a: Parameters<F>) => {
      opened.push(String(a[0]));
      return f(...a);
    }) as unknown as F;
  return {
    ...fs,
    default: fs,
    readFileSync: spy(fs.readFileSync),
    existsSync: spy(fs.existsSync),
    openSync: spy(fs.openSync),
    statSync: spy(fs.statSync),
    createReadStream: spy(fs.createReadStream),
    readFile: spy(fs.readFile),
  };
});

const { isLocalUrl, parseStatusEnv, readLocalStack, webEnv } = await import("./local-stack.js");
const { runTrial } = await import("./run.js");
const { rewriteLocation } = await import("./proxy.js");

const STATUS = (api: string) =>
  [`API_URL="${api}"`, `DB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres"`, `ANON_KEY="anon.jwt"`,
    `SERVICE_ROLE_KEY="service.jwt"`, `MAILPIT_URL="http://127.0.0.1:54324"`].join("\n");

/** A fake shell: Docker and the CLI are fine; `supabase status` reports `api`; db reset fails (no network past it). */
function fakeShell(api: string) {
  const calls: string[] = [];
  const exec = (cmd: string, args: readonly string[]) => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    if (line.startsWith("docker info")) return { status: 0, stdout: "29.5.2\n", stderr: "" };
    if (line === "supabase --version") return { status: 0, stdout: "2.121.0\n", stderr: "" };
    if (line === "supabase status -o env") return { status: 0, stdout: STATUS(api), stderr: "" };
    return { status: 1, stdout: "", stderr: "not in this test" };
  };
  return { exec, calls };
}

const ENV_FILE = /(^|[\\/])\.env(\.[\w-]+)?$/;

describe("the trial's safety guard (scripts/trial)", () => {
  beforeEach(() => {
    opened.length = 0;
  });

  it("refuses a stack whose API is not on this machine — before anything is reset, started or seeded", async () => {
    const { exec, calls } = fakeShell("https://abcdefghij.supabase.co");
    const out: string[] = [];
    const code = await runTrial([], { exec, out: (l) => out.push(l), nodeVersion: "v22.22.3" });
    expect(code).toBe(1);
    expect(out.join("\n")).toMatch(/✗ refusing: the Supabase API is https:\/\/abcdefghij\.supabase\.co, not this machine/);
    expect(calls).toEqual(["docker info --format {{.ServerVersion}}", "supabase --version", "supabase status -o env"]);
    expect(opened.filter((p) => ENV_FILE.test(p))).toEqual([]);
  });

  it("on a local stack, takes its keys from `supabase status` only and opens no .env file", async () => {
    const { exec, calls } = fakeShell("http://127.0.0.1:54321");
    const out: string[] = [];
    const code = await runTrial(["--reset-only"], { exec, out: (l) => out.push(l), nodeVersion: "v22.22.3" });
    expect(code).toBe(1); // the fake shell fails `supabase db reset`
    expect(calls).toEqual(["docker info --format {{.ServerVersion}}", "supabase --version", "supabase status -o env", "supabase db reset"]);
    expect(out.join("\n")).toContain("✓ the local stack is running at http://127.0.0.1:54321");
    expect(opened.filter((p) => ENV_FILE.test(p))).toEqual([]);
    // the spy does see the trial's own reads: the recorded emails it seeds
    const { readFixture, TRIAL_REQUESTS } = await import("./seed.js");
    for (const r of TRIAL_REQUESTS) expect(readFixture(r.fixture).id).toBe(r.fixture);
    expect(opened.filter((p) => p.includes("evals/fixtures/"))).toHaveLength(TRIAL_REQUESTS.length);
    expect(opened.filter((p) => ENV_FILE.test(p))).toEqual([]);
  });

  it("stops at preflight with `colima start` when Docker is not reachable", async () => {
    const out: string[] = [];
    const exec = (cmd: string, args: readonly string[]) =>
      cmd === "colima" ? { status: 0, stdout: "colima version 0.8", stderr: "" } : { status: 1, stdout: "", stderr: `${cmd} ${args[0]}: down` };
    expect(await runTrial([], { exec, out: (l) => out.push(l), nodeVersion: "v22.22.3" })).toBe(1);
    expect(out.join("\n")).toMatch(/✗ Docker is not reachable\n\s+→ .*`colima start`/);
  });

  it("accepts only loopback hosts, never a lookalike", () => {
    for (const u of ["http://127.0.0.1:54321", "http://localhost:54321", "http://[::1]:54321"]) expect(isLocalUrl(u), u).toBe(true);
    for (const u of ["https://abc.supabase.co", "http://127.0.0.1.example.com", "http://localhost.evil.dev", "ftp://127.0.0.1", "nonsense"]) {
      expect(isLocalUrl(u), u).toBe(false);
    }
    expect(() => readLocalStack(() => ({ status: 0, stdout: STATUS("http://10.0.0.5:54321"), stderr: "" }))).toThrow(/refusing/);
  });

  it("parses the CLI's env output; no stack running reads as null", () => {
    const kv = parseStatusEnv(STATUS("http://127.0.0.1:54321"));
    expect(kv.get("API_URL")).toBe("http://127.0.0.1:54321");
    expect(kv.get("SERVICE_ROLE_KEY")).toBe("service.jwt");
    expect(readLocalStack(() => ({ status: 1, stdout: "", stderr: "supabase start is not running" }))).toBeNull();
  });

  it("hands the dashboard the local URL and anon key, over whatever the shell had", () => {
    const env = webEnv({ PATH: "/bin", NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "hosted" },
      { apiUrl: "http://127.0.0.1:54321", anonKey: "local-anon" });
    expect(env).toMatchObject({ PATH: "/bin", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321", NEXT_PUBLIC_SUPABASE_ANON_KEY: "local-anon" });
  });

  it("by design: `npm run trial` loads no env file, and the trial's code has no way to", () => {
    const pkg = JSON.parse(realRead(join(import.meta.dirname, "../../package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.trial).toBe("node --import tsx scripts/trial/run.ts");
    for (const f of readdirSync(import.meta.dirname).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))) {
      expect(realRead(join(import.meta.dirname, f), "utf8"), f).not.toMatch(/--env-file|dotenv|loadEnvFile|["'`]\.env(\.local)?["'`]/);
    }
  });
});

describe("the dashboard proxy's redirect rewrite", () => {
  it("re-points the dashboard's absolute localhost redirects at the public 127.0.0.1 port", () => {
    expect(rewriteLocation("http://localhost:3100/", 3100, 3101)).toBe("http://127.0.0.1:3100/");
    expect(rewriteLocation("http://localhost:3101/login?error=auth", 3100, 3101)).toBe("http://127.0.0.1:3100/login?error=auth");
    expect(rewriteLocation("http://[::1]:3100", 3100, 3101)).toBe("http://127.0.0.1:3100");
  });
  it("leaves relative, foreign and other-port redirects alone", () => {
    for (const l of ["/login", "http://localhost:54321/auth/v1/verify", "https://example.com/", "http://localhost:31000/"]) {
      expect(rewriteLocation(l, 3100, 3101)).toBe(l);
    }
  });
});

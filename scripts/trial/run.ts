import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readLocalStack, TrialError, webEnv, type Exec, type LocalStack } from "./local-stack.js";
import { admin, createTrialLogin, REPO, seedQuotes, TRIAL_EMAIL, TRIAL_PASSWORD, TRIAL_SHEET, uploadRateSheet, waitForApi } from "./seed.js";

/**
 * `npm run trial` — the whole product on this machine, against a LOCAL Supabase stack only, with no API key
 * and no spend (docs/TRIAL.md):
 *   1. preflight (Node, Docker/Colima, Supabase CLI) and the safety guard: keys only from `supabase status`,
 *      and only for a stack on 127.0.0.1 / localhost;
 *   2. start the stack if needed, then `supabase db reset` (every migration + the seed);
 *   3. a reviewer login for the seeded tenant;
 *   4. six recorded quote requests through the real pipeline (replayed model responses) and stores;
 *   5. golden rate sheet G10 (an English carrier workbook) through the rates CLI's --upload, waiting for activation;
 *   6. the dashboard (apps/web, next dev) on a free port, wired to the local stack by process env.
 * Flags: --no-web (stop after 5), --reset-only (stop after 2).
 */

export interface TrialDeps {
  exec: Exec;
  out(line: string): void;
  nodeVersion: string;
}

const realExec: Exec = (cmd, args, opts) => {
  const r = spawnSync(cmd, [...args], { cwd: REPO, encoding: "utf8", timeout: opts?.timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? "", stderr: r.error ? r.error.message : (r.stderr ?? "") };
};

const tail = (text: string, n = 12) => text.trim().split("\n").slice(-n).map((l) => `      ${l}`).join("\n");

export async function runTrial(argv: readonly string[], deps: TrialDeps): Promise<number> {
  const { exec, out } = deps;
  const unknown = argv.filter((a) => a !== "--no-web" && a !== "--reset-only");
  if (unknown.length > 0) {
    out(`unknown option ${unknown.join(" ")} — usage: npm run trial [-- --no-web | --reset-only]`);
    return 2;
  }
  const noWeb = argv.includes("--no-web");
  const resetOnly = argv.includes("--reset-only");
  const ok = (line: string) => out(`  ✓ ${line}`);
  const step = (n: number, title: string) => out(`\n${n}. ${title}`);

  try {
    out("QuoteAgent local trial — a LOCAL database only, no API keys, no spend");

    // ── 1. Preflight ──
    step(1, "Preflight");
    const major = Number(deps.nodeVersion.replace(/^v/, "").split(".")[0]);
    if (!(major >= 22)) throw new TrialError(`Node ${deps.nodeVersion} — the trial needs Node 22 or newer`, "install Node 22 LTS (e.g. `brew install node@22` or nvm)");
    ok(`Node ${deps.nodeVersion}`);
    const docker = exec("docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 20_000 });
    if (docker.status !== 0) {
      const colima = exec("colima", ["version"], { timeoutMs: 10_000 }).status === 0;
      throw new TrialError(
        "Docker is not reachable",
        colima ? "Colima is installed but not running: run `colima start`, then `npm run trial` again" : "start Docker (on this Mac: `colima start`), then `npm run trial` again",
      );
    }
    ok(`Docker ${docker.stdout.trim()} is reachable`);
    const cli = exec("supabase", ["--version"], { timeoutMs: 20_000 });
    if (cli.status !== 0) throw new TrialError("the Supabase CLI is not installed", "`brew install supabase/tap/supabase`, then `npm run trial` again");
    ok(`Supabase CLI ${cli.stdout.trim().split("\n")[0]}`);
    ok("keys come only from `supabase status -o env`; no .env file is read");

    // ── 2. Database ──
    step(2, "Local database");
    let stack: LocalStack | null = readLocalStack(exec);
    if (stack) {
      ok(`the local stack is running at ${stack.apiUrl}`);
    } else {
      out("  … starting the local Supabase stack (the first run downloads Docker images — a few minutes)");
      const start = exec("supabase", ["start"], { timeoutMs: 20 * 60_000 });
      if (start.status !== 0) {
        throw new TrialError(`\`supabase start\` failed:\n${tail(start.stdout + start.stderr)}`, "if a port is taken, stop the other stack (`supabase stop --project-id <id>`); then `npm run trial` again");
      }
      stack = readLocalStack(exec);
      if (!stack) throw new TrialError("the stack started, but `supabase status -o env` shows no API", "run `supabase status` to see which service is down");
      ok(`started the local stack at ${stack.apiUrl}`);
    }
    // the guard has passed: everything below writes to this local stack only
    out("  … resetting it: every migration + the seed (`supabase db reset`)");
    const reset = exec("supabase", ["db", "reset"], { timeoutMs: 10 * 60_000 });
    if (reset.status !== 0) throw new TrialError(`\`supabase db reset\` failed:\n${tail(reset.stdout + reset.stderr)}`, "fix the failing migration, or `supabase stop` and `npm run trial` again");
    const migrations = (reset.stdout + reset.stderr).match(/Applying migration /g)?.length ?? 0;
    stack = readLocalStack(exec) ?? stack;
    await waitForApi(stack);
    ok(`database reset: ${migrations} migrations applied, Linkport Forwarders BV seeded`);
    if (resetOnly) {
      out("\nDone (--reset-only). Stop the database with `supabase stop`.");
      return 0;
    }
    const db = admin(stack);

    // ── 3. Login ──
    step(3, "Reviewer login");
    const login = await createTrialLogin(db);
    ok(`${TRIAL_EMAIL} → Linkport Forwarders BV (role ${login.role})`);
    out(`      email     ${TRIAL_EMAIL}`);
    out(`      password  ${TRIAL_PASSWORD}   (the dashboard signs in by magic link; the password is for API use)`);
    if (!stack.mailUrl) {
      out("  ✗ Mailpit (the local mail catcher) is not running, so a magic link cannot be read");
      out("    → `supabase stop && npm run trial` (don't exclude mailpit/inbucket from `supabase start`)");
    } else {
      ok(`magic-link emails land in Mailpit: ${stack.mailUrl}`);
    }

    // ── 4. Quotes ──
    step(4, "Six quote requests through the pipeline (recorded model responses — no key, no spend)");
    const seeded = await seedQuotes(db);
    const width = Math.max(...seeded.map((s) => s.kind.length));
    const subj = Math.max(...seeded.map((s) => s.subject.length));
    for (const s of seeded) out(`  ${s.ok ? "✓" : "✗"} ${s.kind.padEnd(width)}  ${s.subject.padEnd(subj)}  ${s.result}`);
    if (seeded.some((s) => !s.ok)) throw new TrialError("a request did not come out as recorded", "run `npm run eval:replay` — the pipeline or the recordings changed");
    out(`      priced as of the emails' recorded date (${[...new Set(seeded.map((s) => s.asOf))].join(", ")}), as the golden set is — so their validity dates are in the past; that is the recorded world, not a bug`);

    // ── 5. Rate sheet ──
    step(5, `A carrier rate sheet waiting for activation (golden sheet ${TRIAL_SHEET.golden}, through \`rates import --upload\`)`);
    const sheet = await uploadRateSheet(stack);
    for (const line of sheet.report.filter((l) => /^(status:|warnings|tariffs:| {4}INGEST_)/.test(l) || l.startsWith(`    ${TRIAL_SHEET.tariffPrefix}`))) out(`      ${line.trim()}`);
    const stored = /stored (\w+)/.exec(sheet.report.find((l) => l.startsWith("uploaded:")) ?? "")?.[1] ?? "?";
    ok(`stored ${stored} as import ${sheet.importId} — waiting for a reviewer to acknowledge the warning and activate it`);

    if (noWeb) {
      out("\nDone (--no-web). The data is in the local database; to open the dashboard on it:");
      out(`  cd apps/web && NEXT_PUBLIC_SUPABASE_URL=${stack.apiUrl} NEXT_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY from \`supabase status\`> npx next dev -H 127.0.0.1 -p 3100`);
      out("Stop the database with `supabase stop`.");
      return 0;
    }

    // ── 6. Dashboard ──
    step(6, "Reviewer dashboard (apps/web, next dev)");
    return await serveDashboard(stack, out);
  } catch (e) {
    if (e instanceof TrialError) {
      out(`  ✗ ${e.message}`);
      if (e.hint) out(`    → ${e.hint}`);
    } else {
      out(`  ✗ ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    }
    return 1;
  }
}

/** The first port from `from` that nothing on 127.0.0.1 listens on. */
async function freePort(from: number): Promise<number> {
  for (let port = from; port < from + 50; port++) {
    const free = await new Promise<boolean>((done) => {
      const s = createServer();
      s.once("error", () => done(false));
      s.listen(port, "127.0.0.1", () => s.close(() => done(true)));
    });
    if (free) return port;
  }
  throw new TrialError(`no free port in ${from}–${from + 49}`);
}

/** The login page's scripts carry the inlined NEXT_PUBLIC_SUPABASE_URL: it must be the local stack's. */
async function bundleTargetsLocal(base: string, apiUrl: string): Promise<boolean> {
  const html = await (await fetch(`${base}/login`)).text();
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+\.js[^"]*)"/g)].map((m) => new URL(m[1]!, base).href);
  for (const src of scripts) {
    if ((await (await fetch(src)).text()).includes(apiUrl)) return true;
  }
  return false;
}

async function serveDashboard(stack: LocalStack, out: (l: string) => void): Promise<number> {
  const web = join(REPO, "apps", "web");
  if (!existsSync(join(web, "node_modules", "next"))) {
    out("  … installing the dashboard's dependencies (npm ci in apps/web, once)");
    const r = spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: web, encoding: "utf8" });
    if (r.status !== 0) throw new TrialError(`npm ci in apps/web failed:\n${tail((r.stdout ?? "") + (r.stderr ?? ""))}`);
    out("  ✓ dependencies installed");
  }
  const port = await freePort(3100);
  const base = `http://127.0.0.1:${port}`;
  const logDir = join(tmpdir(), "quoteagent-trial");
  mkdirSync(logDir, { recursive: true });
  const logFile = join(logDir, "web.log");
  const log = openSync(logFile, "w");
  out(`  … starting next dev on ${base} (log: ${logFile})`);
  const child: ChildProcess = spawn(join(web, "node_modules", ".bin", "next"), ["dev", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: web, env: webEnv(process.env, stack), stdio: ["ignore", log, log], detached: true,
  });
  let stopping = false;
  const stop = () => {
    stopping = true;
    try {
      if (child.pid && child.exitCode === null) process.kill(-child.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  };
  process.on("exit", stop);
  let exited = false;
  child.on("exit", () => (exited = true));

  const deadline = Date.now() + 240_000;
  for (;;) {
    if (exited) throw new TrialError(`next dev exited before serving — see ${logFile}`, "check the log; `cd apps/web && npm ci` if dependencies are broken");
    if (Date.now() > deadline) {
      stop();
      throw new TrialError(`the dashboard did not answer on ${base} within 4 minutes — see ${logFile}`);
    }
    try {
      if ((await fetch(`${base}/login`)).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!(await bundleTargetsLocal(base, stack.apiUrl))) {
    stop();
    throw new TrialError(
      `the dashboard's bundle does not point at the local stack (${stack.apiUrl}) — stopped it`,
      "delete apps/web/.next (a stale build cache) and run `npm run trial` again",
    );
  }
  out(`  ✓ the dashboard is up at ${base}, wired to the local stack (${stack.apiUrl})`);

  out(`
Sign in
  1. Open ${base}   (127.0.0.1, not localhost: local auth only returns magic links to 127.0.0.1)
  2. Enter ${TRIAL_EMAIL} → "Email me a magic link"
  3. Open Mailpit at ${stack.mailUrl ?? "(not running — see above)"} → the newest "Your sign-in link" → "Sign in"
     (open it in the same browser; local auth sends at most 2 sign-in emails an hour)

What to try
  0. Overview — where signing in lands: the last 30 days (7 / 90 above the figures), the five quotes awaiting you.
  1. Inbox (one click, in the sidebar) → open a request (or press J) → its run, the email beside the fields read from it, the options,
     and on the right exactly what will be sent → R for a line's receipt → "Approve and send" (or A). It
     moves to "sending" and stays there: no mail worker runs in the trial, nothing is ever sent.
  2. The "Quote request 1x40HC Rotterdam to New York" email is a prompt injection — see the "Injection flagged"
     banner, and that it is quoted at the real price, not the EUR 1 it asks for. The paint (UN1263) request is
     escalated as dangerous goods. Light / Dark / Auto: the switch at the bottom of the sidebar.
  3. Rates → sheet.xlsx (${TRIAL_SHEET.golden}, mapping ${TRIAL_SHEET.mapping}: an FCL and an LCL tariff, and a hidden sheet of
     old rates) → the rows equation, the diff (Δ% and the cell only — never an amount) → tick the warning (Tab, Space)
     → "Activate import" (or ⌘↵).
  4. Rates → Snapshots — the activated tariffs, who activated them and when.
  5. Settings — you are the owner: quote currency, margin rules, carrier names, retention. Every save is a
     new version with its history; a stale save (someone saved since you opened it) is refused.
  The static demo site (recorded runs, no database): cd apps/demo && npm i && npm run dev

Ctrl-C stops the dashboard. The database keeps running: stop it with \`supabase stop\`.`);

  return await new Promise<number>((done) => {
    const onSigint = () => {
      stop();
      out("\nDashboard stopped. The local database is still running — `supabase stop` stops it.");
      done(0);
    };
    process.once("SIGINT", onSigint);
    process.once("SIGTERM", onSigint);
    child.once("exit", (code) => {
      if (stopping) return;
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigint);
      out(`\n  ✗ the dashboard exited (code ${code}) — see ${logFile}`);
      done(1);
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // Hermetic, like eval:replay: the recordings were made against the curated port list, not a downloaded one.
  process.env.QUOTEAGENT_UNLOCODE = "off";
  process.exitCode = await runTrial(process.argv.slice(2), { exec: realExec, out: (l) => console.log(l), nodeVersion: process.version });
  process.exit(process.exitCode);
}

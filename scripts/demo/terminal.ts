import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TerminalRecording } from "../../apps/demo/src/data/types.js";

/**
 * The demo's "Run it yourself" command (apps/demo public/data/terminal/<id>.json): one golden fixture through the
 * CLI, run here at export time so the command the site shows is one that ran — never typed by hand. Its output is
 * captured and checked (tests), but only the command record is shipped: the site shows no output. The run is what
 * `npm start` does in replay mode (recorded model responses, the pinned mock world): the same entry point
 * (`node --import tsx apps/cli/src/main.ts`), run without the .env file, in an environment that holds only
 * PATH, HOME and the replay settings, so no key can reach it and nothing is spent.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const TERMINAL_FIXTURE = "m29-linkport-air-volume-wins";
/** Replay for every model role: the extractor and the drafter as well as the default. */
export const REPLAY_ENV = { QUOTEAGENT_MODEL: "demo/replay", QUOTEAGENT_EXTRACT_MODEL: "demo/replay", QUOTEAGENT_DRAFT_MODEL: "demo/replay" } as const;

/** The command a reader runs in a clone (shown and copied by the page), for the fixture's file. */
export const terminalCommand = (fixture: string) =>
  `${Object.entries(REPLAY_ENV)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ")} npm start -s -- evals/fixtures/${fixture}.json`;

/**
 * The capture's environment, from the caller's: only PATH and HOME are kept (no key, no provider setting can
 * reach the CLI), every model role is set to replay, and the local UN/LOCODE list is pinned off so every capture
 * is the same (a fresh clone has none, so the shown command runs the same way).
 */
export function terminalEnv(from: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { PATH: from.PATH, HOME: from.HOME, QUOTEAGENT_UNLOCODE: "off", ...REPLAY_ENV };
}

/** The capture's command line: the CLI's entry point under tsx, with no --env-file (npm start's .env never loads). */
export const terminalArgs = (fixture: string): string[] => ["--import", "tsx", "apps/cli/src/main.ts", `evals/fixtures/${fixture}.json`];

/** A run of the command: the record the site ships, and the output it printed (kept for the tests, not shipped). */
export type TerminalCapture = TerminalRecording & { output: string[] };

/** The record the site ships: the capture without its output. */
export const shippedRecording = ({ version, id, fixture, env, command }: TerminalCapture): TerminalRecording => ({ version, id, fixture, env, command });

export function recordTerminal(fixture: string = TERMINAL_FIXTURE): TerminalCapture {
  const r = spawnSync(process.execPath, terminalArgs(fixture), {
    cwd: ROOT,
    env: terminalEnv(process.env),
    encoding: "utf8",
    timeout: 120_000,
  });
  if (r.status !== 0) throw new Error(`terminal: the CLI exited ${r.status} on ${fixture}: ${(r.stderr || r.stdout).slice(-400)}`);
  const output = r.stdout.replace(/\s+$/, "").split("\n");
  if (!output[0]?.startsWith("DEMO MODE")) throw new Error(`terminal: ${fixture} did not run in replay mode`);
  return { version: 1, id: fixture.split("-")[0]!, fixture, env: { ...REPLAY_ENV }, command: terminalCommand(fixture), output };
}

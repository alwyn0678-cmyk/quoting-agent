import type { TerminalRecording } from "./data/types.js";

/**
 * "Run it yourself": the setup commands (site.ts) and the one recorded CLI command (public/data/terminal),
 * shown for reading and copied runnable. No output is shown: the page claims only the commands. Pure (tested).
 */

/** The recorded command for reading: one environment setting per line, continued with a backslash. */
export function displayCommand(command: string): string {
  const parts = command.split(" ");
  const env = parts.filter((p, i) => /^[A-Z_]+=/.test(p) && parts.slice(0, i).every((q) => /^[A-Z_]+=/.test(q)));
  if (env.length === 0) return command;
  return [...env, parts.slice(env.length).join(" ")].join(" \\\n  ");
}

/** The commands as shown: the setup, then the recorded command set one environment setting a line. */
export const shownCommands = (setup: readonly string[], rec: TerminalRecording) => [...setup, displayCommand(rec.command)];

/** What the copy button puts on the clipboard: the commands, runnable as pasted. */
export const copyText = (setup: readonly string[], rec: TerminalRecording) => [...setup, rec.command].join("\n");

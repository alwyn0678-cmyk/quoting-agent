import type { TerminalRecording } from "./data/types.js";

/**
 * "Run it yourself": the terminal's script, built from the setup commands (site.ts) and one recorded CLI run
 * (public/data/terminal). Commands are typed out a few characters at a time; the output appears line by line,
 * each line whole, exactly as recorded, so no number is ever shown part-way. Pure (tested).
 */

export interface TermLine {
  kind: "cmd" | "out";
  text: string;
}

/** The recorded command for reading: one environment setting per line, continued with a backslash. */
export function displayCommand(command: string): string {
  const parts = command.split(" ");
  const env = parts.filter((p, i) => /^[A-Z_]+=/.test(p) && parts.slice(0, i).every((q) => /^[A-Z_]+=/.test(q)));
  if (env.length === 0) return command;
  return [...env, parts.slice(env.length).join(" ")].join(" \\\n  ");
}

export function terminalScript(setup: readonly string[], rec: TerminalRecording): TermLine[] {
  return [...setup.map((text) => ({ kind: "cmd" as const, text })), { kind: "cmd", text: displayCommand(rec.command) }, ...rec.output.map((text) => ({ kind: "out" as const, text }))];
}

/** What the copy button puts on the clipboard: the commands, runnable as pasted. */
export const copyText = (setup: readonly string[], rec: TerminalRecording) => [...setup, rec.command].join("\n");

/** How far the terminal has got: whole lines done, and characters of the current command typed. */
export interface TypeState {
  line: number;
  chars: number;
}

export const TYPE_CHARS = 3;
export const TYPE_MS = 16;
export const LINE_MS = 34;

export const typedAll = (script: readonly TermLine[]): TypeState => ({ line: script.length, chars: 0 });

/** One tick: a few more characters of the current command, or the next whole line. */
export function typeTick(s: TypeState, script: readonly TermLine[]): TypeState {
  const cur = script[s.line];
  if (!cur) return s;
  if (cur.kind === "cmd" && s.chars + TYPE_CHARS < cur.text.length) return { line: s.line, chars: s.chars + TYPE_CHARS };
  return { line: s.line + 1, chars: 0 };
}

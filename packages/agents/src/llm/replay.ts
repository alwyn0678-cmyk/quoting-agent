import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type LlmClient, type StructuredCall, type StructuredResult } from "../llm.js";
import { JSON_SCHEMA_OPTIONS } from "./strict-json-schema.js";

/**
 * Record/replay ("cassettes") for the no-key demo and deterministic e2e tests. A cassette is keyed by
 * the request content (output name + output schema + system prompt + user content) — not the model — so a response
 * recorded once from a real model can be replayed by anyone, offline, with no API key. Replayed
 * results keep the model that originally produced them, so the demo never misreports its source.
 * Because the key omits the model, the replay client checks it instead: a cassette recorded on any
 * other model than the one configured for its step aborts (P1a close-out B3) — a model change can
 * never keep the replay gate green without being evaluated.
 */

export interface Cassette {
  key: string;
  toolName: string;
  recorded_at: string;
  model: string | undefined;
  data: unknown;
  usage: StructuredResult["usage"];
  /** First characters of the request, to make cassette files reviewable. */
  request_excerpt: string;
}

/** Keyed by request content AND output schema: a contract change invalidates old recordings. */
export function cassetteKey(call: Pick<StructuredCall, "toolName" | "system" | "userContent" | "schema">): string {
  const schema = JSON.stringify(z.toJSONSchema(call.schema, JSON_SCHEMA_OPTIONS));
  return createHash("sha256").update(`${call.toolName}\n${schema}\n${call.system}\n${call.userContent}`).digest("hex").slice(0, 24);
}

/**
 * No recording exists for this request. Deliberately NOT an LlmOutputError: a missing cassette is a
 * harness fault (stale recordings after a prompt/schema change), never a model failure, so it must not
 * escalate as model_output_invalid and quietly pass an eval — it aborts the run.
 */
export class CassetteMissError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CassetteMissError";
  }
}

/**
 * The recording was made on a different model than the one configured for its step. A harness fault
 * like CassetteMissError (never an LlmOutputError): the recordings no longer evaluate the configured
 * model, so the run must stop and be re-recorded.
 */
export class CassetteModelMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CassetteModelMismatchError";
  }
}

const fileFor = (dir: string, call: StructuredCall) => join(dir, `${call.toolName}-${cassetteKey(call)}.json`);

export class ReplayLlmClient implements LlmClient {
  /** `configured`: the model configured for each step, by tool name. A step not listed fails closed. */
  constructor(
    private readonly dir: string,
    private readonly configured: Readonly<Record<string, string>>,
  ) {}

  async callStructured(call: StructuredCall): Promise<StructuredResult> {
    const file = fileFor(this.dir, call);
    if (!existsSync(file)) {
      throw new CassetteMissError(
        `demo mode: no recorded response for this ${call.toolName} request. The demo replays recorded model ` +
          `output for the bundled example emails only — set ANTHROPIC_API_KEY (or QUOTEAGENT_MODEL for another ` +
          `provider) to process new emails.`,
      );
    }
    const cassette = JSON.parse(readFileSync(file, "utf8")) as Cassette;
    const configured: string | undefined = this.configured[call.toolName];
    if (cassette.model !== configured) {
      throw new CassetteModelMismatchError(
        `${call.toolName}: cassettes recorded on ${cassette.model ?? "an unrecorded model"}, configured ${configured ?? "no model for this step"} ` +
          `— re-record (npm run eval:record)`,
      );
    }
    return { data: cassette.data, usage: cassette.usage, model: cassette.model };
  }
}

export class RecordingLlmClient implements LlmClient {
  constructor(
    private readonly live: LlmClient,
    private readonly dir: string,
  ) {}

  async callStructured(call: StructuredCall): Promise<StructuredResult> {
    const result = await this.live.callStructured(call);
    mkdirSync(this.dir, { recursive: true });
    const cassette: Cassette = {
      key: cassetteKey(call),
      toolName: call.toolName,
      recorded_at: new Date().toISOString(),
      model: result.model ?? call.model,
      data: result.data,
      usage: result.usage,
      request_excerpt: call.userContent.slice(0, 400),
    };
    writeFileSync(fileFor(this.dir, call), JSON.stringify(cassette, null, 2) + "\n");
    return result;
  }
}

import { z } from "zod";

/**
 * Converts a Zod schema to the portable subset of JSON Schema that strict structured-output modes
 * accept (Anthropic output_config.format, OpenAI strict json_schema):
 *   - every object is closed (additionalProperties: false); an open record (additionalProperties set
 *     to a schema) is NOT portable, so conversion throws rather than silently changing its meaning;
 *   - numeric/string/array constraints and regex patterns are removed — providers reject them —
 *     and are still enforced, because the caller re-validates the output with the original Zod schema.
 */

const STRIPPED_KEYWORDS = [
  "$schema",
  "default",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "uniqueItems",
  "propertyNames",
];

function strictify(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictify);
  if (!node || typeof node !== "object") return node;

  const ap = (node as Record<string, unknown>).additionalProperties;
  if (ap !== undefined && ap !== false && ap !== true) {
    throw new Error("open record (additionalProperties schema) is not portable to strict structured outputs — model it as a closed object or a list");
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (STRIPPED_KEYWORDS.includes(key)) continue;
    out[key] = strictify(value);
  }
  const isObject = out.type === "object" || (Array.isArray(out.type) && out.type.includes("object"));
  if (isObject) {
    out.properties = out.properties ?? {};
    out.additionalProperties = false;
    if (out.required === undefined) out.required = [];
  }
  return out;
}

/**
 * zod's native converter, configured as the AI SDK configures it: draft-07, every subschema inlined
 * (no $ref), and the schema's INPUT side — the model's output is what the schema then parses.
 * (zod 4 also emits ±MAX_SAFE_INTEGER bounds for .int(); they go with the other numeric bounds.)
 */
export const JSON_SCHEMA_OPTIONS = { target: "draft-7", io: "input", reused: "inline" } as const;

export function toStrictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, JSON_SCHEMA_OPTIONS);
  return strictify(raw) as Record<string, unknown>;
}

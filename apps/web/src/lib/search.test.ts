import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { debounce, fold, highlight, isSearchable, latestOnly, parseSearch, resultHref, SEARCH_MAX, searchWords, snippetWindow } from "./search.js";

const MIGRATION_0044 = readFileSync(join(__dirname, "../../../../supabase/migrations/0044_customers_search.sql"), "utf8");

describe("search — the query rule (the database's, mirrored so the box never asks for what cannot be found)", () => {
  it("the fold is the database's: lowercase, NFD, combining marks U+0300–U+036F removed", () => {
    expect(fold("São Paulo ZÜRICH Ærø")).toBe("sao paulo zurich ærø");
    expect(MIGRATION_0044).toContain("regexp_replace(normalize(lower(coalesce(p, '')), NFD), '[\\u0300-\\u036f]', '', 'g')");
  });
  it("words: folded, split on whitespace, at least 2 characters, duplicates dropped, the first 8", () => {
    expect(searchWords("  Rotterdam   JANE rotterdam a ")).toEqual(["rotterdam", "jane"]);
    expect(searchWords("a1 b2 c3 d4 e5 f6 g7 h8 i9 j10")).toHaveLength(8);
    expect(searchWords("")).toEqual([]);
  });
  it("searchable only with a run of 3 letters or digits (what the trigram index can use), and at most 120 characters", () => {
    expect(isSearchable("cns")).toBe(true);
    expect(isSearchable("São")).toBe(true);
    expect(isSearchable("100%sure")).toBe(true);
    expect(isSearchable("ab")).toBe(false);
    expect(isSearchable("%%%")).toBe(false);
    expect(isSearchable("a b c")).toBe(false);
    expect(isSearchable("x".repeat(SEARCH_MAX))).toBe(true);
    expect(isSearchable("x".repeat(SEARCH_MAX + 1))).toBe(false);
    expect(SEARCH_MAX).toBe(Number(/char_length\(p_query\) > (\d+)/.exec(MIGRATION_0044)?.[1]));
  });
});

const ID = "0c440000-0000-4000-8000-0000000000a1";
const KEY = "7f0da4d2d19e78ed57e07f9f61e86546";
const request = (over: Record<string, unknown> = {}) => ({
  type: "request", id: ID, title: "LCL Ningbo to Hamburg?", subtitle: "jane.doe@acme.example", snippet: '"Doe, Jane" <JANE.DOE@ACME.EXAMPLE>',
  field: "sender", at: "2026-11-27T12:00:00+00:00", status: "escalated", archived: false, lane: "Ningbo → DEHAM", mode: "LCL", total_minor: null, currency: null, ...over,
});

describe("search — the payload keeps exactly the keys the palette knows", () => {
  it("customers, requests and quotes; an unknown key never reaches the palette; a bad row is dropped", () => {
    const r = parseSearch({
      results: [
        { type: "customer", id: KEY, title: "Doe, Jane", subtitle: "jane.doe@acme.example", snippet: "Jane Doe <jane.doe@acme.example>", field: "sender", at: "2026-11-27T12:00:00+00:00", count: 3, body: "BODYCANARY" },
        request({ buy: 987654 }),
        request({ type: "quote", status: "awaiting_review", total_minor: "234000", currency: "EUR" }),
        request({ id: "not-a-uuid" }),
        request({ type: "customer" }),
        { type: "rate", id: ID },
      ],
    })!;
    expect(r.map((x) => x.type)).toEqual(["customer", "request", "quote"]);
    expect(JSON.stringify(r)).not.toMatch(/BODYCANARY|987654|body|buy/);
    expect(r[2]).toMatchObject({ total_minor: "234000", currency: "EUR" });
    expect(parseSearch({ results: "x" })).toBeNull();
    expect(parseSearch(null)).toBeNull();
  });
  it("a request result's subject may be missing; a quote must carry a readable total", () => {
    expect(parseSearch({ results: [request({ title: null })] })![0]!.title).toBeNull();
    expect(parseSearch({ results: [request({ type: "quote", total_minor: "1.5", currency: "EUR" })] })).toEqual([]);
  });
  it("each type opens where it lives: a customer's page, the inbox, the quotations, or the archive", () => {
    const [c, q, a] = parseSearch({
      results: [
        { type: "customer", id: KEY, title: "x", subtitle: "jane.doe@acme.example", snippet: null, field: "sender", at: "2026-11-27T12:00:00+00:00", count: 1 },
        request({ type: "quote", total_minor: "1", currency: "EUR" }),
        request({ archived: true }),
      ],
    })!;
    expect(resultHref(c!)).toBe(`/customers/${KEY}`);
    expect(resultHref(q!)).toBe(`/quotes?sel=${ID}`);
    expect(resultHref(a!)).toBe(`/archive?sel=${ID}`);
    expect(resultHref(parseSearch({ results: [request()] })![0]!)).toBe(`/inbox?sel=${ID}`);
  });
});

describe("search — highlighting: text only, the query's words verbatim (case and accents aside), never fuzzy", () => {
  const marked = (text: string, q: string) => highlight(text, q).filter((p) => p.hit).map((p) => p.text);
  it("marks each word where the text holds it exactly; the parts rebuild the text unchanged", () => {
    const parts = highlight("RFQ 2x40HC Shanghai - Rotterdam", "rotterdam shang");
    expect(parts.map((p) => p.text).join("")).toBe("RFQ 2x40HC Shanghai - Rotterdam");
    expect(marked("RFQ 2x40HC Shanghai - Rotterdam", "rotterdam shang")).toEqual(["Shang", "Rotterdam"]);
  });
  it("accents and case fold as the database folds them; the mark covers the original characters", () => {
    expect(marked("Anfrage São Paulo → Hamburg", "sao")).toEqual(["São"]);
    expect(marked("ZÜRICH", "zurich")).toEqual(["ZÜRICH"]);
  });
  it("never fuzzy: a near miss is not marked; a one-letter word is not a word", () => {
    expect(marked("Rotterdam", "roterdam")).toEqual([]);
    expect(marked("a b c", "a")).toEqual([]);
  });
  it("overlapping words merge into one mark; every occurrence is marked", () => {
    expect(marked("offXnow off_now off_now", "off_now off")).toEqual(["off", "off_now", "off_now"]);
    expect(marked("abcabc", "abc bca")).toEqual(["abcabc"]);
  });
  it("markup in the text stays text: the parts are strings, never HTML", () => {
    const parts = highlight('<img src=x onerror="alert(1)"> Rotterdam', "rotterdam");
    expect(parts[0]!.text).toBe('<img src=x onerror="alert(1)"> ');
    expect(parts.every((p) => typeof p.text === "string")).toBe(true);
  });
  it("astral characters are never split", () => {
    expect(highlight("😀 Hamburg 😀", "hamburg").map((p) => p.text)).toEqual(["😀 ", "Hamburg", " 😀"]);
  });
});

describe("search — the snippet window the palette shows", () => {
  it("a short snippet is shown whole", () => {
    expect(snippetWindow("RFQ 2x40HC Shanghai - Rotterdam", "rotterdam", 60)).toBe("RFQ 2x40HC Shanghai - Rotterdam");
  });
  it("a long one is cut around the first match, marked where it was cut, never splitting a character", () => {
    const t = "lorem ipsum ".repeat(10) + "Kaohsiung needle " + "dolor sit ".repeat(10);
    const w = snippetWindow(t, "kaohsiung", 60);
    expect(w.startsWith("…")).toBe(true);
    expect(w.endsWith("…")).toBe(true);
    expect(w).toContain("Kaohsiung");
    expect([...w].length).toBeLessThanOrEqual(62);
    expect(snippetWindow("😀".repeat(100), "zzz", 10)).toBe("😀".repeat(10) + "…");
  });
  it("keeps the database's own cut marks", () => {
    expect(snippetWindow("…ipsum Kaohsiung needle at the end", "kaohsiung", 60)).toBe("…ipsum Kaohsiung needle at the end");
  });
});

describe("search — typing: debounced, and only the latest answer is shown", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
  afterEach(() => vi.useRealTimers());

  it("calls once, with the last value, after the pause; cancel drops a pending call", () => {
    const seen: string[] = [];
    const d = debounce((q: string) => seen.push(q), 150);
    d.call("r");
    d.call("ro");
    vi.advanceTimersByTime(149);
    d.call("rot");
    vi.advanceTimersByTime(149);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["rot"]);
    d.call("rott");
    d.cancel();
    vi.advanceTimersByTime(500);
    expect(seen).toEqual(["rot"]);
  });

  it("an answer that arrives after a newer question is dropped", () => {
    const latest = latestOnly();
    const first = latest.next();
    const second = latest.next();
    expect(latest.isLatest(first)).toBe(false);
    expect(latest.isLatest(second)).toBe(true);
    latest.next();
    expect(latest.isLatest(second)).toBe(false);
  });
});

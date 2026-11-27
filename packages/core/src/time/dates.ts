import { z } from "zod";

/**
 * Calendar dates (YYYY-MM-DD) — validated as REAL dates (2026-02-31 is rejected, not normalised), and
 * compared as strings only after validation (lexical order = chronological order for this format).
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(s: unknown): s is string {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export const IsoDateSchema = z.string().refine(isIsoDate, "real calendar date (YYYY-MM-DD)");

export function dayNumber(iso: string): number {
  if (!isIsoDate(iso)) throw new Error(`not a calendar date: '${iso}'`);
  return Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
}

export function addDays(iso: string, days: number): string {
  return new Date((dayNumber(iso) + days) * 86_400_000).toISOString().slice(0, 10);
}

/** The ISO 8601 week of a date ("2026-W43"): weeks start on Monday, and a week belongs to the year of
 *  its Thursday (week 1 holds the year's first Thursday). Day 0 (1970-01-01) was a Thursday. */
export function isoWeek(iso: string): string {
  const day = dayNumber(iso);
  const thursday = day - (((day + 3) % 7) + 7) % 7 + 3;
  const year = new Date(thursday * 86_400_000).getUTCFullYear();
  const week = Math.floor((thursday - dayNumber(`${year}-01-01`)) / 7) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export const maxDate = (a: string, b: string): string => (a >= b ? a : b);
export const minDate = (a: string, b: string): string => (a <= b ? a : b);

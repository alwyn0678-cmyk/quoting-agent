import { describe, it, expect } from "vitest";
import { signInOutcome, isPlausibleEmail, SENT_COPY } from "./login.js";

describe("Stage 2 — the sign-in page never says whether an address has an account", () => {
  it("an unknown address (invite-only: 'signups not allowed') reads exactly like a known one — the same sent state", () => {
    expect(signInOutcome(null)).toBe("sent");
    expect(signInOutcome("Signups not allowed for otp")).toBe("sent");
  });

  it("per-address and email rate limits read as sent too (only an existing account can be limited — saying so would tell)", () => {
    expect(signInOutcome("For security purposes, you can only request this after 41 seconds.")).toBe("sent");
    expect(signInOutcome("Email rate limit exceeded")).toBe("sent");
  });

  it("the sent copy is conditional and honest for every one of those cases: a link if there is an account, limits named", () => {
    expect(SENT_COPY.lead).toBe("If this address has an account, a sign-in link is on its way.");
    expect(SENT_COPY.hint).toMatch(/at most once a minute/i);
    expect(SENT_COPY.hint).toMatch(/try again in a few minutes/i);
    expect(`${SENT_COPY.lead} ${SENT_COPY.hint}`).not.toMatch(/no account|not found|invit/i);
  });

  it("a failure that does not depend on the address (network, server) is an honest error, without the server's text", () => {
    expect(signInOutcome("Database error saving new user")).toEqual({ error: "The sign-in link could not be sent. Try again in a moment." });
    expect(signInOutcome("Failed to fetch")).toEqual({ error: "The sign-in link could not be sent. Try again in a moment." });
  });

  it("checks an address's shape before sending (the server decides whether it exists)", () => {
    expect(isPlausibleEmail("reviewer@quoteagent.local")).toBe(true);
    expect(isPlausibleEmail(" a@b.example ")).toBe(true);
    for (const bad of ["", "a", "a@", "@b.example", "a b@c.example", "a@b"]) expect(isPlausibleEmail(bad)).toBe(false);
  });
});

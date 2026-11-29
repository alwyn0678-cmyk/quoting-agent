import { describe, it, expect } from "vitest";
import { describeSignInError, isPlausibleEmail } from "./login.js";

describe("Stage 2 — the sign-in page's words", () => {
  it("an address with no account (invite-only) says to ask the owner — never that an email was sent", () => {
    expect(describeSignInError("Signups not allowed for otp")).toMatch(/no account.*owner/i);
  });

  it("the rate limit asks to wait, keeping the server's own seconds", () => {
    expect(describeSignInError("For security purposes, you can only request this after 41 seconds.")).toBe("Too many requests — wait 41 seconds, then send the link again.");
    expect(describeSignInError("Email rate limit exceeded")).toMatch(/too many sign-in emails/i);
  });

  it("anything else reads as a plain failure, without the server's text", () => {
    expect(describeSignInError("Database error saving new user")).toBe("The sign-in link could not be sent. Try again in a moment.");
    expect(describeSignInError("")).toBe("The sign-in link could not be sent. Try again in a moment.");
  });

  it("checks an address's shape before sending (the server decides whether it exists)", () => {
    expect(isPlausibleEmail("reviewer@quoteagent.local")).toBe(true);
    expect(isPlausibleEmail(" a@b.example ")).toBe(true);
    for (const bad of ["", "a", "a@", "@b.co", "a b@c.example", "a@b"]) expect(isPlausibleEmail(bad)).toBe(false);
  });
});

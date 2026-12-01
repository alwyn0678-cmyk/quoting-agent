"use client";

import { use, useRef, useState, type FormEvent } from "react";
import { createSupabaseBrowserClient } from "../../lib/supabase/client";
import { isPlausibleEmail, SENT_COPY, signInOutcome } from "../../src/lib/login";
import { Icon, Logo } from "../components/Icon";

/**
 * Sign-in by magic link (invite-only: never creates an account). Three states: the form, "check your email" — the same
 * for every address, so the page never tells whether one has an account (src/lib/login.ts) — and an error that does
 * not depend on the address, including the expired / used link the auth callback sends back here (?error=…). Every
 * claim on the brand panel is how the product works, not a figure.
 */
export default function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string | string[] }> }) {
  const params = use(searchParams);
  const failure = Array.isArray(params.error) ? params.error[0] : params.error;
  const linkFailed = failure != null;
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function send(to: string) {
    setStatus("sending");
    setError(null);
    const supabase = createSupabaseBrowserClient();
    const { error: e } = await supabase.auth.signInWithOtp({
      email: to,
      // Invite-only: never create an account from the login form. Users are provisioned with a tenant profile by an
      // admin; an unknown address gets an error instead of a dangling account.
      options: { emailRedirectTo: `${window.location.origin}/auth/callback`, shouldCreateUser: false },
    });
    const outcome = signInOutcome(e ? e.message : null);
    if (outcome === "sent") {
      setStatus("sent");
    } else {
      setStatus("idle");
      setError(outcome.error);
    }
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!isPlausibleEmail(email)) {
      setError("Enter your work email address, like you@company.com.");
      input.current?.focus();
      return;
    }
    void send(email.trim());
  }

  return (
    <div className="lg">
      <aside className="lg-brand" aria-label="QuoteAgent">
        <div className="lg-mark">
          <Logo size={30} />
          <span>QuoteAgent</span>
        </div>
        <div className="lg-pitch">
          <h2 className="lg-title">Quotes priced from your own rates, sent when you say so.</h2>
          <ul>
            <li>
              <Icon name="sheet" size={16} />
              <span>
                <b>Your rates, your prices.</b> Code computes every price from your own rate data — the model never states a number.
              </span>
            </li>
            <li>
              <Icon name="send" size={16} />
              <span>
                <b>Nothing leaves without you.</b> A reply is sent only after a reviewer approves exactly what goes out.
              </span>
            </li>
            <li>
              <Icon name="lock" size={16} />
              <span>
                <b>Buy rates stay in the database.</b> The dashboard shows changes as Δ% and the sheet cell, never an amount.
              </span>
            </li>
          </ul>
        </div>
        <p className="lg-foot">Reviewer dashboard</p>
      </aside>

      <main className="lg-main">
        <div className="lg-card">
          <div className="lg-mark sm">
            <Logo size={26} />
            <span>QuoteAgent</span>
          </div>
          {status === "sent" ? (
            <div className="lg-sent" role="status">
              <span className="lg-ic" aria-hidden>
                <Icon name="mail" size={22} />
              </span>
              <h1>Check your email</h1>
              <p>{SENT_COPY.lead}</p>
              <p className="lg-to">
                <b>{email.trim()}</b> · open the link on this device; it works once.
              </p>
              <p className="lg-hint">{SENT_COPY.hint}</p>
              {error ? (
                <p className="lg-err" role="alert">
                  <Icon name="alert" size={14} />
                  {error}
                </p>
              ) : null}
              <div className="lg-acts">
                <button type="button" className="btn" onClick={() => void send(email.trim())}>
                  <Icon name="refresh" size={14} />
                  Send again
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => {
                    setStatus("idle");
                    setError(null);
                    setTimeout(() => input.current?.focus(), 0);
                  }}
                >
                  Use a different email
                </button>
              </div>
            </div>
          ) : (
            <>
              <h1>Sign in</h1>
              <p className="lg-lead">We email you a one-time sign-in link. There is no password to remember.</p>
              {linkFailed && !error ? (
                <p className="lg-err" role="alert">
                  <Icon name="alert" size={14} />
                  {failure === "invite"
                    ? "That invitation link expired or was already used. Ask your company's owner to resend the invitation."
                    : "That sign-in link expired or was already used. Send yourself a new one."}
                </p>
              ) : null}
              <form onSubmit={onSubmit} noValidate>
                <label htmlFor="email">Work email</label>
                <input
                  ref={input}
                  id="email"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  placeholder="you@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={status === "sending"}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? "lg-error" : "lg-note"}
                  autoFocus
                />
                {error ? (
                  <p className="lg-err" id="lg-error" role="alert">
                    <Icon name="alert" size={14} />
                    {error}
                  </p>
                ) : null}
                <button type="submit" className="lg-go" disabled={status === "sending"}>
                  {status === "sending" ? "Sending…" : "Email me a magic link"}
                  {status === "sending" ? null : <Icon name="right" size={15} />}
                </button>
              </form>
              <p className="lg-note" id="lg-note">
                Sign-in is by invitation: only addresses your company&apos;s owner added can sign in.
              </p>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

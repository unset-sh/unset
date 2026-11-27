// What the session routes call: the Unset session over Better Auth, implemented by src/adapters/auth/index.ts
// `createSessions`. No Elysia here: the controller (./index.ts) turns each outcome into an HTTP answer.
import type { Did } from "../../domains/identity/index.ts";

export const START_FAILURES = [
  "handle_unverified",
  "handle_not_found",
  "identity_unavailable",
  "pds_unreachable",
  "failed",
] as const;
export const COMPLETE_FAILURES = [
  "consent_denied",
  "expired",
  "state_mismatch",
  "account_mismatch",
  "pds_unreachable",
  "failed",
  "scope_missing",
] as const;
export type StartFailure = (typeof START_FAILURES)[number];
export type CompleteFailure = (typeof COMPLETE_FAILURES)[number];

/** One of the member's signed-in browsers, as their Devices settings list it. Its token never leaves backend. */
export type SessionSummary = {
  readonly id: string;
  /** The browser this request came from. */
  readonly current: boolean;
  /** The browser's own description of itself at sign-in, when it gave one; web turns it into a label. */
  readonly userAgent?: string;
  readonly createdAt: Date;
  /** When it was last renewed: Better Auth renews a session on its first use each day, so this is within a day. */
  readonly lastActiveAt: Date;
};

export type SessionsPort = {
  start(handle: string, nonce: string): Promise<{ ok: true; url: string } | { ok: false; reason: StartFailure }>;
  /** `userAgent`: the member's browser, as web passes it on, kept with the session so Devices can name it. */
  complete(
    query: string,
    nonce: string,
    userAgent: string | undefined,
  ): Promise<{ ok: true; sessionToken: string; expiresAt: Date } | { ok: false; reason: CompleteFailure }>;
  current(headers: Headers): Promise<{ readonly did: Did; readonly expiresAt: Date } | null>;
  signOut(headers: Headers): Promise<"ok" | "no_session" | "failed">;
  /**
   * The member's signed-in browsers, newest first. `sign_in_again`: the session started more than a day ago (Better
   * Auth's `freshAge`, which its session list requires).
   */
  list(
    headers: Headers,
  ): Promise<{ ok: true; sessions: SessionSummary[] } | { ok: false; reason: "no_session" | "sign_in_again" }>;
  /**
   * Signs out another of the member's browsers. `current`: this browser, which signs out instead, so the AT Protocol
   * grant ends with the account's last session. `not_found`: no live session of this member has that id.
   */
  end(headers: Headers, id: string): Promise<"ok" | "no_session" | "sign_in_again" | "current" | "not_found">;
};

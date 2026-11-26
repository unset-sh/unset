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

export type SessionsPort = {
  start(handle: string, nonce: string): Promise<{ ok: true; url: string } | { ok: false; reason: StartFailure }>;
  complete(
    query: string,
    nonce: string,
  ): Promise<{ ok: true; sessionToken: string } | { ok: false; reason: CompleteFailure }>;
  current(headers: Headers): Promise<{ readonly did: Did; readonly expiresAt: Date } | null>;
  signOut(headers: Headers): Promise<"ok" | "no_session" | "failed">;
};

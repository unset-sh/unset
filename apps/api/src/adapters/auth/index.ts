// The Unset session as the internal API uses it: calls over Better Auth (better-auth.ts) and its `atproto` plugin;
// the member's passkeys are in passkeys.ts.
// No Better Auth type leaves this folder.
import { APIError } from "better-auth/api";
import { type Did, parseDid } from "../../domains/identity/index.ts";
import type { SessionSummary } from "../../modules/session/service.ts";
import type { StartResult } from "../atproto/oauth/grant.ts";
import type { CompleteResult } from "./atproto-plugin.ts";
import type { Auth } from "./better-auth.ts";

export { createAuth, TELEMETRY_VARIABLES, telemetryVariablesSet } from "./better-auth.ts";
export { createAuthDatabase } from "./database.ts";
export { createAccounts } from "./accounts.ts";
export { createPasskeys } from "./passkeys.ts";
export { createSessionSweep } from "./session-sweep.ts";

export type SignOutOutcome = "ok" | "no_session" | "failed";

/** This browser, for the notification inbox. The user id and session id stay inside the API. */
export type SessionViewer = {
  readonly userId: string;
  readonly sessionId: string;
  readonly sessionCreatedAt: Date;
  readonly did: Did;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type Sessions = {
  start(handle: string, nonce: string): Promise<StartResult>;
  complete(query: string, nonce: string, userAgent: string | undefined): Promise<CompleteResult>;
  /** The caller's session, from its `Authorization: Bearer` token; null when there is none or it ended. */
  current(headers: Headers): Promise<{ readonly did: Did; readonly expiresAt: Date } | null>;
  /** The same session, with the ids the inbox stores against. Null when there is none or it ended. */
  viewer(headers: Headers): Promise<SessionViewer | null>;
  signOut(headers: Headers): Promise<SignOutOutcome>;
  list(
    headers: Headers,
  ): Promise<{ ok: true; sessions: SessionSummary[] } | { ok: false; reason: "no_session" | "sign_in_again" }>;
  end(headers: Headers, id: string): Promise<"ok" | "no_session" | "sign_in_again" | "current" | "not_found">;
};

const unauthorized = (error: unknown): boolean => error instanceof APIError && error.status === "UNAUTHORIZED";
const notFresh = (error: unknown): boolean =>
  error instanceof APIError && (error.body as { code?: unknown } | undefined)?.code === "SESSION_NOT_FRESH";

/** The longest browser description kept: a real one is a few hundred characters at most. */
export const USER_AGENT_MAX = 512;

function viewerOf(found: NonNullable<Awaited<ReturnType<Auth["api"]["getSession"]>>>): SessionViewer | null {
  const did = parseDid(found.session.did);
  const userId = found.user.id.toLowerCase();
  const sessionId = found.session.id.toLowerCase();
  const created = found.session.createdAt;
  const sessionCreatedAt = created instanceof Date ? created : new Date(created);
  if (did === null || !UUID.test(userId) || !UUID.test(sessionId) || Number.isNaN(sessionCreatedAt.getTime())) {
    return null;
  }
  return { userId, sessionId, sessionCreatedAt, did };
}

export function createSessions(auth: Auth): Sessions {
  const get = (headers: Headers) => auth.api.getSession({ headers, query: { disableCookieCache: true } });
  return {
    start: (handle, nonce) => auth.api.atprotoSignIn({ body: { handle, nonce } }),
    // Better Auth keeps the request's User-Agent with the session it creates (better-auth 1.7.25
    // dist/db/internal-adapter.mjs `createSession`), so the browser's, as web passes it on, goes in as that header.
    // No other header goes with it: the call stays a server call with no origin to check.
    complete: (query, nonce, userAgent) =>
      auth.api.atprotoCallback({
        body: { query, nonce },
        ...(userAgent ? { headers: new Headers({ "user-agent": userAgent.slice(0, USER_AGENT_MAX) }) } : {}),
      }),
    async current(headers) {
      const found = await get(headers);
      const did = found === null ? null : parseDid(found.session.did);
      return did === null || found === null ? null : { did, expiresAt: new Date(found.session.expiresAt) };
    },
    async viewer(headers) {
      const found = await get(headers);
      return found === null ? null : viewerOf(found);
    },
    async signOut(headers) {
      try {
        const result = await auth.api.atprotoSignOut({ headers });
        return result.ok ? "ok" : "failed";
      } catch (error) {
        if (unauthorized(error)) return "no_session";
        throw error;
      }
    },

    // Better Auth's own `listSessions`, which answers only the caller's live sessions and asks for a fresh one
    // (better-auth 1.7.25 dist/api/routes/session.mjs). Its rows carry each token; none leaves this file.
    async list(headers) {
      const me = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
      if (me === null) return { ok: false, reason: "no_session" };
      try {
        const rows = await auth.api.listSessions({ headers });
        const sessions = rows
          .map((row): SessionSummary => ({
            id: row.id,
            current: row.id === me.session.id,
            ...(row.userAgent ? { userAgent: row.userAgent } : {}),
            createdAt: new Date(row.createdAt),
            lastActiveAt: new Date(row.updatedAt),
          }))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return { ok: true, sessions };
      } catch (error) {
        if (notFresh(error)) return { ok: false, reason: "sign_in_again" };
        if (unauthorized(error)) return { ok: false, reason: "no_session" };
        throw error;
      }
    },

    // The session is found in the caller's own list, so only theirs can be named, then ended with Better Auth's
    // `revokeSession`, which checks the owner again. This browser's own is refused: signing out ends it, and revokes
    // the AT Protocol grant when it is the account's last (atproto-plugin.ts `atprotoSignOut`). Another browser's is
    // never the last, since this one stays, so the grant stays too.
    async end(headers, id) {
      const me = await auth.api.getSession({ headers, query: { disableCookieCache: true } });
      if (me === null) return "no_session";
      if (id === me.session.id) return "current";
      try {
        const target = (await auth.api.listSessions({ headers })).find((row) => row.id === id);
        if (target === undefined) return "not_found";
        await auth.api.revokeSession({ headers, body: { token: target.token } });
        return "ok";
      } catch (error) {
        if (notFresh(error)) return "sign_in_again";
        if (unauthorized(error)) return "no_session";
        throw error;
      }
    },
  };
}

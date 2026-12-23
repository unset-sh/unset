// The Unset session as the internal API uses it: calls over Better Auth (better-auth.ts) and its `atproto` plugin;
// the member's passkeys are in passkeys.ts.
// No Better Auth type leaves this folder.
import { APIError } from "better-auth/api";
import {
  createEmailConfirmation,
  type EmailAnswer,
  type EmailCheck,
  type EmailMember,
} from "../../shared/identity/email.ts";
import { deviceLabel, storedDevice } from "../../utils/device-label.ts";
import { askedBy, type Did, parseDid } from "../../shared/identity/index.ts";
import { BROWSER_NONCE_HEADER, type SessionSummary } from "../../modules/session/contracts.ts";
import type { Logger } from "../../shared/log/index.ts";
import { StoreError } from "../../shared/store-error.ts";
import { BROWSER_NONCE, type StartResult } from "../atproto/oauth/grant.ts";
import type { CompleteResult } from "./atproto-plugin.ts";
import { asCaller, type Auth, readSession } from "./better-auth.ts";

export { createAuth, TELEMETRY_VARIABLES, telemetryVariablesSet } from "./better-auth.ts";
export { createAuthDatabase } from "./database.ts";
export { createAccounts } from "./accounts.ts";
export { createAgents, disconnectAllAgents } from "./agents.ts";
export { createAgentTokenSweep } from "./agent-token-sweep.ts";
export { createCodeAttempts } from "./code-attempts.ts";
export { createConfirmations, type FactorChanges } from "./confirmations.ts";
export { createDeletionRequests } from "./deletion-requests.ts";
export { createFactorNotices } from "./factor-notices.ts";
export { createPasskeys } from "./passkeys.ts";
export { createSessionSweep } from "./session-sweep.ts";
export {
  createAccountlessSweep,
  createErasureRetry,
  createSessionsEnd,
  createSignUpSweep,
  createUserErasure,
} from "./user-erasure.ts";

export type SignOutOutcome = "ok" | "no_session" | "failed";

export type OthersEnded = { readonly ended: readonly string[] };

/** This browser, for the notification inbox. The user id and session id stay inside the API. */
export type SessionViewer = {
  readonly userId: string;
  readonly sessionId: string;
  readonly sessionCreatedAt: Date;
  readonly did: Did;
};

/** The versions (dates) of the terms and the privacy notice a member agreed to. */
export type LegalVersions = { readonly terms: string; readonly privacy: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type Sessions = {
  start(handle: string, nonce: string, held?: string): Promise<StartResult>;
  create(nonce: string): Promise<StartResult>;
  /** Ends the sign-ins the browser with this nonce has open; `held`: the session it signs out of. */
  endSignIns(nonce: string, held?: string): Promise<void>;
  /** A new grant for the signed-in caller, whose session stays (atproto-plugin.ts `atprotoReconnect`). */
  reconnect(headers: Headers, nonce: string): Promise<StartResult | "no_session">;
  complete(
    query: string,
    nonce: string | undefined,
    userAgent: string | undefined,
    address: string | undefined,
    held?: string,
  ): Promise<CompleteResult>;
  /** The caller's session, from its `Authorization: Bearer` token; null when there is none or it ended. */
  current(headers: Headers): Promise<{ readonly did: Did; readonly expiresAt: Date } | null>;
  /**
   * The session a sign-in just made, for the API's own look at it: whose it is and what they agreed to (as `legal`). No
   * use of the session, which the browser has yet to get: only a request of the browser's own says that it arrived. Null
   * when it ended.
   */
  made(token: string): Promise<{ readonly viewer: SessionViewer; readonly legal: LegalVersions | null } | null>;
  /** The same session as `current`, with the ids the inbox stores against. Null when there is none or it ended. */
  viewer(headers: Headers): Promise<SessionViewer | null>;
  /**
   * Whether the caller's email is confirmed: the cached answer, or their PDS's when it is stale or `fresh` is set
   * (shared/identity/email.ts). Null when there is no session.
   */
  email(headers: Headers, fresh: boolean): Promise<EmailCheck | null>;
  /** The versions of the terms and privacy notice the caller last agreed to, or null; undefined when no session. */
  legal(headers: Headers): Promise<LegalVersions | null | undefined>;
  /** Records that the caller agreed to these versions now; false when there is no session. */
  acceptLegal(headers: Headers, versions: LegalVersions): Promise<boolean>;
  signOut(headers: Headers): Promise<SignOutOutcome>;
  list(
    headers: Headers,
  ): Promise<{ ok: true; sessions: SessionSummary[] } | { ok: false; reason: "no_session" | "sign_in_again" }>;
  end(headers: Headers, id: string): Promise<"ok" | "no_session" | "sign_in_again" | "current" | "not_found">;
  endOthers(headers: Headers): Promise<OthersEnded | "no_session">;
};

const unauthorized = (error: unknown): boolean => error instanceof APIError && error.status === "UNAUTHORIZED";
const notFresh = (error: unknown): boolean =>
  error instanceof APIError && (error.body as { code?: unknown } | undefined)?.code === "SESSION_NOT_FRESH";

/** The longest browser description kept: a real one is a few hundred characters at most. */
export const USER_AGENT_MAX = 512;

function viewerOf(found: NonNullable<Awaited<ReturnType<typeof readSession>>>): SessionViewer | null {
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

function agreedBy(found: NonNullable<Awaited<ReturnType<typeof readSession>>>): LegalVersions | null {
  const { legalTerms: terms, legalPrivacy: privacy } = found.user;
  return typeof terms === "string" && typeof privacy === "string" ? { terms, privacy } : null;
}

/** The member and their cached email answer from a session read; null when the ids do not hold their shape. */
function emailMemberOf(found: NonNullable<Awaited<ReturnType<typeof readSession>>>): EmailMember | null {
  const viewer = viewerOf(found);
  if (viewer === null) return null;
  const { emailVerified, emailCheckedAt } = found.user;
  const checkedAt = emailCheckedAt === null || emailCheckedAt === undefined ? null : new Date(emailCheckedAt);
  if (checkedAt !== null && Number.isNaN(checkedAt.getTime())) return null;
  return { userId: viewer.userId, did: viewer.did, cache: { confirmed: emailVerified === true, checkedAt } };
}

export type SessionsOptions = {
  /** Asks the member's PDS whether their email is confirmed (libs/atproto/pds/email-check.ts). */
  readonly askEmail: (did: Did) => Promise<EmailAnswer>;
  readonly disconnectAgents: (userId: string) => Promise<void>;
  /** Runs `work` in the DID's turn for an erasure (erased-members.ts), so agreeing never races the retry's erasure. */
  readonly serializeErasure: <T>(did: Did, work: () => Promise<T>) => Promise<T>;
  readonly log: Logger;
};

export function createSessions(auth: Auth, options: SessionsOptions): Sessions {
  // One session read per request: the authz macro's `current` and a route's own `email` share it, keyed by the
  // request's Headers object. Each asks the database, so a session ended elsewhere is seen on the next request.
  const reads = new WeakMap<Headers, ReturnType<typeof readSession>>();
  /**
   * The session a browser's request brings. The first use that names the browser marks it as arrived and ends what else
   * this browser has open, or finds that it is over itself (sign-in-attempts.ts `arrive`). One that names none, or by
   * text that is no nonce, settles nothing: web sends the nonce when it asks who is there, before any page.
   */
  const used = async (headers: Headers) => {
    const found = await readSession(auth, headers);
    if (found === null || found.session.arrived) return found;
    const nonce = headers.get(BROWSER_NONCE_HEADER);
    if (nonce === null || !BROWSER_NONCE.test(nonce)) return found;
    const lives = await auth.api
      .atprotoArrived({ body: { session: found.session.id, nonce } })
      .catch((cause: unknown) => Promise.reject(new StoreError("store.unavailable", { cause })));
    return lives ? found : null;
  };
  const get = async (headers: Headers) => {
    const read = reads.get(headers) ?? used(headers);
    reads.set(headers, read);
    const found = await read;
    const viewer = found === null ? null : viewerOf(found);
    if (viewer !== null) askedBy({ did: viewer.did, userId: viewer.userId });
    return found;
  };
  const confirmation = createEmailConfirmation({
    ask: options.askEmail,
    // Better Auth's own user write, on the row it already holds; `emailCheckedAt` is its additional field (better-auth.ts).
    save: async (userId, answer) => {
      const context = await auth.$context;
      await context.internalAdapter.updateUser(
        userId,
        answer === null
          ? { emailVerified: false, emailCheckedAt: null }
          : { emailVerified: answer.confirmed, emailCheckedAt: answer.checkedAt },
      );
    },
    saveFailed: () => options.log.warn("email.save_failed", {}),
  });
  const email = async (headers: Headers, fresh: boolean) => emailOf(await get(headers), fresh);
  async function emailOf(found: Awaited<ReturnType<typeof readSession>>, fresh: boolean): Promise<EmailCheck | null> {
    if (found === null) return null;
    const member = emailMemberOf(found);
    return member === null ? null : confirmation.check(member, fresh);
  }
  async function legal(headers: Headers): Promise<LegalVersions | null | undefined> {
    const found = await get(headers);
    return found === null ? undefined : agreedBy(found);
  }
  /** The session of `token` as it is, with nothing marked: `get` is for what a browser sends. */
  const lookAt = (token: string) => readSession(auth, new Headers({ authorization: `Bearer ${token}` }));
  async function acceptLegal(headers: Headers, versions: LegalVersions): Promise<boolean> {
    const found = await get(headers);
    const did = found === null ? null : parseDid(found.session.did);
    if (found === null || did === null) return false;
    const context = await auth.$context;
    // An abandoned sign-up's retry rechecks the agreement and erases in the same turn: agreeing first keeps the
    // account, and an account erased first has no user left to agree, for which the write answers null.
    return options.serializeErasure(did, async () => {
      // Better Auth's own user write, as the email answer's above; the three are additional fields (better-auth.ts).
      const agreed: unknown = await context.internalAdapter.updateUser(found.user.id, {
        legalTerms: versions.terms,
        legalPrivacy: versions.privacy,
        legalAcceptedAt: new Date(),
      });
      return agreed !== null;
    });
  }
  return {
    legal,
    acceptLegal,
    start: (handle, nonce, held) =>
      auth.api.atprotoSignIn({ body: { handle, nonce, ...(held === undefined ? {} : { held }) } }),
    create: (nonce) => auth.api.atprotoSignUp({ body: { nonce } }),
    endSignIns: (nonce, held) =>
      auth.api.atprotoEndSignIns({ body: { nonce, ...(held === undefined ? {} : { held }) } }),
    async reconnect(headers, nonce) {
      try {
        return await asCaller(auth, headers, () => auth.api.atprotoReconnect({ headers, body: { nonce } }));
      } catch (error) {
        if (unauthorized(error)) return "no_session";
        throw error;
      }
    },
    // The session keeps the browser's name, never its whole User-Agent, and the address web saw it sign in from. No
    // header goes with the call: it stays a server call with no origin to check.
    async complete(query, nonce, userAgent, address, held) {
      const device = deviceLabel(userAgent === undefined || userAgent.length > USER_AGENT_MAX ? undefined : userAgent);
      const result = await auth.api.atprotoCallback({
        body: {
          query,
          ...(nonce === undefined ? {} : { nonce }),
          device,
          ...(address === undefined ? {} : { address }),
          ...(held === undefined ? {} : { held }),
        },
      });
      if (!result.ok) return result;
      // A new grant may hold `account:email` where the last did not, so a sign-in always asks afresh. The sign-in has
      // already succeeded: a failure here leaves the answer to the next session read.
      try {
        await emailOf(await lookAt(result.sessionToken), true);
      } catch {
        options.log.warn("email.check_failed", { reason: "sign_in" });
      }
      return result;
    },
    async current(headers) {
      const found = await get(headers);
      const did = found === null ? null : parseDid(found.session.did);
      return did === null || found === null ? null : { did, expiresAt: new Date(found.session.expiresAt) };
    },
    async made(token) {
      const found = await lookAt(token);
      const viewer = found === null ? null : viewerOf(found);
      if (found === null || viewer === null) return null;
      askedBy({ did: viewer.did, userId: viewer.userId });
      return { viewer, legal: agreedBy(found) };
    },
    async viewer(headers) {
      const found = await get(headers);
      return found === null ? null : viewerOf(found);
    },
    email,
    async signOut(headers) {
      try {
        const result = await asCaller(auth, headers, () => auth.api.atprotoSignOut({ headers }));
        return result.ok ? "ok" : "failed";
      } catch (error) {
        if (unauthorized(error)) return "no_session";
        throw error;
      }
    },

    // Better Auth's `listSessions` answers only the caller's live sessions and asks for a fresh one. Its rows carry
    // each token; none leaves this file.
    async list(headers) {
      const me = await readSession(auth, headers);
      if (me === null) return { ok: false, reason: "no_session" };
      try {
        const rows = await asCaller(auth, headers, () => auth.api.listSessions({ headers }));
        const sessions = rows
          .map((row): SessionSummary => ({
            id: row.id,
            current: row.id === me.session.id,
            label: storedDevice(row.userAgent),
            createdAt: new Date(row.createdAt),
            lastActiveAt: new Date(row.updatedAt),
            address:
              row.ipAddress === null || row.ipAddress === undefined || row.ipAddress === "" ? null : row.ipAddress,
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
      const me = await readSession(auth, headers);
      if (me === null) return "no_session";
      if (id === me.session.id) return "current";
      try {
        const target = (await asCaller(auth, headers, () => auth.api.listSessions({ headers }))).find(
          (row) => row.id === id,
        );
        if (target === undefined) return "not_found";
        await asCaller(auth, headers, () => auth.api.revokeSession({ headers, body: { token: target.token } }));
        return "ok";
      } catch (error) {
        if (notFresh(error)) return "sign_in_again";
        if (unauthorized(error)) return "no_session";
        throw error;
      }
    },

    async endOthers(headers) {
      const me = await readSession(auth, headers);
      if (me === null) return "no_session";
      const context = await auth.$context;
      const ended = (await context.internalAdapter.listSessions(me.user.id))
        .filter((row) => row.id !== me.session.id && new Date(row.expiresAt).getTime() > Date.now())
        .map((row) => row.id);
      await options.disconnectAgents(me.user.id);
      try {
        await asCaller(auth, headers, () => auth.api.revokeOtherSessions({ headers }));
      } catch (error) {
        if (unauthorized(error)) return "no_session";
        throw error;
      }
      return { ended };
    },
  };
}

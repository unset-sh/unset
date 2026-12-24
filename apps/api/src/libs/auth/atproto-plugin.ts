// The Unset-owned Better Auth plugin `atproto`. Better Auth owns the Unset session; AT Protocol OAuth stays in the
// OAuth client (src/libs/atproto/oauth/), which this plugin reaches only through the `Grant` port. Every endpoint
// is server-only: it is called through `auth.api.*` by the internal API and has no URL.
//
// TOTP is a step-up method only (confirmations.ts), never a sign-in factor: the two-factor plugin gates only the
// email, username and phone-number sign-in paths, not a session made here.
import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { AuthContext, BetterAuthPlugin, StandardSchemaV1 } from "better-auth";
import { createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { makeSignature } from "better-auth/crypto";
import { type Did, MAX_ACCOUNT_NAME, parseDid } from "../../shared/identity/index.ts";
import { type Logger, warnOf } from "../../shared/log/index.ts";
import { NO_BROWSER_NONCE } from "../../modules/session/contracts.ts";
import type { Arrival, SignInAttempts } from "./sign-in-attempts.ts";
import {
  type Admitted,
  type Asked,
  BROWSER_NONCE,
  browserKey,
  type Entry,
  type EntryRefused,
  type FinishFailure,
  type Grant,
  type StartResult,
} from "../atproto/oauth/grant.ts";

export const PROVIDER_ID = "atproto";
/** The longest callback query web relays. */
const QUERY_MAX = 4096;

/**
 * Better Auth's `user.email` is required and unique, so it holds a fixed address derived from the DID under the
 * reserved `.invalid` domain (RFC 2606): it never receives mail and is never used to match or contact anyone. A hash,
 * so the value is not the DID in disguise. Migration 0007 refuses any other shape.
 */
export const placeholderEmail = (did: Did): string => `${createHash("sha256").update(did).digest("hex")}@did.invalid`;

/**
 * The session token web keeps: Better Auth's token and its HMAC under BETTER_AUTH_SECRET, `<token>.<signature>`, the
 * value Better Auth's own session cookie carries. The bearer plugin accepts only this form (better-auth.ts), so a copy
 * of the `auth.session` table is not a credential without the secret.
 */
const signedToken = async (token: string, secret: string): Promise<string> =>
  `${token}.${await makeSignature(token, secret)}`;

/** The token in a value `signedToken` made with this secret, or null for any other. */
async function tokenIn(value: string, secret: string): Promise<string | null> {
  const token = value.slice(0, Math.max(value.lastIndexOf("."), 0));
  if (token === "") return null;
  const [given, own] = [Buffer.from(value), Buffer.from(await signedToken(token, secret))];
  return given.length === own.length && timingSafeEqual(given, own) ? token : null;
}

export type CompleteResult =
  | {
      readonly ok: true;
      readonly sessionToken: string;
      readonly expiresAt: Date;
      /** The session the browser already had, whose member reconnected; false for a new one. */
      readonly reconnected: boolean;
    }
  | { readonly ok: false; readonly reason: FinishFailure };
export type SignOutResult = { readonly ok: true } | { readonly ok: false; readonly reason: "failed" };

/**
 * A body of one non-empty string field of at most `max` characters and the browser's nonce (BROWSER_NONCE), as a
 * Standard Schema so the plugin needs no schema library. The internal API's TypeBox schemas check the same bounds first.
 */
function withNonce<K extends string>(key: K, max: number): StandardSchemaV1<Record<K | "nonce", string>> {
  return {
    "~standard": {
      version: 1,
      vendor: "unset",
      validate(value) {
        const body = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
        const [field, nonce] = [body[key], body.nonce];
        if (typeof field !== "string" || field.length === 0 || field.length > max) {
          return { issues: [{ message: `${key}: a string of 1 to ${max} characters` }] };
        }
        if (typeof nonce !== "string" || !BROWSER_NONCE.test(nonce)) {
          return { issues: [{ message: "nonce: 32 bytes of base64url" }] };
        }
        return { value: { [key]: field, nonce } as Record<K | "nonce", string> };
      },
    },
  };
}

/** The longest browser name a session keeps (utils/device-label.ts). */
const DEVICE_MAX = 100;

type CallbackBody = { query: string; nonce?: string; device?: string; address?: string; held?: string };
/** The longest session token looked at; a real one is under 100 characters. */
const HELD_MAX = 512;
/** What is wrong with the session token a browser says it holds. */
const heldIssue = (held: unknown): string | undefined =>
  held === undefined || (typeof held === "string" && held.length <= HELD_MAX)
    ? undefined
    : `held: at most ${HELD_MAX} characters`;

/** `withNonce("handle")`, and the session token the browser already holds. */
const signInBody: StandardSchemaV1<{ handle: string; nonce: string; held?: string }> = {
  "~standard": {
    version: 1,
    vendor: "unset",
    async validate(value) {
      const checked = await withNonce("handle", MAX_ACCOUNT_NAME)["~standard"].validate(value);
      if (checked.issues) return checked;
      const { held } = value as { held?: string };
      const issue = heldIssue(held);
      if (issue !== undefined) return { issues: [{ message: issue }] };
      return { value: { ...checked.value, ...(held === undefined ? {} : { held }) } };
    },
  },
};

/**
 * The callback's body: the query, the browser's nonce unless it has none, its name, the address web saw it sign in from,
 * a literal IP address with no port, and the session token it already holds. Web sends an address only where it knows
 * the visitor's own.
 */
const callbackBody: StandardSchemaV1<CallbackBody> = {
  "~standard": {
    version: 1,
    vendor: "unset",
    validate(value) {
      const query = (value as { query?: unknown }).query;
      if (typeof query !== "string" || query === "" || query.length > QUERY_MAX) {
        return { issues: [{ message: `query: 1 to ${QUERY_MAX} characters` }] };
      }
      const { nonce } = value as { nonce?: unknown };
      if (nonce !== undefined && (typeof nonce !== "string" || !BROWSER_NONCE.test(nonce))) {
        return { issues: [{ message: "nonce: 32 bytes of base64url" }] };
      }
      const body = value as Record<string, unknown>;
      const { device, address } = body;
      const { held } = value as { held?: string };
      const issue = heldIssue(held);
      if (issue !== undefined) return { issues: [{ message: issue }] };
      if (device !== undefined && (typeof device !== "string" || device.length > DEVICE_MAX)) {
        return { issues: [{ message: `device: at most ${DEVICE_MAX} characters` }] };
      }
      if (address !== undefined && (typeof address !== "string" || isIP(address) === 0)) {
        return { issues: [{ message: "address: an IP address" }] };
      }
      return {
        value: {
          query,
          ...(nonce === undefined ? {} : { nonce }),
          ...(held === undefined ? {} : { held }),
          ...(device === undefined ? {} : { device }),
          ...(address === undefined ? {} : { address }),
        },
      };
    },
  },
};

/** `nonceOnly`, and the session token the browser already holds. */
const nonceAndHeld: StandardSchemaV1<{ nonce: string; held?: string }> = {
  "~standard": {
    version: 1,
    vendor: "unset",
    async validate(value) {
      const checked = await nonceOnly["~standard"].validate(value);
      if (checked.issues) return checked;
      const { held } = value as { held?: string };
      const issue = heldIssue(held);
      if (issue !== undefined) return { issues: [{ message: issue }] };
      return { value: { ...checked.value, ...(held === undefined ? {} : { held }) } };
    },
  },
};

/** A body of the browser's nonce alone, checked as `withNonce` checks it. */
const nonceOnly: StandardSchemaV1<{ nonce: string }> = {
  "~standard": {
    version: 1,
    vendor: "unset",
    validate(value) {
      const nonce = typeof value === "object" && value !== null ? (value as Record<string, unknown>).nonce : undefined;
      if (typeof nonce !== "string" || !BROWSER_NONCE.test(nonce)) {
        return { issues: [{ message: "nonce: 32 bytes of base64url" }] };
      }
      return { value: { nonce } };
    },
  },
};

/** A session's id, and what the request that sent it said of its browser. */
const arrivedBody: StandardSchemaV1<{ session: string; browser?: string }> = {
  "~standard": {
    version: 1,
    vendor: "unset",
    validate(value) {
      const { session, browser } = value as { session?: unknown; browser?: unknown };
      if (typeof session !== "string") return { issues: [{ message: "session: an id" }] };
      return { value: { session, ...(typeof browser === "string" ? { browser } : {}) } };
    },
  },
};

/** The browser has been signed in since this start left it (sign-in-attempts.ts `begin`). */
const SIGNED_IN = { ok: false, reason: "already_signed_in" } as const;

export function atproto(
  grant: Grant,
  returned: (did: Did, signedUp: boolean) => Promise<void>,
  deleting: (did: Did) => Promise<boolean>,
  attempts: SignInAttempts,
  log: Logger,
) {
  /** The live session whose signed token is `held`. Throws when that cannot be read. */
  const liveSession = async ({ internalAdapter, secret }: AuthContext, held: string | undefined) => {
    const token = held === undefined ? null : await tokenIn(held, secret);
    // Not `getSession`, whose failed read looks like no session (better-auth 1.7.30, api/routes/session).
    const session = token === null ? undefined : (await internalAdapter.findSession(token))?.session;
    return session !== undefined && new Date(session.expiresAt).getTime() > Date.now() ? session : undefined;
  };
  return {
    id: "atproto",
    endpoints: {
      /** Starts a sign-in for a handle and answers the authorization server's URL. */
      atprotoSignIn: createAuthEndpoint.serverOnly(
        { method: "POST", body: signInBody },
        async (ctx): Promise<StartResult> => {
          const { handle, nonce, held } = ctx.body;
          const deadline = ctx.request?.signal ?? AbortSignal.timeout(15_000);
          const from = (await liveSession(ctx.context, held))?.id;
          // Signed out in another tab since: signing in again would undo that.
          if (held !== undefined && from === undefined) return { ok: false, reason: "failed" };
          const begun = await attempts.begin(nonce, from);
          if (begun === undefined) return SIGNED_IN;
          return grant.start(handle, nonce, deadline, { ...begun, ...(from === undefined ? {} : { from }) });
        },
      ),
      /** Starts creating an account at the sign-up server and answers its URL; the callback signs the new account in. */
      atprotoSignUp: createAuthEndpoint.serverOnly(
        { method: "POST", body: nonceOnly },
        async (ctx): Promise<StartResult> => {
          const deadline = ctx.request?.signal ?? AbortSignal.timeout(15_000);
          const begun = await attempts.begin(ctx.body.nonce, undefined);
          return begun === undefined ? SIGNED_IN : grant.create(ctx.body.nonce, deadline, begun);
        },
      ),
      /**
       * A session's first use (sign-in-attempts.ts `arrive`), by a request that brings its browser's nonce or says it has
       * none. One that says nothing signs nobody in and ends nothing: a route of web's forgot to, which the log tells.
       */
      atprotoArrived: createAuthEndpoint.serverOnly(
        { method: "POST", body: arrivedBody },
        async (ctx): Promise<Arrival | "unnamed"> => {
          const { session, browser } = ctx.body;
          if (browser === NO_BROWSER_NONCE) return attempts.arrive(session, undefined);
          if (browser !== undefined && BROWSER_NONCE.test(browser)) return attempts.arrive(session, browser);
          log.warn("auth.browser_unnamed", {});
          return "unnamed";
        },
      ),
      /**
       * Ends the sign-ins the browser with this nonce has open, for one that signs out: none of them signs it in again.
       * One that made a session this browser does not send, as its answer is still on the way, loses that too.
       */
      atprotoEndSignIns: createAuthEndpoint.serverOnly(
        { method: "POST", body: nonceAndHeld },
        async (ctx): Promise<void> => attempts.end(ctx.body.nonce, (await liveSession(ctx.context, ctx.body.held))?.id),
      ),
      /**
       * Starts a new grant for the signed-in caller, whose session stays the same one: nothing about its age or what
       * the member confirmed changes. The account and the session are the caller's own, never the request's.
       */
      atprotoReconnect: createAuthEndpoint.serverOnly(
        { method: "POST", body: nonceOnly, use: [sessionMiddleware] },
        async (ctx): Promise<StartResult> => {
          const { session } = ctx.context.session;
          const stored = (session as { did?: unknown }).did;
          const did = typeof stored === "string" ? parseDid(stored) : null;
          if (did === null) return { ok: false, reason: "failed" };
          const deadline = ctx.request?.signal ?? AbortSignal.timeout(15_000);
          const begun = await attempts.begin(ctx.body.nonce, session.id);
          if (begun === undefined) return SIGNED_IN;
          return grant.reconnect(did, ctx.body.nonce, session.id, deadline, begun);
        },
      ),
      /**
       * Completes a sign-in from the callback's query: the account found by its DID, or a new user and account, then a
       * session. Matching is on the DID alone (`providerId` atproto, `accountId` the DID).
       */
      atprotoCallback: createAuthEndpoint.serverOnly(
        { method: "POST", body: callbackBody },
        async (ctx): Promise<CompleteResult> => {
          const adapter = ctx.context.internalAdapter;
          // Without one no browser is named, and the grant refuses before it asks for the account.
          const { nonce = "" } = ctx.body;
          /** The session this browser already has. */
          const heldSession = () => liveSession(ctx.context, ctx.body.held);
          const unfinishedDeletion = (did: Did) => deleting(did).catch(warnOf(log, "auth.deletion_unread"));
          /**
           * The account of `did`, made on their first sign-in, unless its member's own deletion has not finished or the
           * browser is signed in as someone else, who signs out first, or has started another sign-in or signed out since.
           * A sign-in started before its account's deletion was asked for makes no account after it. A member who
           * reconnects keeps the session that asked, while this browser still has it; one who signs in again needs it.
           */
          const enter = async (
            did: Did,
            { attempt, startedAt, from, session: reconnecting }: Asked,
          ): Promise<Entry<CompleteResult & { ok: true }>> => {
            const held = await heldSession();
            if (held !== undefined && (held as { did?: unknown }).did !== did)
              return { ok: false, reason: "other_account" };
            // Asked again as the session is admitted; here so that nothing is made for one that is over already.
            if (!(await attempts.isOpen(nonce, attempt))) return { ok: false, reason: "replaced" };
            if (from !== undefined && held?.id !== from) return { ok: false, reason: "expired" };
            if (reconnecting !== undefined) {
              if (held?.id !== reconnecting) return { ok: false, reason: "expired" };
              const unfinished = await unfinishedDeletion(did);
              if (unfinished !== false) return { ok: false, reason: unfinished === undefined ? "failed" : "deleting" };
              const result = {
                ok: true,
                sessionToken: await signedToken(held.token, ctx.context.secret),
                expiresAt: held.expiresAt,
                reconnected: true,
              } as const;
              const admit = async () => {
                // Another browser can have ended it since.
                if ((await heldSession())?.id !== reconnecting) return { ok: false, reason: "expired" } as const;
                const answer = await attempts.admit(nonce, attempt, reconnecting);
                if (answer !== "ok") return { ok: false, reason: answer } as const;
                return {
                  result,
                  session: reconnecting,
                  undo: () => Promise.resolve(),
                  replaced: () => attempts.overtaken(nonce, attempt),
                };
              };
              return { ok: true, admit };
            }
            const key = { providerId: PROVIDER_ID, accountId: did };
            let account = await adapter.findAccountByKey(key);
            const signedUp = account === null;
            // Until the old account is gone, whoever deleted it cannot come back to it.
            if (account !== null) {
              const unfinished = await unfinishedDeletion(did);
              if (unfinished !== false) return { ok: false, reason: unfinished === undefined ? "failed" : "deleting" };
            }
            if (await attempts.deletedSince(did, startedAt)) return { ok: false, reason: "expired" };
            if (account === null) {
              try {
                const created = await adapter.createOAuthUser(
                  { name: "", email: placeholderEmail(did), emailVerified: false },
                  { providerId: PROVIDER_ID, accountId: did },
                );
                account = created.account;
              } catch (cause) {
                // A second callback for the same new DID created it first; the unique key (migration 0006) refused ours.
                account = await adapter.findAccountByKey(key);
                if (account === null) throw cause;
              }
            }
            const { id: accountId, userId } = account;
            // The account row makes the member the owner of their profile and account (libs/postgres/authorizer.ts).
            // Before any session exists an erasure on record is forgotten, so people search lists them again and the
            // retry leaves them, and the account's updatedAt marks the sign-in for the abandoned sign-up sweep,
            // outliving the session. A failure gives no session, and the erasure stays.
            await adapter.updateAccount(accountId, { updatedAt: new Date() });
            await returned(did, signedUp);
            /** A session, and how to take it back if its grant is not stored after all. */
            const admit = async (): Promise<Admitted<CompleteResult & { ok: true }> | EntryRefused> => {
              const session = await adapter.createSession(userId, false, {
                did,
                browser: browserKey(nonce),
                userAgent: ctx.body.device ?? "",
                ipAddress: ctx.body.address ?? "",
              });
              const undo = () => adapter.deleteSession(session.token);
              const answer = await attempts.admit(nonce, attempt, session.id, from).catch(async (cause: unknown) => {
                await undo();
                throw cause;
              });
              if (answer !== "ok") {
                await undo();
                return { ok: false, reason: answer };
              }
              return {
                result: {
                  ok: true,
                  sessionToken: await signedToken(session.token, ctx.context.secret),
                  expiresAt: session.expiresAt,
                  reconnected: false,
                },
                session: session.id,
                undo,
                replaced: () => attempts.overtaken(nonce, attempt),
              };
            };
            return { ok: true, admit };
          };
          const finished = await grant.finish(new URLSearchParams(ctx.body.query), nonce, enter);
          return finished.ok ? finished.result : finished;
        },
      ),

      /**
       * Ends the caller's session only. The session goes first, so the browser is out whatever its PDS does. The
       * grant ends after it, with the account's last session, since the others still use it. A grant that could not be taken
       * out of use then is the session sweep's, and one its server did not end the hourly cleanup's.
       */
      atprotoSignOut: createAuthEndpoint.serverOnly(
        { method: "POST", use: [sessionMiddleware] },
        async (ctx): Promise<SignOutResult> => {
          const { session } = ctx.context.session;
          const stored = (session as { did?: unknown }).did;
          const did = typeof stored === "string" ? parseDid(stored) : null;
          const adapter = ctx.context.internalAdapter;
          // The browser is out before anything that can wait or fail.
          try {
            await adapter.deleteSession(session.token);
          } catch {
            return { ok: false, reason: "failed" };
          }
          if (did === null) return { ok: true };
          // Better Auth's `listSessions` returns expired rows unless `onlyActiveSessions` is set.
          const remaining = async () =>
            (await adapter.listSessions(session.userId, { onlyActiveSessions: true })).filter(
              (s) => (s as { did?: unknown }).did === did,
            ).length;
          // What fails is logged there, and an hourly pass ends the grant.
          // ast-grep-ignore: no-silent-catch
          await grant
            .endIfLast(did, remaining, ctx.request?.signal ?? AbortSignal.timeout(15_000))
            .catch(() => undefined);
          return { ok: true };
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
